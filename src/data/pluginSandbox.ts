import { PluginItem, PluginRepository, StreamSource } from "../model/state";
import { getPluginScript, pluginFetch } from "./storage";

const PER_PLUGIN_TIMEOUT_MS = 6000;
const TOTAL_PLUGIN_BUDGET_MS = 8000;
const MIN_REMAINING_BUDGET_MS = 1500;
const MAX_FETCH_CALLS_PER_PLUGIN = 6;
const MAX_STREAMS_PER_PLUGIN = 30;
const SANDBOX_PAGE_URL = "/plugin-sandbox.html";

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

function randomNonce(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function runSinglePluginInSandbox(
  repo: PluginRepository,
  plugin: PluginItem,
  scriptCode: string,
  request: PluginStreamRequest,
  timeoutMs: number
): Promise<StreamSource[]> {
  const nonce = randomNonce();
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.style.display = "none";
  iframe.setAttribute("aria-hidden", "true");
  iframe.src = SANDBOX_PAGE_URL;

  return new Promise<StreamSource[]>((resolve, reject) => {
    let settled = false;
    let started = false;
    let fetchCalls = 0;

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      try {
        iframe.remove();
      } catch {
        // ignore
      }
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Plugin timed out"));
    }, timeoutMs);

    const onMessage = (ev: MessageEvent) => {
      if (settled) return;
      if (ev.source !== iframe.contentWindow) return;
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;

      // Initial handshake from the static sandbox page: send per-run nonce + plugin code once
      if (msg.type === "quern_sandbox_ready" && !started) {
        started = true;
        iframe.contentWindow?.postMessage(
          { type: "start", nonce, scriptCode, request },
          "*"
        );
        return;
      }

      if (msg.nonce !== nonce) return;

      if (msg.type === "fetch") {
        fetchCalls += 1;
        if (fetchCalls > MAX_FETCH_CALLS_PER_PLUGIN) {
          iframe.contentWindow?.postMessage(
            { nonce, type: "fetch_res", id: msg.id, error: "Exceeded max 6 quernFetch calls per invocation" },
            "*"
          );
          return;
        }
        // Rust plugin_fetch looks up declared hosts from stored validated state using repo.id + plugin.id
        void pluginFetch(
          repo.id,
          plugin.id,
          String(msg.url || ""),
          String(msg.method || "GET"),
          msg.headers && typeof msg.headers === "object" ? msg.headers : {},
          msg.body != null ? String(msg.body) : null
        )
          .then((response) => {
            if (!settled) {
              iframe.contentWindow?.postMessage(
                { nonce, type: "fetch_res", id: msg.id, response },
                "*"
              );
            }
          })
          .catch((err) => {
            if (!settled) {
              iframe.contentWindow?.postMessage(
                { nonce, type: "fetch_res", id: msg.id, error: String(err) },
                "*"
              );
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
          const title =
            typeof s.title === "string" && s.title.trim() ? s.title.trim().slice(0, 180) : plugin.name;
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

    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);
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
    if (!repo.enabled || repo.unresolved || !repo.acceptedAt) continue;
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
      const found = await runSinglePluginInSandbox(repo, plugin, code, request, timeout);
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
