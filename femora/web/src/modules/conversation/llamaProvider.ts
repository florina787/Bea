// Adapter for a model server the person runs on their own computer with an OpenAI-compatible API:
// llama.cpp `llama-server` (e.g. http://localhost:8080) or Ollama (e.g. http://localhost:11434 with a model name).
// Static hosting can't run a model. Requests go only to the configured loopback address, never anywhere else.
import type { ChatProvider, Reply, ReplyContext } from "./types";
import { SYSTEM_PROMPT } from "./persona";

/** `model` is optional: llama.cpp serves one model and ignores it; Ollama requires it (e.g. "qwen3-vl:2b-instruct"). */
export interface LlamaConfig { url: string; enabled: boolean; maxTokens: number; model?: string }
export const DEFAULT_LLAMA: LlamaConfig = { url: "http://localhost:8080", enabled: false, maxTokens: 512, model: "" };

/** A small model on a laptop CPU, plus Ollama loading it into memory on first use, can take a while. */
export const CHAT_TIMEOUT_MS = 120_000;
export const HEALTH_TIMEOUT_MS = 5_000;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The server URL, normalised, if it is a plain http(s) address on this computer; otherwise undefined. */
export function parseLocalServerUrl(raw: string | undefined | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return undefined; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  if (!LOOPBACK.has(u.hostname)) return undefined;                          // this computer only
  if (u.username || u.password || u.search || u.hash) return undefined;     // no credentials or parameters
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/** Model names as llama.cpp and Ollama use them: "qwen3-vl:2b-instruct", "library/llama3.2:3b", "hf.co/org/repo:Q4_K_M". */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-:/@+]{0,127}$/;
export const validModelName = (m: string | undefined) => !m || MODEL_RE.test(m);
const modelOf = (cfg: LlamaConfig) => (cfg.model ?? "").trim();

/** Why a configuration can't be used, in plain language; undefined when it is fine. */
export function configProblem(cfg: Pick<LlamaConfig, "url" | "model">): string | undefined {
  if (!parseLocalServerUrl(cfg.url)) return "Use an http:// or https:// address on this computer, such as http://localhost:11434 (no user name, password or ?parameters).";
  if (!validModelName((cfg.model ?? "").trim())) return "Model names use letters, numbers and . _ - : / @ + only, such as qwen3-vl:2b-instruct.";
  return undefined;
}
export const configUsable = (cfg: LlamaConfig) => !configProblem(cfg);

/** The only request options used for the local server: no cookies, no referrer, no redirects to another host. */
const BASE_INIT: RequestInit = { credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" };

function withTimeout(ms: number, outer?: AbortSignal) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(new DOMException("timeout", "TimeoutError")), ms);
  const onAbort = () => c.abort(outer?.reason);
  if (outer?.aborted) c.abort(outer.reason); else outer?.addEventListener("abort", onAbort);
  return { signal: c.signal, done: () => { clearTimeout(t); outer?.removeEventListener("abort", onAbort); }, timedOut: () => c.signal.aborted && !outer?.aborted };
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** The request body. `model` is sent only when set, so existing llama.cpp setups send exactly what they did before. */
export function chatBody(cfg: LlamaConfig, messages: ChatMessage[], temperature: number) {
  const model = modelOf(cfg);
  return { ...(model ? { model } : {}), messages, max_tokens: cfg.maxTokens, temperature, stream: false };
}

/** Reads a non-streamed JSON reply, or a server-sent-events stream if the server streams anyway. */
async function readReply(r: Response): Promise<string> {
  if ((r.headers.get("Content-Type") ?? "").includes("text/event-stream")) {
    let out = "";
    for (const line of (await r.text()).split(/\r?\n/)) {
      const d = line.match(/^data:\s?(.*)$/)?.[1]?.trim();
      if (!d || d === "[DONE]") continue;
      try { const j = JSON.parse(d) as { choices?: { delta?: { content?: string }; message?: { content?: string } }[] }; out += j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.message?.content ?? ""; }
      catch { throw new Error("local server sent an unreadable stream"); }
    }
    return out;
  }
  let j: { choices?: { message?: { content?: unknown } }[] };
  try { j = await r.json(); } catch { throw new Error("local server sent an unreadable reply"); }
  const c = j?.choices?.[0]?.message?.content;
  return typeof c === "string" ? c : "";
}

/** Removes a leading reasoning block, in case a thinking model returns one inside the answer. */
const stripThinking = (t: string) => t.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, "");

/** Sends one chat request to the configured local server and returns the reply text, or throws a short reason
 *  (never the conversation, the server's error text or any credential). */
export async function postChat(cfg: LlamaConfig, messages: ChatMessage[], temperature: number, fetcher: typeof fetch = (...a) => fetch(...a), signal?: AbortSignal, timeoutMs = CHAT_TIMEOUT_MS): Promise<string> {
  const base = parseLocalServerUrl(cfg.url);
  if (!base) throw new Error("invalid-server-url");
  if (!validModelName(modelOf(cfg))) throw new Error("invalid-model-name");
  signal?.throwIfAborted();                                                  // cancelled before sending: send nothing
  const t = withTimeout(timeoutMs, signal);
  try {
    let r: Response;
    try {
      r = await fetcher(`${base}/v1/chat/completions`, { ...BASE_INIT, method: "POST", headers: { "Content-Type": "application/json" }, signal: t.signal, body: JSON.stringify(chatBody(cfg, messages, temperature)) });
    } catch (e) {
      if (t.timedOut()) throw new Error("local server timed out");
      if (signal?.aborted) throw e;
      throw new Error("local server unreachable");
    }
    if (!r.ok) throw new Error(r.status === 404 && modelOf(cfg) ? "local server 404: model not found" : `local server ${r.status}`);
    let text: string;
    try { text = stripThinking(await readReply(r)).trim(); }
    catch (e) { if (t.timedOut()) throw new Error("local server timed out"); throw e; }
    if (!text) throw new Error("empty response");
    return text;
  } finally { t.done(); }
}

/** Lists the models the server reports (GET /v1/models). Throws a readable reason if it can't. */
export async function listLocalModels(url: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<string[]> {
  const base = parseLocalServerUrl(url);
  if (!base) throw new Error("not a local address");
  const t = withTimeout(HEALTH_TIMEOUT_MS);
  try {
    let r: Response;
    try { r = await fetcher(`${base}/v1/models`, { ...BASE_INIT, method: "GET", signal: t.signal }); }
    catch { throw new Error(t.timedOut() ? "timed out" : "can't connect (is the server running, and does it allow this page's address?)"); }
    if (!r.ok) throw new Error(`Server answered ${r.status}`);
    const j = (await r.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
    return (j.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === "string");
  } finally { t.done(); }
}

/** Verifies the server answers. Returns the model id(s) it reports, or throws with a readable reason. */
export async function testLlama(url: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<string> {
  return (await listLocalModels(url, fetcher)).join(", ") || "connected";
}

/** Facts Muse may use, built deterministically. The model must not invent numbers beyond these. */
export function contextBlock(c: ReplyContext): string {
  const p = c.profile;
  return [`User's first name: ${p.name}.`, p.stage ? `Self-reported stage: ${p.stage}.` : "Menopause stage: not recorded; do not assume.",
    c.memory.length ? `Approved memories: ${c.memory.join("; ")}.` : "No approved memories.",
    c.food.weekDays ? `Food log, last ${c.food.weekDays} logged days: protein ${Math.round(c.food.weekProtein)} g total; alcohol on ${c.food.weekAlcoholDays} days.` : "No food logged recently.",
    c.journey?.lastPeriod ? `Last recorded period start: ${c.journey.lastPeriod} (${c.journey.daysSinceLast} days ago); average cycle ${c.journey.avgCycle ?? "unknown"} days.` : "No cycles recorded.",
    c.journey?.topSymptoms14d.length ? `Symptoms logged in 14 days: ${c.journey.topSymptoms14d.map(([n, k]) => `${n} ×${k}`).join(", ")}.` : "",
    `Conversation mode: ${c.mode}.`, c.brief ? "Answer precisely and briefly." : ""].filter(Boolean).join(" ");
}

export function llamaProvider(cfg: LlamaConfig, fetcher: typeof fetch = (...a) => fetch(...a)): ChatProvider {
  const model = modelOf(cfg);
  return {
    id: "llama.cpp", label: model ? `${model} at ${parseLocalServerUrl(cfg.url) ?? cfg.url}` : `llama.cpp at ${parseLocalServerUrl(cfg.url) ?? cfg.url}`, live: true,
    async respond(c): Promise<Reply> {
      const messages: ChatMessage[] = [{ role: "system", content: `${SYSTEM_PROMPT}\n\n${contextBlock(c)}` },
        ...c.history.slice(-12).map((m) => ({ role: m.role, content: m.text }))];
      return { text: await postChat(cfg, messages, 0.7, fetcher) };
    },
  };
}
