// Phase 6A: FEMORA staging backend connection. All network calls are mocked; no test talks to a real server.
// Message text is synthetic and carries a marker so we can prove it never leaves the browser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { createBackendConnection, parseBackendUrl, parseStatus, statusPermits, CHECK_INIT } from "../muse/providers/backendConnection";
import { backendProvider } from "../muse/providers/backendProvider";
import { activeMuseProvider, registerOnDeviceProvider } from "../muse/providers/registry";
import { localProvider } from "../muse/providers/localProvider";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { DEFAULT_PRIVACY, savePrivacy } from "../muse/storage/privacy";
import { useBackendStatus } from "../muse/ui/useBackendStatus";
import { save } from "../lib/storage";
import type { ConversationState, EngineMessage } from "../muse/engine/types";
import type { MuseProvider } from "../muse/providers/types";

const URL_ = "https://femora-api-staging-191446371903.northamerica-northeast1.run.app";
const MARK = "SYNTHETIC-7f3a";   // appears in every synthetic message; must never appear in any request
// Exactly what staging returned for GET /v1/muse/status on 2026-12-07 (femora/backend/app/schemas.py InferenceStatus).
const LIVE_STATUS = { mode: "on-device", on_device_models: ["Qwen3-4B", "Qwen3-1.7B", "Qwen3-0.6B"], hosted_inference_enabled: false, free_hosted_inference_available: false,
  monthly_inference_budget_usd: 0, hosted_request_permitted: false, local_fallback_recommended: true, reason: "FEMORA's $0 policy: Qwen3 runs in the person's browser (WebGPU). This service never calls a model provider." };
const LIVE_HEALTH = { status: "ok", service: "femora-api", environment: "staging", version: "89ed2e8b0ad6", inference: "on-device", hosted_inference_enabled: false, budget_usd: 0, stores_personal_data: false };

type Call = { url: string; init: RequestInit };
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...headers } });

/** A fake staging server. `status` can be overridden to simulate a hostile or broken server. */
function fakeStaging(opts: { status?: unknown; health?: unknown } = {}) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); calls.push({ url, init });
    if (url.endsWith("/v1/health")) return json(opts.health ?? LIVE_HEALTH);
    if (url.endsWith("/v1/muse/status")) return json(opts.status ?? LIVE_STATUS);
    if (url.endsWith("/v1/muse/respond")) return json({ error: { code: "FREE_INFERENCE_UNAVAILABLE", fallback: "local" } }, 503);
    return json({ error: { code: "NOT_FOUND" } }, 404);
  });
  return { calls, fetcher: fetcher as unknown as typeof fetch };
}
const instant = () => Promise.resolve();
/** A synthetic, unsigned Google-shaped ID token in this tab's session (the server, mocked here, would verify it). */
const TEST_TOKEN = `h.${btoa(JSON.stringify({ email: "leader@example.com", exp: Math.floor(Date.now() / 1000) + 3600 }))}.s`;
const signIn = () => sessionStorage.setItem("femora.google.idtoken", TEST_TOKEN);

/** Asserts that no request carried content: GET only, no body, no marker anywhere, no cookies. */
function expectNoContentSent(calls: Call[]) {
  for (const c of calls) {
    expect(c.init.method ?? "GET").toBe("GET");
    expect(c.init.body).toBeUndefined();
    expect(c.init.credentials).toBe("omit");
    expect(c.url).not.toContain(MARK);
    expect(new URL(c.url).search).toBe("");
    expect(JSON.stringify(c.init.headers ?? {})).not.toContain(MARK);
    expect(JSON.stringify(c.init.headers ?? {})).not.toMatch(/authorization|cookie|api[-_]?key/i);
  }
}

async function talk(provider: MuseProvider, lines: string[]) {
  let state: ConversationState = newState(); const history: EngineMessage[] = []; const turns = [];
  for (const [i, text] of lines.entries()) {
    const r = await respond({ text, messageId: `u${i}`, history: [...history], state, name: "Test", provider });
    state = r.state; turns.push(r.turn);
    history.push({ id: `u${i}`, role: "user", text, at: i }, { id: `a${i}`, role: "assistant", text: r.turn.text, at: i });
  }
  return turns;
}
const SYNTHETIC_CHAT = [`I'm 47 and having hot flushes at night ${MARK}`, `My periods are irregular, is that perimenopause? ${MARK}`];

beforeEach(() => { localStorage.clear(); registerOnDeviceProvider(undefined); });
afterEach(() => { vi.useRealTimers(); registerOnDeviceProvider(undefined); });

describe("test isolation", () => {
  it("blocks real network requests from tests", async () => {
    await expect(fetch(`${URL_}/v1/health`)).rejects.toThrow(/Real network blocked/);
  });
});

describe("configuration", () => {
  it("accepts only https URLs (or http on localhost) without credentials or parameters", () => {
    expect(parseBackendUrl(URL_ + "/")).toBe(URL_);
    expect(parseBackendUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    for (const bad of ["http://example.org", "https://user:pw@example.org", "https://example.org/?key=1", "https://example.org/#x", "javascript:alert(1)", "ftp://x", "", undefined, "not a url"]) expect(parseBackendUrl(bad)).toBeUndefined();
  });
  it("tests run without a configured backend, like the live GitHub Pages build", async () => {
    const { BACKEND_URL } = await import("../muse/providers/backendProvider");
    expect(BACKEND_URL).toBeUndefined();
  });
});

describe("status schema (fail closed)", () => {
  it("parses the real staging response and reports no permission", () => {
    const s = parseStatus(LIVE_STATUS);
    expect(s).toEqual({ mode: "on-device", hosted_inference_enabled: false, hosted_request_permitted: false, local_fallback_recommended: true });
    expect(statusPermits(s)).toBe(false);
  });
  it.each([
    ["missing field", { ...LIVE_STATUS, hosted_request_permitted: undefined }],
    ["string instead of boolean", { ...LIVE_STATUS, hosted_request_permitted: "true" }],
    ["number instead of boolean", { ...LIVE_STATUS, hosted_inference_enabled: 1 }],
    ["null", null], ["array", [LIVE_STATUS]], ["text", "ok"],
  ])("rejects a malformed status: %s", (_n, body) => { expect(parseStatus(body)).toBeNull(); expect(statusPermits(parseStatus(body))).toBe(false); });
  it("needs both server flags to be explicitly true", () => {
    expect(statusPermits(parseStatus({ ...LIVE_STATUS, hosted_request_permitted: true }))).toBe(false);
    expect(statusPermits(parseStatus({ ...LIVE_STATUS, hosted_inference_enabled: true }))).toBe(false);
    expect(statusPermits(parseStatus({ ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true }))).toBe(true);
  });
});

describe("connection: health, status, timeout, retry", () => {
  it("an online server is available but not permitted, using only two content-free GETs", async () => {
    const s = fakeStaging();
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    const snap = await c.check();
    expect(snap.state).toBe("online");
    expect(snap.version).toBe("89ed2e8b0ad6");
    expect(snap.inferencePermitted).toBe(false);
    expect(c.inferencePermitted()).toBe(false);
    expect(s.calls.map((x) => x.url)).toEqual([`${URL_}/v1/health`, `${URL_}/v1/muse/status`]);
    expectNoContentSent(s.calls);
    for (const x of s.calls) { expect(x.init.referrerPolicy).toBe("no-referrer"); expect(x.init.redirect).toBe("error"); expect(x.init.headers).toEqual(CHECK_INIT.headers); }
  });
  it("times out, retries twice with backoff, then reports timeout", async () => {
    const fetcher = vi.fn((_u: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const sleep = vi.fn((_ms: number) => instant());
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep, timeoutMs: 10 });
    const snap = await c.check();
    expect(snap.state).toBe("timeout");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((x) => x[0])).toEqual([500, 1500]);
    expect(c.inferencePermitted()).toBe(false);
  });
  it("retries 5xx and recovers", async () => {
    let n = 0;
    const fetcher = vi.fn(async (u: RequestInfo | URL) => String(u).endsWith("/v1/health") && n++ < 2 ? json({}, 503) : json(String(u).endsWith("/v1/health") ? LIVE_HEALTH : LIVE_STATUS));
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    expect((await c.check()).state).toBe("online");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("honours Retry-After on 429 (capped) and reports rate-limited", async () => {
    const fetcher = vi.fn(async () => json({}, 429, { "Retry-After": "2" }));
    const sleep = vi.fn((_ms: number) => instant());
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep });
    expect((await c.check()).state).toBe("rate-limited");
    expect(sleep.mock.calls.map((x) => x[0])).toEqual([2000, 2000]);
  });
  it("retries 500 and reports an unverifiable server after the retries are used up", async () => {
    const fetcher = vi.fn(async () => json({ error: "boom" }, 500));
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    expect((await c.check()).state).toBe("unexpected");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(c.inferencePermitted()).toBe(false);
  });
  it("a 503 from health is retried, then reported without permission", async () => {
    const fetcher = vi.fn(async () => json({}, 503));
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    expect((await c.check()).inferencePermitted).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("reset() forgets a cached permission immediately", async () => {
    const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true } });
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    await c.check(); expect(c.inferencePermitted()).toBe(true);
    c.reset();
    expect(c.inferencePermitted()).toBe(false);
    expect(c.snapshot().state).toBe("off");
  });
  it("does not retry 4xx", async () => {
    const fetcher = vi.fn(async () => json({}, 404));
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    expect((await c.check()).state).toBe("unexpected");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("reports a network/CORS failure as unreachable after retries", async () => {
    const fetcher = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    const snap = await c.check();
    expect(snap.state).toBe("unreachable");
    expect(snap.message).toMatch(/keeps working on this device/);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("fails closed on a malformed status or an unhealthy health body", async () => {
    for (const s of [fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: "yes" } }), fakeStaging({ health: { status: "degraded" }, status: { ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true } })]) {
      const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
      expect((await c.check()).state).toBe("unexpected");
      expect(c.inferencePermitted()).toBe(false);
    }
  });
  it("opens a circuit breaker after a failure; the manual check bypasses it", async () => {
    let t = 1_000_000; const fetcher = vi.fn(async () => { throw new TypeError("down"); });
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant, now: () => t, breakerMs: 60_000 });
    await c.check(); const after = fetcher.mock.calls.length;
    await c.check(); expect(fetcher.mock.calls.length).toBe(after);            // skipped: circuit open
    await c.check({ force: true }); expect(fetcher.mock.calls.length).toBeGreaterThan(after);
    const n = fetcher.mock.calls.length; t += 61_000; await c.check(); expect(fetcher.mock.calls.length).toBeGreaterThan(n);
  });
  it("caches a fresh status (no polling) and treats a stale permission as no permission", async () => {
    let t = 1_000_000;
    const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true } });
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant, now: () => t, freshMs: 300_000 });
    await c.check(); await c.check(); await c.check();
    expect(s.calls).toHaveLength(2);
    expect(c.inferencePermitted()).toBe(true);
    t += 300_001;
    expect(c.inferencePermitted()).toBe(false);
    expect(c.snapshot().inferencePermitted).toBe(false);
  });
  it("does nothing at all when no backend is configured", async () => {
    const fetcher = vi.fn();
    const c = createBackendConnection({ url: undefined, fetcher: fetcher as unknown as typeof fetch });
    expect((await c.check({ force: true })).state).toBe("not-configured");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("provider selection", () => {
  const conn = (permitted: boolean) => ({ url: URL_, inferencePermitted: () => permitted, snapshot: () => ({ state: "online" as const, message: "", inferencePermitted: permitted }), check: async () => ({ state: "online" as const, message: "", inferencePermitted: permitted }), reset: () => {}, subscribe: () => () => {} });
  it("defaults to the local engine", () => { expect(activeMuseProvider(conn(false))).toBe(localProvider); });
  it("an online staging server alone never selects the backend, even with hosted consent", () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
    expect(activeMuseProvider(conn(false))).toBe(localProvider);
  });
  it("server permission without the person's consent never selects the backend", () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: false });
    expect(activeMuseProvider(conn(true))).toBe(localProvider);
  });
  it("selects the backend only with the staging opt-in AND hosted consent AND fresh server permission", () => {
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true });
    expect(activeMuseProvider(conn(true))).toBe(localProvider);              // staging checks off
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true, stagingChecks: true });
    expect(activeMuseProvider(conn(true))).toBe(localProvider);              // not signed in
    signIn();
    expect(activeMuseProvider(conn(true)).meta.id).toBe("femora-backend");
    sessionStorage.clear();
  });
  it("re-reads consent at send time: withdrawing it after selection blocks the request", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true, stagingChecks: true });
    signIn();
    const p = activeMuseProvider(conn(true));
    sessionStorage.clear();
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true, stagingChecks: false });
    expect(p.available()).toBe(false);
    await expect(p.generate({ system: "", summary: "", recent: [], grounding: [], draft: "d" })).rejects.toThrow("hosted-disabled");
  });
  it("keeps the person's own llama.cpp server first", () => {
    save("llama", { url: "http://127.0.0.1:8080", enabled: true, maxTokens: 300 });
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true });
    expect(activeMuseProvider(conn(true)).meta.kind).toBe("user-server");
  });
  it("uses a registered on-device provider before any backend, and ignores it when unavailable", () => {
    const onDevice: MuseProvider = { meta: { id: "webgpu-test", kind: "local", label: "test" }, available: () => true, health: async () => ({ ok: true, detail: "" }), generate: async (r) => r.draft };
    registerOnDeviceProvider(onDevice);
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true });
    expect(activeMuseProvider(conn(true))).toBe(onDevice);
    registerOnDeviceProvider({ ...onDevice, available: () => false });
    expect(activeMuseProvider(conn(false))).toBe(localProvider);
  });
});

describe("existing llama.cpp provider", () => {
  it("is still selected first and talks only to the person's own server", async () => {
    save("llama", { url: "http://127.0.0.1:8080", enabled: true, maxTokens: 300 });
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
    const staging = fakeStaging();
    const c = createBackendConnection({ url: URL_, fetcher: staging.fetcher, sleep: instant });
    await c.check();
    const p = activeMuseProvider(c);
    expect(p.meta.kind).toBe("user-server");
    const own = vi.fn(async () => json({ choices: [{ message: { content: "Perimenopause is the time before your last period." } }] }));
    const { userServerProvider } = await import("../muse/providers/userServerProvider");
    const llama = userServerProvider({ url: "http://127.0.0.1:8080", enabled: true, maxTokens: 300 } as never, own as unknown as typeof fetch);
    expect(await llama.generate({ system: "s", summary: "", recent: [{ role: "user", text: "What is perimenopause?" }], grounding: [], draft: "d" })).toMatch(/Perimenopause/);
    expect((own.mock.calls[0] as unknown as [string])[0]).toBe("http://127.0.0.1:8080/v1/chat/completions");
    expect(staging.calls.filter((x) => x.init.method === "POST")).toHaveLength(0);
  });
});

describe("privacy: an online staging server cannot receive conversation content", () => {
  it("full conversation with staging online and every user toggle on sends zero POSTs and no content", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
    const s = fakeStaging();
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    expect((await c.check()).state).toBe("online");
    const provider = activeMuseProvider(c);
    expect(provider).toBe(localProvider);
    const turns = await talk(provider, SYNTHETIC_CHAT);
    expect(turns.every((t) => t.provider.startsWith("muse-local") || t.provider.startsWith("safety") || t.provider.startsWith("muse-library"))).toBe(true);
    expect(s.calls.filter((x) => x.init.method === "POST")).toHaveLength(0);
    expect(s.calls).toHaveLength(2);
    expectNoContentSent(s.calls);
  });
  it("calling the backend provider directly still sends nothing while the server says not permitted", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true });
    const s = fakeStaging();
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    await c.check();
    const p = backendProvider(URL_, () => true, s.fetcher, () => c.inferencePermitted());
    expect(p.available()).toBe(false);
    await expect(p.generate({ system: "s", summary: `She has told me: age 47 ${MARK}`, recent: [{ role: "user", text: SYNTHETIC_CHAT[0] }], grounding: [], draft: "d" })).rejects.toThrow("hosted-disabled");
    expect(s.calls.filter((x) => x.url.endsWith("/v1/muse/respond"))).toHaveLength(0);
    expectNoContentSent(s.calls);
  });
  it("a hostile server returning a non-boolean 'true' is not trusted", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true });
    const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: "true", hosted_inference_enabled: "true" } });
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    await c.check();
    const turns = await talk(activeMuseProvider(c), SYNTHETIC_CHAT);
    expect(turns).toHaveLength(2);
    expect(s.calls.some((x) => x.init.method === "POST")).toBe(false);
  });
  it("the staging opt-in alone never authorises content, even if the server permits it", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: false });
    const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true } });
    const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    await c.check();
    expect(c.inferencePermitted()).toBe(true);
    await talk(activeMuseProvider(c), SYNTHETIC_CHAT);
    expect(s.calls.some((x) => x.init.method === "POST")).toBe(false);
  });
  it("only when both server flags are true AND both opt-ins are on AND the person is signed in would the gate open (contract check, mocked server)", async () => {
    for (const [req, inf, signedIn, expectPost] of [[false, false, true, false], [true, false, true, false], [false, true, true, false], [true, true, false, false], [true, true, true, true]] as const) {
      localStorage.clear(); sessionStorage.clear();
      if (signedIn) signIn();
      savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
      const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: req, hosted_inference_enabled: inf } });
      const c = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
      await c.check();
      const saved = globalThis.fetch; globalThis.fetch = s.fetcher;   // the registry's provider uses global fetch
      try { await talk(activeMuseProvider(c), [`What is perimenopause? ${MARK}`]); } finally { globalThis.fetch = saved; }
      expect(s.calls.some((x) => x.init.method === "POST")).toBe(expectPost);
    }
  });
  it("provider errors recorded in turn metadata are codes, never message text", async () => {
    const s = fakeStaging();
    const p = backendProvider(URL_, () => true, s.fetcher, () => true, () => TEST_TOKEN);   // permitted and signed in; server answers 503
    const turns = await talk(p, [`What is perimenopause? ${MARK}`]);
    expect(turns[0].provider).toMatch(/^muse-local/);
    expect(JSON.stringify(turns[0].quality)).toContain("provider-error:FREE_INFERENCE_UNAVAILABLE");
    expect(JSON.stringify(turns[0].quality)).not.toContain(MARK);
    const post = s.calls.find((x) => x.init.method === "POST")!;
    expect(post.init.credentials).toBe("omit");
    expect(post.url).not.toContain(MARK);
  });
});

describe("local Muse is never blocked by staging", () => {
  it("answers while a staging check is still hanging", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true, hostedModel: true });
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));   // never answers
    const c = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, timeoutMs: 60_000 });
    void c.check();
    const t0 = performance.now();
    const turns = await talk(activeMuseProvider(c), ["What is perimenopause?"]);
    expect(turns[0].text.length).toBeGreaterThan(0);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(c.snapshot().state).toBe("checking");
  });
});

describe("useBackendStatus: automatic check only when configured and opted in", () => {
  it("makes no request when the person hasn't opted in", async () => {
    const s = fakeStaging();
    const connection = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    const { result } = renderHook(() => useBackendStatus({ autoCheck: true, connection }));
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.snapshot.state).toBe("off");
    expect(s.calls).toHaveLength(0);
  });
  it("makes no request when no server is configured", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    const s = fakeStaging();
    const connection = createBackendConnection({ url: undefined, fetcher: s.fetcher });
    const { result } = renderHook(() => useBackendStatus({ autoCheck: true, connection }));
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.snapshot.state).toBe("not-configured");
    expect(s.calls).toHaveLength(0);
  });
  it("checks once when opted in, does not poll, and re-checks on the manual button", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    const s = fakeStaging();
    const connection = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    const { result, rerender } = renderHook(() => useBackendStatus({ autoCheck: true, connection }));
    await waitFor(() => expect(result.current.snapshot.state).toBe("online"));
    rerender(); await new Promise((r) => setTimeout(r, 50));
    expect(s.calls).toHaveLength(2);
    await act(async () => { await result.current.check(); });
    expect(s.calls).toHaveLength(4);
    expectNoContentSent(s.calls);
  });
  it("the manual button re-checks after a failure even while the circuit breaker is open", async () => {
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    let up = false;
    const fetcher = vi.fn(async (u: RequestInfo | URL) => { if (!up) throw new TypeError("down"); return json(String(u).endsWith("/v1/health") ? LIVE_HEALTH : LIVE_STATUS); });
    const connection = createBackendConnection({ url: URL_, fetcher: fetcher as unknown as typeof fetch, sleep: instant });
    const { result } = renderHook(() => useBackendStatus({ autoCheck: true, connection }));
    await waitFor(() => expect(result.current.snapshot.state).toBe("unreachable"));
    up = true;
    await act(async () => { await result.current.check(); });
    expect(result.current.snapshot.state).toBe("online");
  });
  it("switching checks off clears a cached permission; switching on runs exactly one check", async () => {
    const s = fakeStaging({ status: { ...LIVE_STATUS, hosted_request_permitted: true, hosted_inference_enabled: true } });
    const connection = createBackendConnection({ url: URL_, fetcher: s.fetcher, sleep: instant });
    const { result } = renderHook(() => useBackendStatus({ connection }));   // like Settings: no auto-check
    await new Promise((r) => setTimeout(r, 20));
    expect(s.calls).toHaveLength(0);
    act(() => result.current.setEnabled(true));
    await waitFor(() => expect(connection.inferencePermitted()).toBe(true));
    expect(s.calls).toHaveLength(2);
    act(() => result.current.setEnabled(false));
    expect(connection.inferencePermitted()).toBe(false);
    expect(result.current.snapshot.state).toBe("off");
  });
  it("turning the opt-in on and off is stored separately from hosted-reply consent", () => {
    const connection = createBackendConnection({ url: URL_, fetcher: fakeStaging().fetcher });
    const { result } = renderHook(() => useBackendStatus({ connection }));
    act(() => result.current.setEnabled(true));
    const stored = JSON.parse(Object.entries(localStorage).find(([k]) => k.includes("muse:privacy"))![1] as string);
    expect(JSON.stringify(stored)).toContain('"stagingChecks":true');
    expect(JSON.stringify(stored)).toContain('"hostedModel":false');
  });
});
