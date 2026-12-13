// The person's own model server on this computer: llama.cpp (no model name) or Ollama (with a model name such as
// "qwen3-vl:2b-instruct"). fetch is always stubbed: nothing here reaches a real server. Text is synthetic.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { chatBody, configProblem, llamaProvider, listLocalModels, parseLocalServerUrl, postChat, validModelName, type LlamaConfig } from "../modules/conversation/llamaProvider";
import { userServerProvider } from "../muse/providers/userServerProvider";
import { activeMuseProvider } from "../muse/providers/registry";
import { localProvider } from "../muse/providers/localProvider";
import { createBackendConnection } from "../muse/providers/backendConnection";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { DEFAULT_PRIVACY, savePrivacy } from "../muse/storage/privacy";
import { save } from "../lib/storage";
import type { ProviderRequest } from "../muse/providers/types";

vi.setConfig({ testTimeout: 20_000 });

const OLLAMA: LlamaConfig = { url: "http://localhost:11434", enabled: true, maxTokens: 300, model: "qwen3-vl:2b-instruct" };
const LLAMA: LlamaConfig = { url: "http://127.0.0.1:8080", enabled: true, maxTokens: 300 };
const MARK = "SYNTHETIC-c41e";
const REQ: ProviderRequest = { system: "s", summary: "", recent: [{ role: "user", text: `How can I sleep better? ${MARK}` }], grounding: [], draft: "Keep a regular bedtime." };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
/** Ollama's non-streamed /v1/chat/completions reply shape. */
const ollamaReply = (content: string) => json({ id: "chatcmpl-1", object: "chat.completion", created: 1, model: "qwen3-vl:2b-instruct", system_fingerprint: "fp_ollama",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
const sse = (chunks: string[]) => new Response(chunks.map((c) => `data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "Content-Type": "text/event-stream" } });
const stub = (fn: (url: string, init: RequestInit) => Response | Promise<Response>) => vi.fn(async (u: RequestInfo | URL, i: RequestInit = {}) => fn(String(u), i));
const callOf = (f: ReturnType<typeof stub>, n = 0) => f.mock.calls[n] as unknown as [string, RequestInit];

describe("configuration validation", () => {
  it("accepts only http(s) addresses on this computer", () => {
    expect(parseLocalServerUrl("http://localhost:11434/")).toBe("http://localhost:11434");
    expect(parseLocalServerUrl(" http://127.0.0.1:8080 ")).toBe("http://127.0.0.1:8080");
    expect(parseLocalServerUrl("http://[::1]:11434")).toBe("http://[::1]:11434");
    expect(parseLocalServerUrl("https://localhost:8443/llm/")).toBe("https://localhost:8443/llm");
    for (const bad of ["", "localhost:11434", "ftp://localhost", "javascript:alert(1)", "file:///etc/passwd", "http://example.com:11434", "https://api.openai.com",
      "http://192.168.1.5:11434", "http://localhost.evil.com", "http://user:pw@localhost:11434", "http://localhost:11434/?key=x", "http://localhost:11434/#x", "not a url"])
      expect(parseLocalServerUrl(bad), bad).toBeUndefined();
  });
  it("accepts any reasonable model name, not only Qwen, and rejects unsafe ones", () => {
    for (const ok of ["", undefined, "qwen3-vl:2b-instruct", "llama3.2:3b", "library/mistral:latest", "hf.co/org/Model-GGUF:Q4_K_M", "gemma3", "phi4-mini:3.8b-q4_K_M", "x@sha256"])
      expect(validModelName(ok), String(ok)).toBe(true);
    for (const bad of ["qwen3 vl", "qwen\"}", "a\nb", "-rf", ":tag", "model;rm", "<script>", "a".repeat(129), "qwen😀"])
      expect(validModelName(bad), bad).toBe(false);
  });
  it("explains problems in plain language", () => {
    expect(configProblem({ url: "http://localhost:11434", model: "qwen3-vl:2b-instruct" })).toBeUndefined();
    expect(configProblem({ url: "https://example.com", model: "" })).toMatch(/on this computer/);
    expect(configProblem({ url: "http://localhost:11434", model: "bad name" })).toMatch(/Model names/);
  });
});

describe("request format", () => {
  it("Ollama: posts the model name, messages and stream:false to /v1/chat/completions with safe options", async () => {
    const f = stub(() => ollamaReply("Try a regular bedtime and a cool, dark room."));
    const text = await userServerProvider(OLLAMA, f as unknown as typeof fetch).generate(REQ);
    expect(text).toBe("Try a regular bedtime and a cool, dark room.");
    const [url, init] = callOf(f);
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit"); expect(init.redirect).toBe("error"); expect(init.referrerPolicy).toBe("no-referrer");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });   // no Authorization or other secrets
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("qwen3-vl:2b-instruct");
    expect(body.stream).toBe(false); expect(body.max_tokens).toBe(300); expect(body.temperature).toBe(0.4);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages.at(-1)).toEqual({ role: "user", content: `How can I sleep better? ${MARK}` });
  });
  it("uses whatever model the person typed, trimmed", async () => {
    const f = stub(() => ollamaReply("ok"));
    await userServerProvider({ ...OLLAMA, model: "  llama3.2:3b " }, f as unknown as typeof fetch).generate(REQ);
    expect(JSON.parse(callOf(f)[1].body as string).model).toBe("llama3.2:3b");
  });
  it("llama.cpp: an existing configuration without a model sends exactly the same fields as before", async () => {
    expect(Object.keys(chatBody(LLAMA, [], 0.4))).toEqual(["messages", "max_tokens", "temperature", "stream"]);
    expect(Object.keys(chatBody({ ...LLAMA, model: "  " }, [], 0.4))).not.toContain("model");
    const f = stub(() => json({ choices: [{ message: { content: "Hello" } }] }));   // llama-server's minimal reply
    expect(await userServerProvider(LLAMA, f as unknown as typeof fetch).generate(REQ)).toBe("Hello");
    expect(callOf(f)[0]).toBe("http://127.0.0.1:8080/v1/chat/completions");
    expect(JSON.parse(callOf(f)[1].body as string)).not.toHaveProperty("model");
  });
  it("the Settings-side adapter sends the model too", async () => {
    const f = stub(() => ollamaReply("Hi"));
    const ctx = { text: "hi", mode: "talk" as const, history: [{ id: "1", role: "user" as const, text: "hi", mode: "talk" as const, at: 0 }], memory: [], profile: { name: "Test", cuisine: [] },
      food: { weekProtein: 0, weekDays: 0, weekAlcoholDays: 0, weekCaffeineAvg: 0, todayCalcium: 0, calciumTarget: 1200, proteinTarget: 60 } };
    expect((await llamaProvider(OLLAMA, f as unknown as typeof fetch).respond(ctx)).text).toBe("Hi");
    expect(JSON.parse(callOf(f)[1].body as string).model).toBe("qwen3-vl:2b-instruct");
  });
});

describe("response parsing", () => {
  it("reads a streamed (server-sent events) reply if a server streams anyway", async () => {
    const f = stub(() => sse(["Try ", "a regular ", "bedtime."]));
    expect(await postChat(OLLAMA, [], 0.4, f as unknown as typeof fetch)).toBe("Try a regular bedtime.");
  });
  it("removes a leading <think> block", async () => {
    const f = stub(() => ollamaReply("<think>\nplanning\n</think>\n\nKeep a regular bedtime."));
    expect(await postChat(OLLAMA, [], 0.4, f as unknown as typeof fetch)).toBe("Keep a regular bedtime.");
  });
  it("rejects empty, malformed and non-text replies", async () => {
    for (const r of [() => ollamaReply("   "), () => json({}), () => json({ choices: [{ message: { content: 42 } }] }), () => new Response("not json", { headers: { "Content-Type": "application/json" } }),
      () => new Response("data: {broken\n\n", { headers: { "Content-Type": "text/event-stream" } })])
      await expect(postChat(OLLAMA, [], 0.4, stub(r) as unknown as typeof fetch)).rejects.toThrow(/empty response|unreadable/);
  });
});

describe("errors, timeouts and cancellation", () => {
  it("reports a missing model and server errors by status only, never echoing the server or the conversation", async () => {
    const notFound = stub(() => json({ error: { message: `model "qwen3-vl:2b-instruct" not found, try pulling it first ${MARK}`, type: "api_error" } }, 404));
    await expect(userServerProvider(OLLAMA, notFound as unknown as typeof fetch).generate(REQ)).rejects.toThrow("local server 404: model not found");
    const boom = stub(() => json({ error: { message: MARK } }, 500));
    const e = await userServerProvider(OLLAMA, boom as unknown as typeof fetch).generate(REQ).catch((x: Error) => x);
    expect((e as Error).message).toBe("local server 500");
    expect((e as Error).message).not.toContain(MARK);
  });
  it("reports connection failures (server not running, or blocked by CORS)", async () => {
    const down = stub(() => { throw new TypeError("Failed to fetch"); });
    await expect(postChat(OLLAMA, [], 0.4, down as unknown as typeof fetch)).rejects.toThrow("local server unreachable");
    await expect(listLocalModels(OLLAMA.url, down as unknown as typeof fetch)).rejects.toThrow(/can't connect/);
  });
  const hang = () => stub((_u, init) => new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason ?? new DOMException("aborted", "AbortError")))));
  it("times out a server that never answers", async () => {
    const f = hang();
    await expect(postChat(OLLAMA, [], 0.4, f as unknown as typeof fetch, undefined, 30)).rejects.toThrow("local server timed out");
  });
  it("cancels when the conversation is cancelled, and says so differently from a timeout", async () => {
    const f = hang(); const c = new AbortController();
    const p = postChat(OLLAMA, [], 0.4, f as unknown as typeof fetch, c.signal, 60_000);
    c.abort(new DOMException("aborted", "AbortError"));
    const e = await p.catch((x: Error) => x);
    expect((e as Error).name).toBe("AbortError");
    expect((e as Error).message).not.toMatch(/timed out/);
  });
  it("an already-cancelled request sends nothing", async () => {
    const c = new AbortController(); c.abort();
    const f = hang();
    await expect(postChat(OLLAMA, [], 0.4, f as unknown as typeof fetch, c.signal)).rejects.toBeTruthy();
    expect(f).not.toHaveBeenCalled();
  });
  it("an invalid configuration sends nothing", async () => {
    const f = stub(() => ollamaReply("x"));
    await expect(postChat({ ...OLLAMA, url: "https://example.com" }, [], 0.4, f as unknown as typeof fetch)).rejects.toThrow("invalid-server-url");
    await expect(postChat({ ...OLLAMA, model: "bad name" }, [], 0.4, f as unknown as typeof fetch)).rejects.toThrow("invalid-model-name");
    await expect(listLocalModels("http://example.com:11434", f as unknown as typeof fetch)).rejects.toThrow("not a local address");
    expect(userServerProvider({ ...OLLAMA, url: "http://10.0.0.2:11434" }, f as unknown as typeof fetch).available()).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("the health check lists models and notices when the chosen one is missing", async () => {
    const f = stub(() => json({ object: "list", data: [{ id: "llama3.2:3b", object: "model" }] }));
    const h = await userServerProvider(OLLAMA, f as unknown as typeof fetch).health();
    expect(h).toEqual({ ok: true, detail: "Server reachable, but it doesn't list qwen3-vl:2b-instruct." });
    expect(callOf(f)).toEqual(["http://localhost:11434/v1/models", expect.objectContaining({ method: "GET", credentials: "omit", redirect: "error" })]);
  });
});

describe("provider selection", () => {
  const permittedBackend = () => {
    const f = stub((u) => u.endsWith("/v1/health") ? json({ status: "ok" }) : json({ mode: "x", hosted_inference_enabled: true, hosted_request_permitted: true, local_fallback_recommended: false }));
    return createBackendConnection({ url: "https://staging.example.run.app", fetcher: f as unknown as typeof fetch, sleep: async () => {} });
  };
  it("a valid Ollama configuration is used first and labelled with its model", () => {
    save("llama", OLLAMA);
    const p = activeMuseProvider();
    expect(p.meta.kind).toBe("user-server"); expect(p.meta.model).toBe("qwen3-vl:2b-instruct");
    expect(p.meta.label).toBe("Your local model qwen3-vl:2b-instruct at http://localhost:11434");
  });
  it("an old saved llama.cpp configuration (no model field) still works", () => {
    save("llama", { url: "http://127.0.0.1:8080", enabled: true, maxTokens: 300 });
    const p = activeMuseProvider();
    expect(p.meta.label).toBe("Your llama.cpp server at http://127.0.0.1:8080"); expect(p.available()).toBe(true);
  });
  it("an invalid saved configuration falls back to the local engine, never to another server", async () => {
    const conn = permittedBackend(); await conn.check();
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
    for (const bad of [{ ...OLLAMA, url: "https://evil.example.com" }, { ...OLLAMA, model: "x y" }]) {
      save("llama", bad);
      expect(activeMuseProvider(conn)).toBe(localProvider);
    }
  });
});

describe("end to end: only the configured local server is contacted", () => {
  it("a Muse conversation through Ollama sends the model and contacts nothing else", async () => {
    const calls: string[] = [];
    const f = stub((u) => { calls.push(u); return ollamaReply("A regular bedtime and a cool, dark room can help you sleep."); });
    let state = newState();
    const r = await respond({ text: `I've been sleeping badly ${MARK}`, messageId: "u1", history: [], state, name: "Test", provider: userServerProvider(OLLAMA, f as unknown as typeof fetch) });
    state = r.state;
    expect(r.turn.provider).toBe("llama.cpp");
    expect(calls).toEqual(["http://localhost:11434/v1/chat/completions"]);
    expect(JSON.parse(callOf(f)[1].body as string).model).toBe("qwen3-vl:2b-instruct");
  });
  it("if the local server fails, Muse answers from the local engine and records the fallback", async () => {
    const f = stub(() => json({}, 503));
    const r = await respond({ text: "I've been sleeping badly", messageId: "u1", history: [], state: newState(), name: "Test", provider: userServerProvider(OLLAMA, f as unknown as typeof fetch) });
    expect(r.turn.provider).toMatch(/fallback/);
    expect(r.turn.quality).toContain("provider-error:local server 503");
  });
});

describe("Settings", () => {
  let calls: { url: string; init: RequestInit }[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    vi.resetModules(); calls = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input); calls.push({ url, init });
      if (url === "http://localhost:11434/v1/models") return json({ object: "list", data: [{ id: "qwen3-vl:2b-instruct", object: "model" }] });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });
  async function settings() {
    const { AppStateProvider } = await import("../lib/app-state");
    const { AppRoutes } = await import("../App");
    localStorage.setItem("femora:v1:locations", JSON.stringify({ bea: { region: "North America", city: "Austin" } }));
    return render(<AppStateProvider><MemoryRouter initialEntries={["/app/settings"]}><AppRoutes /></MemoryRouter></AppStateProvider>);
  }
  it("configures Ollama with a model, checks it is listed, and saves it", async () => {
    const u = userEvent.setup();
    await settings();
    const url = await screen.findByLabelText("Model server URL", {}, { timeout: 3000 });
    await u.clear(url); await u.type(url, "http://localhost:11434");
    await u.type(screen.getByLabelText("Model name"), "qwen3-vl:2b-instruct");
    await u.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(screen.getByText("Connected: qwen3-vl:2b-instruct")).toBeInTheDocument());
    await u.click(screen.getByLabelText("Use this model"));
    expect(JSON.parse(localStorage.getItem("femora:v1:llama")!)).toMatchObject({ url: "http://localhost:11434", model: "qwen3-vl:2b-instruct", enabled: true });
    expect(calls.map((c) => c.url)).toEqual(["http://localhost:11434/v1/models"]);
  });
  it("won't enable a model the server doesn't list", async () => {
    const u = userEvent.setup();
    await settings();
    const url = await screen.findByLabelText("Model server URL", {}, { timeout: 3000 });
    await u.clear(url); await u.type(url, "http://localhost:11434");
    await u.type(screen.getByLabelText("Model name"), "llama3.2:3b");
    await u.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(screen.getByText(/doesn't list "llama3.2:3b"/)).toBeInTheDocument());
    expect(screen.getByLabelText("Use this model")).toBeDisabled();
  });
  it("rejects a non-local address and a bad model name without contacting anything", async () => {
    const u = userEvent.setup();
    await settings();
    const url = await screen.findByLabelText("Model server URL", {}, { timeout: 3000 });
    await u.clear(url); await u.type(url, "https://api.example.com");
    expect(screen.getByRole("alert")).toHaveTextContent(/on this computer/);
    expect(screen.getByLabelText("Use this model")).toBeDisabled();
    await u.click(screen.getByRole("button", { name: "Test connection" }));
    await u.clear(url); await u.type(url, "http://localhost:11434");
    await u.type(screen.getByLabelText("Model name"), "bad name");
    expect(screen.getByRole("alert")).toHaveTextContent(/Model names/);
    expect(calls.filter((c) => !c.url.includes("/v1/muse") && !c.url.includes("/v1/health"))).toHaveLength(0);
  });
});
