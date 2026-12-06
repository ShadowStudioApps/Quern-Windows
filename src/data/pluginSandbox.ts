import { PluginItem, PluginRepository, StreamSource } from "../model/state";
import { getPluginScript, pluginFetch } from "./storage";

const PER_PLUGIN_TIMEOUT_MS = 6000;
const TOTAL_PLUGIN_BUDGET_MS = 8000;
const MIN_REMAINING_BUDGET_MS = 1500;
const MAX_FETCH_CALLS_PER_PLUGIN = 6;
const MAX_STREAMS_PER_PLUGIN = 30;

export interface PluginStreamRequest {
  contractVersion: 1;
  type: "movie" | "series";
  imdbId?: string;
  title: string;
  year?: number;
  season?: number;
  episode?: number;
}

export interface PluginRunOutcome {
  streams: StreamSource[];
  succeededPluginKeys: string[];
  failedPluginKeys: string[];
}

function normalizeQuality(q: unknown): string | null {
  if (typeof q !== "string") return null;
  const u = q.trim().toUpperCase();
  if (u.includes("4K") || u.includes("2160")) return "4K";
  if (u.includes("1080")) return "1080p";
  if (u.includes("720")) return "720p";
  if (u.includes("480")) return "480p";
  return null;
}

function formatSize(bytes: unknown): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0 || bytes > 500 * 1024 ** 3) {
    return null;
  }
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

function isPublicHttps(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://")) return false;
  try {
    const u = new URL(trimmed);
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".lan")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function runSinglePluginInWorker(
  repo: PluginRepository,
  plugin: PluginItem,
  scriptCode: string,
  request: PluginStreamRequest,
  timeoutMs: number
): Promise<StreamSource[]> {
  const workerSource = `
    // Disable direct network APIs inside the plugin sandbox; only quernFetch bridge is permitted
    self.fetch = undefined;
    self.XMLHttpRequest = undefined;
    self.WebSocket = undefined;
    self.EventSource = undefined;
    self.importScripts = undefined;

    let _fetchCounter = 0;
    const _pending = new Map();

    self.quernLog = function() {};
    self.quernFetch = function(url, options) {
      const id = ++_fetchCounter;
      return new Promise((resolve, reject) => {
        _pending.set(id, { resolve, reject });
        self.postMessage({
          type: "fetch",
          id,
          url: String(url || ""),
          method: (options && options.method) ? String(options.method) : "GET",
          headers: (options && options.headers && typeof options.headers === "object") ? options.headers : {},
          body: (options && options.body != null) ? String(options.body) : null
        });
      });
    };

    self.onmessage = async function(ev) {
      const msg = ev.data || {};
      if (msg.type === "fetch_res") {
        const p = _pending.get(msg.id);
        if (!p) return;
        _pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg.response);
        return;
      }
      if (msg.type === "run") {
        try {
          ${scriptCode}
          const fn = (typeof getStreams === "function")
            ? getStreams
            : (self.quernPlugin && typeof self.quernPlugin.getStreams === "function" ? self.quernPlugin.getStreams : null);
          if (!fn) {
            self.postMessage({ type: "done", error: "Plugin does not define getStreams(request)" });
            return;
          }
          const out = await fn(msg.request);
          self.postMessage({ type: "done", result: out });
        } catch (err) {
          self.postMessage({ type: "done", error: String(err && err.message ? err.message : err) });
        }
      }
    };
  `;

  const blob = new Blob([workerSource], { type: "application/javascript" });
  const workerUrl = URL.createObjectURL(blob);
  const worker = new Worker(workerUrl);

  return new Promise<StreamSource[]>((resolve, reject) => {
    let settled = false;
    let fetchCalls = 0;

    const cleanup = () => {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      URL.revokeObjectURL(workerUrl);
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Plugin timed out"));
    }, timeoutMs);

    worker.onerror = (e) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      reject(new Error(e.message || "Plugin worker error"));
    };

    worker.onmessage = (ev) => {
      if (settled) return;
      const msg = ev.data || {};
      if (msg.type === "fetch") {
        fetchCalls += 1;
        if (fetchCalls > MAX_FETCH_CALLS_PER_PLUGIN) {
          worker.postMessage({
            type: "fetch_res",
            id: msg.id,
            error: "Exceeded max 6 quernFetch calls per invocation",
          });
          return;
        }
        void pluginFetch(
          msg.url,
          msg.method || "GET",
          msg.headers || {},
          msg.body ?? null,
          plugin.hosts
        )
          .then((response) => {
            if (!settled) {
              worker.postMessage({ type: "fetch_res", id: msg.id, response });
            }
          })
          .catch((err) => {
            if (!settled) {
              worker.postMessage({ type: "fetch_res", id: msg.id, error: String(err) });
            }
          });
        return;
      }

      if (msg.type === "done") {
        settled = true;
        window.clearTimeout(timer);
        cleanup();
        if (msg.error) {
          reject(new Error(String(msg.error)));
          return;
        }
        const rawStreams = Array.isArray(msg.result?.streams) ? msg.result.streams : [];
        const sanitized: StreamSource[] = [];
        for (const s of rawStreams.slice(0, MAX_STREAMS_PER_PLUGIN)) {
          if (!s || typeof s !== "object" || !isPublicHttps(s.url)) continue;
          const title = typeof s.title === "string" && s.title.trim() ? s.title.trim().slice(0, 180) : plugin.name;
          sanitized.push({
            addonId: `plugin:${repo.id}/${plugin.id}`,
            addonName: plugin.name,
            title,
            description: typeof s.description === "string" ? s.description.slice(0, 240) : "",
            url: s.url.trim(),
            infoHash: null,
            filename: null,
            sizeLabel: formatSize(s.sizeBytes),
            qualityBadge: normalizeQuality(s.quality),
            origin: "plugin",
          });
        }
        resolve(sanitized);
      }
    };

    worker.postMessage({ type: "run", request });
  });
}

export async function runPluginsForMedia(
  repos: PluginRepository[],
  request: PluginStreamRequest
): Promise<PluginRunOutcome> {
  const startedAt = Date.now();
  const streams: StreamSource[] = [];
  const succeededPluginKeys: string[] = [];
  const failedPluginKeys: string[] = [];

  const targets: { repo: PluginRepository; plugin: PluginItem }[] = [];
  for (const repo of [...repos].sort((a, b) => a.order - b.order)) {
    if (!repo.enabled || !repo.acceptedAt) continue;
    for (const plugin of [...repo.plugins].sort((a, b) => a.order - b.order)) {
      if (!plugin.enabled || plugin.autoDisabled) continue;
      if (!plugin.types.includes(request.type)) continue;
      targets.push({ repo, plugin });
    }
  }

  for (const { repo, plugin } of targets) {
    const remaining = TOTAL_PLUGIN_BUDGET_MS - (Date.now() - startedAt);
    if (remaining < MIN_REMAINING_BUDGET_MS) break;

    const key = `${repo.id}/${plugin.id}`;
    const timeout = Math.min(PER_PLUGIN_TIMEOUT_MS, remaining);
    const hadFullBudget = timeout >= PER_PLUGIN_TIMEOUT_MS;

    try {
      const code = await getPluginScript(plugin.scriptUrl, plugin.sha256);
      const found = await runSinglePluginInWorker(repo, plugin, code, request, timeout);
      streams.push(...found);
      succeededPluginKeys.push(key);
    } catch {
      if (hadFullBudget) {
        failedPluginKeys.push(key);
      }
    }
  }

  return { streams, succeededPluginKeys, failedPluginKeys };
}
