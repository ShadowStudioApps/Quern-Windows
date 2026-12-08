import assert from "node:assert/strict";
import {
  applyAddonOrder,
  applyPluginFailureTargets,
  replayUpdatersAfter,
  setCollectionPinned,
  setFavoritePresence,
  setHiddenCatalogKey,
  trimUpdaterLog,
  upsertById,
  upsertCollectionFolder,
  upsertSourceMemory,
} from "../src/data/stateReplay.ts";

function assertIdempotentAndSafeReplay(name, baseState, updater, remoteMergePatch) {
  const once = updater(baseState);
  const twice = updater(once);
  assert.deepEqual(twice, once, `${name}: f(f(x)) must equal f(x)`);

  // Simulate res.state already containing the local edit (saved to disk before sync finished)
  // plus a remote change merged from another device.
  const resStateAlreadyHasEdit = { ...once, ...remoteMergePatch };
  const replayed = replayUpdatersAfter(resStateAlreadyHasEdit, [{ seq: 2, updater }], 1);
  assert.deepEqual(
    replayed,
    resStateAlreadyHasEdit,
    `${name}: replay on res.state that already contains the edit must leave it unchanged`
  );
}

// 1. Replay preserves remote-merged whole-section items AND applies local edits after startSeq
{
  const mergedFromServer = {
    theme: "ONYX",
    addons: ["addon-1", "addon-from-tv"],
    collections: ["col-from-tv"],
    favorites: ["tt_remote"],
  };

  const log = [
    { seq: 1, updater: (s) => ({ ...s, theme: "SHOULD_NOT_APPLY" }) },
    { seq: 2, updater: (s) => ({ ...s, favorites: [...s.favorites, "tt_old"] }) },
    { seq: 3, updater: (s) => ({ ...s, theme: "AURORA" }) },
    { seq: 4, updater: (s) => ({ ...s, favorites: [...s.favorites, "tt_local_during_sync"] }) },
  ];

  const result = replayUpdatersAfter(mergedFromServer, log, 2);
  assert.deepEqual(result.addons, ["addon-1", "addon-from-tv"]);
  assert.deepEqual(result.collections, ["col-from-tv"]);
  assert.equal(result.theme, "AURORA");
  assert.deepEqual(result.favorites, ["tt_remote", "tt_local_during_sync"]);
}

// 2. When no local edits occurred after startSeq, mergedState is returned intact
{
  const mergedFromServer = { addons: ["a", "b"], theme: "SAPPHIRE" };
  const log = [{ seq: 5, updater: (s) => ({ ...s, theme: "ONYX" }) }];
  const result = replayUpdatersAfter(mergedFromServer, log, 5);
  assert.deepEqual(result, mergedFromServer);
}

// 3. Trimming keeps only entries strictly newer than oldest in-flight startSeq
{
  const log = [
    { seq: 2, updater: (s) => s },
    { seq: 3, updater: (s) => s },
    { seq: 4, updater: (s) => s },
    { seq: 5, updater: (s) => s },
  ];
  const trimmed1 = trimUpdaterLog(log, [4, 3]);
  assert.deepEqual(
    trimmed1.map((e) => e.seq),
    [4, 5]
  );
  const trimmed2 = trimUpdaterLog(trimmed1, [4]);
  assert.deepEqual(
    trimmed2.map((e) => e.seq),
    [5]
  );
  assert.deepEqual(trimUpdaterLog(trimmed2, []), []);
}

// 4. Favorite set present / set absent (explicit intent, no flip on replay)
{
  const fav = { profileId: "main", contentId: "tt1", title: "Movie", updatedAt: 1000 };
  const base = { favorites: [], theme: "ONYX" };
  assertIdempotentAndSafeReplay(
    "favorite set present",
    base,
    (s) => ({ ...s, favorites: setFavoritePresence(s.favorites, fav, true) }),
    { theme: "SAPPHIRE" }
  );
  assertIdempotentAndSafeReplay(
    "favorite set absent",
    { favorites: [fav], theme: "ONYX" },
    (s) => ({ ...s, favorites: setFavoritePresence(s.favorites, fav, false) }),
    { theme: "SAPPHIRE" }
  );
}

// 5. Addon reorder by explicit target manifestUrls (no double-move on replay; keeps remote addons)
{
  const base = {
    addons: [
      { manifestUrl: "https://a.invalid/m.json", priority: 0 },
      { manifestUrl: "https://b.invalid/m.json", priority: 1 },
      { manifestUrl: "https://c.invalid/m.json", priority: 2 },
    ],
    theme: "ONYX",
  };
  const targetUrls = [
    "https://b.invalid/m.json",
    "https://a.invalid/m.json",
    "https://c.invalid/m.json",
  ];
  assertIdempotentAndSafeReplay(
    "addon reorder",
    base,
    (s) => ({ ...s, addons: applyAddonOrder(s.addons, targetUrls) }),
    { theme: "AURORA" }
  );
  // Also verify a newly merged remote addon not in targetUrls is preserved at the end
  const withRemote = applyAddonOrder(
    [...base.addons, { manifestUrl: "https://remote.invalid/m.json", priority: 3 }],
    targetUrls
  );
  assert.deepEqual(
    withRemote.map((a) => a.manifestUrl),
    [...targetUrls, "https://remote.invalid/m.json"]
  );
  assert.deepEqual(
    withRemote.map((a) => a.priority),
    [0, 1, 2, 3]
  );
}

// 6. New profile upsert (no duplicate on replay)
{
  const profile = { id: "p2", name: "Guest" };
  assertIdempotentAndSafeReplay(
    "new profile",
    { profiles: [{ id: "main", name: "Owner" }], activeProfileId: "main", theme: "ONYX" },
    (s) => ({ ...s, profiles: upsertById(s.profiles, profile), activeProfileId: profile.id }),
    { theme: "AURORA" }
  );
}

// 7. New collection upsert, pin/unpin, and add folder (no duplicates, no flip on replay)
{
  const col = { id: "col_1", name: "Sci-Fi", pinned: true, folders: [] };
  assertIdempotentAndSafeReplay(
    "new collection",
    { collections: [], theme: "ONYX" },
    (s) => ({ ...s, collections: upsertById(s.collections, col) }),
    { theme: "AURORA" }
  );
  assertIdempotentAndSafeReplay(
    "collection pin explicit",
    { collections: [col], theme: "ONYX" },
    (s) => ({ ...s, collections: setCollectionPinned(s.collections, "col_1", false) }),
    { theme: "AURORA" }
  );
  const folder = { id: "fld_1", title: "Popular", source: "CATALOG", sourceId: "k1" };
  assertIdempotentAndSafeReplay(
    "collection add folder",
    { collections: [col], theme: "ONYX" },
    (s) => ({ ...s, collections: upsertCollectionFolder(s.collections, "col_1", folder) }),
    { theme: "AURORA" }
  );
}

// 8. Hidden catalog key hide/show (no duplicate key on replay)
{
  assertIdempotentAndSafeReplay(
    "hide catalog key",
    { hiddenCatalogKeys: ["k0"], theme: "ONYX" },
    (s) => ({ ...s, hiddenCatalogKeys: setHiddenCatalogKey(s.hiddenCatalogKeys, "k1", true) }),
    { theme: "AURORA" }
  );
  assertIdempotentAndSafeReplay(
    "show catalog key",
    { hiddenCatalogKeys: ["k0", "k1"], theme: "ONYX" },
    (s) => ({ ...s, hiddenCatalogKeys: setHiddenCatalogKey(s.hiddenCatalogKeys, "k1", false) }),
    { theme: "AURORA" }
  );
}

// 9. Source memory upsert (no duplicate key, deterministic timestamp)
{
  const entry = { key: "movie:tt1", addonId: "a1", qualityBadge: "4K", lastTitle: "T", updatedAt: 500 };
  assertIdempotentAndSafeReplay(
    "source memory upsert",
    { sourceMemory: [{ key: "movie:tt2", addonId: "a2", qualityBadge: null, lastTitle: "X", updatedAt: 400 }], theme: "ONYX" },
    (s) => ({ ...s, sourceMemory: upsertSourceMemory(s.sourceMemory, entry, 100) }),
    { theme: "AURORA" }
  );
}

// 10. Plugin failure outcome targets (no double +1 increment on replay)
{
  const base = {
    pluginRepos: [
      {
        id: "r1",
        plugins: [
          { id: "p1", consecutiveFailures: 1, autoDisabled: false },
          { id: "p2", consecutiveFailures: 2, autoDisabled: false },
        ],
      },
    ],
    theme: "ONYX",
  };
  assertIdempotentAndSafeReplay(
    "plugin failure targets",
    base,
    (s) => ({
      ...s,
      pluginRepos: applyPluginFailureTargets(s.pluginRepos, ["r1/p1"], {
        "r1/p2": { consecutiveFailures: 3, autoDisabled: true },
      }),
    }),
    { theme: "AURORA" }
  );
}

console.log("stateReplay idempotency tests passed (10/10)");

// 11. Profile PIN launch gate policy & 5-attempt / 30s lockout tracker
import {
  canDismissPickerWithBack,
  isProfileLocked,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  PinAttemptTracker,
  requiresPinForManage,
  requiresPinForSelection,
  requiresSingleProfileLaunchPin,
} from "../src/data/pinPolicy.ts";

{
  const validHash =
    "pbkdf2v1:100000:AAECAwQFBgcICQoLDA0ODw==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const locked = { id: "main", pinCode: validHash };
  const unlocked = { id: "guest", pinCode: null };
  const badHash = { id: "bad", pinCode: "1234" };

  assert.equal(isProfileLocked(locked), true);
  assert.equal(isProfileLocked(unlocked), false);
  assert.equal(isProfileLocked(badHash), false);

  // Cold start single locked profile MUST require PIN; unlocked clears gate
  assert.equal(requiresSingleProfileLaunchPin([locked], locked, null), true);
  assert.equal(requiresSingleProfileLaunchPin([locked], locked, "main"), false);
  assert.equal(requiresSingleProfileLaunchPin([unlocked], unlocked, null), false);

  // Launch gate requires PIN even for active profile; rail picker skips only unlockedProfileId
  assert.equal(requiresPinForSelection(locked, true, "main"), true);
  assert.equal(requiresPinForSelection(locked, false, "main"), false);
  assert.equal(requiresPinForSelection(locked, false, "guest"), true);
  assert.equal(requiresPinForSelection(unlocked, true, null), false);

  // Closing launch gate without PIN is forbidden when active profile is locked
  assert.equal(canDismissPickerWithBack(true, locked, null), false);
  assert.equal(canDismissPickerWithBack(true, locked, "main"), true);
  assert.equal(canDismissPickerWithBack(false, locked, null), true);

  // P3: Editing/deleting a locked profile requires PIN unless already unlocked in this run
  assert.equal(requiresPinForManage(locked, null), true);
  assert.equal(requiresPinForManage(locked, "guest"), true);
  assert.equal(requiresPinForManage(locked, "main"), false);
  assert.equal(requiresPinForManage(unlocked, null), false);

  // 5 wrong attempts -> 30s lockout, reset on success
  const tracker = new PinAttemptTracker();
  const t0 = 1_000_000;
  for (let i = 1; i < PIN_MAX_ATTEMPTS; i += 1) {
    tracker.recordFailure("main", t0);
    assert.equal(tracker.lockoutRemainingSec("main", t0), 0);
  }
  tracker.recordFailure("main", t0);
  assert.equal(tracker.lockoutRemainingSec("main", t0), 30);
  assert.equal(tracker.lockoutRemainingSec("main", t0 + PIN_LOCKOUT_MS), 0);
  tracker.recordSuccess("main");
  assert.equal(tracker.lockoutRemainingSec("main", t0), 0);
}

console.log("pinPolicy tests passed (1/1)");
