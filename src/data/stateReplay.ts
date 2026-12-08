export type StateUpdater<T> = (prev: T) => T;

export interface LoggedUpdater<T> {
  seq: number;
  updater: StateUpdater<T>;
}

/**
 * Replays every local updater logged strictly after `startSeq` on top of
 * `mergedState`, in ascending sequence order. Never drops `mergedState`.
 */
export function replayUpdatersAfter<T>(
  mergedState: T,
  log: readonly LoggedUpdater<T>[],
  startSeq: number
): T {
  let next = mergedState;
  for (const entry of log) {
    if (entry.seq > startSeq) {
      next = entry.updater(next);
    }
  }
  return next;
}

/**
 * Trims logged updaters that are no longer needed by any in-flight sync/push
 * request. When no requests are in flight, returns an empty array. Otherwise
 * retains only entries with `seq > min(inFlightStartSeqs)`.
 */
export function trimUpdaterLog<T>(
  log: readonly LoggedUpdater<T>[],
  inFlightStartSeqs: readonly number[]
): LoggedUpdater<T>[] {
  if (inFlightStartSeqs.length === 0) {
    return [];
  }
  let oldest = inFlightStartSeqs[0];
  for (let i = 1; i < inFlightStartSeqs.length; i += 1) {
    if (inFlightStartSeqs[i] < oldest) {
      oldest = inFlightStartSeqs[i];
    }
  }
  return log.filter((entry) => entry.seq > oldest);
}

/**
 * Idempotent favorite presence setter:
 * - `present === true`: ensures `item` is present (replaces existing entry with same profileId+contentId).
 * - `present === false`: ensures no entry with same profileId+contentId is present.
 */
export function setFavoritePresence<
  F extends { profileId: string; contentId: string }
>(favorites: readonly F[], item: F, present: boolean): F[] {
  const without = favorites.filter(
    (f) => !(f.profileId === item.profileId && f.contentId === item.contentId)
  );
  return present ? [item, ...without] : without;
}

/**
 * Idempotent addon reorder: applies an explicit target order of `manifestUrl`s,
 * preserves any addons not listed (e.g. newly merged remote addons) at the end,
 * and normalizes `priority` to match the resulting indices.
 */
export function applyAddonOrder<
  A extends { manifestUrl: string; priority: number }
>(addons: readonly A[], targetManifestUrls: readonly string[]): A[] {
  const byUrl = new Map<string, A>();
  for (const addon of addons) {
    byUrl.set(addon.manifestUrl, addon);
  }
  const ordered: A[] = [];
  const seen = new Set<string>();
  for (const url of targetManifestUrls) {
    const found = byUrl.get(url);
    if (found && !seen.has(url)) {
      ordered.push(found);
      seen.add(url);
    }
  }
  for (const addon of addons) {
    if (!seen.has(addon.manifestUrl)) {
      ordered.push(addon);
      seen.add(addon.manifestUrl);
    }
  }
  return ordered.map((a, idx) => ({ ...a, priority: idx }));
}

/** Idempotent upsert by `id` (replaces in place if present, else appends). */
export function upsertById<T extends { id: string }>(
  items: readonly T[],
  entry: T
): T[] {
  let replaced = false;
  const next = items.map((it) => {
    if (it.id === entry.id) {
      replaced = true;
      return entry;
    }
    return it;
  });
  return replaced ? next : [...next, entry];
}

/** Idempotent explicit pin/unpin for a collection by `id`. */
export function setCollectionPinned<
  C extends { id: string; pinned: boolean }
>(collections: readonly C[], collectionId: string, pinned: boolean): C[] {
  return collections.map((c) => (c.id === collectionId ? { ...c, pinned } : c));
}

/** Idempotent folder upsert inside a collection by `folder.id`. */
export function upsertCollectionFolder<
  C extends { id: string; folders: readonly { id: string }[] }
>(collections: readonly C[], collectionId: string, folder: C["folders"][number]): C[] {
  return collections.map((c) =>
    c.id === collectionId ? { ...c, folders: upsertById(c.folders, folder) } : c
  );
}

/** Idempotent hidden catalog key setter (never creates duplicate keys). */
export function setHiddenCatalogKey(
  hiddenKeys: readonly string[],
  key: string,
  hidden: boolean
): string[] {
  if (!hidden) {
    return hiddenKeys.filter((k) => k !== key);
  }
  return hiddenKeys.includes(key) ? [...hiddenKeys] : [...hiddenKeys, key];
}

/** Idempotent source memory upsert (replaces existing `key` and caps length). */
export function upsertSourceMemory<M extends { key: string }>(
  memory: readonly M[],
  entry: M,
  maxEntries = 100
): M[] {
  return [entry, ...memory.filter((m) => m.key !== entry.key)].slice(0, maxEntries);
}

/** Idempotent plugin failure/success target application (no relative +1 increment). */
export function applyPluginFailureTargets<
  P extends { id: string; consecutiveFailures: number; autoDisabled: boolean },
  R extends { id: string; plugins: readonly P[] }
>(
  repos: readonly R[],
  succeededKeys: readonly string[],
  targetFailuresByKey: Readonly<Record<string, { consecutiveFailures: number; autoDisabled: boolean }>>
): R[] {
  const succeededSet = new Set(succeededKeys);
  return repos.map((repo) => ({
    ...repo,
    plugins: repo.plugins.map((pl) => {
      const key = `${repo.id}/${pl.id}`;
      if (succeededSet.has(key)) {
        return { ...pl, consecutiveFailures: 0, autoDisabled: false };
      }
      const target = targetFailuresByKey[key];
      if (target) {
        return {
          ...pl,
          consecutiveFailures: target.consecutiveFailures,
          autoDisabled: target.autoDisabled,
        };
      }
      return pl;
    }),
  }));
}
