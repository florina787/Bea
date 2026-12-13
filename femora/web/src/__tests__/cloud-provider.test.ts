// Phase C: the streaming backend provider and the engine's fallbacks. Every network call is mocked.
import { describe, expect, it, vi } from "vitest";
import { backendProvider, sseEvents, BackendError } from "../muse/providers/backendProvider";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import type { ProviderRequest } from "../muse/providers/types";

const URL_ = "https://femora-api-staging.example.run.app";
const REQ: ProviderRequest = { system: "s", summary: "", recent: [{ role: "user", text: "hi" }], grounding: [], draft: "Draft." };
const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function streamOf(parts: string[], status = 200, type = "text/event-stream", headers: Record<string, string> = {}) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } });
  return new Response(body, { status, headers: { "Content-Type": type, ...headers } });
}
const provider = (res: () => Response | Promise<Response>) => {
  const fetcher = vi.fn(async () => res());
  return { fetcher, p: backendProvider(URL_, () => true, fetcher as unknown as typeof fetch, () => true, () => "google-id-token") };
};

describe("server-sent events", () => {
  it("parses events split across arbitrary chunk boundaries and drops malformed ones", async () => {
    const whole = ev("meta", { request_id: "r" }) + "event: delta\ndata: not-json\n\n" + ev("delta", { text: "Hello there. " }) + ev("done", { stats: {} });
    const chunks = whole.match(/.{1,7}/gs)!;
    const out: string[] = [];
    for await (const e of sseEvents(streamOf(chunks).body!)) out.push(e.event);
    expect(out).toEqual(["meta", "delta", "done"]);
  });
});

describe("streaming backend provider", () => {
  it("streams sentences and joins them for generate()", async () => {
    const { p, fetcher } = provider(() => streamOf([ev("meta", {}), ev("delta", { text: "One. " }), ev("delta", { text: "Two." }), ev("done", { stats: { output_tokens: 3 } })]));
    const seen: string[] = [];
    for await (const t of p.stream!(REQ)) seen.push(t);
    expect(seen).toEqual(["One. ", "Two."]);
    expect(await p.generate(REQ)).toBe("One. Two.");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${URL_}/v1/muse/respond`);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    expect(JSON.parse(init.body as string)).toEqual(REQ);
  });
  it("an error event (e.g. an ungrounded number) throws its code", async () => {
    const { p } = provider(() => streamOf([ev("delta", { text: "One. " }), ev("error", { code: "NUMBER_NOT_IN_EVIDENCE", fallback: "local" })]));
    await expect(p.generate(REQ)).rejects.toThrow("NUMBER_NOT_IN_EVIDENCE");
  });
  it("a stream that ends without 'done' is an error, not a partial answer", async () => {
    const { p } = provider(() => streamOf([ev("delta", { text: "Half a sen" })]));
    await expect(p.generate(REQ)).rejects.toThrow("stream-ended");
  });
  it("structured refusals keep their code and Retry-After; odd codes are not trusted", async () => {
    const { p } = provider(() => new Response(JSON.stringify({ error: { code: "USER_DAILY_LIMIT" } }), { status: 429, headers: { "Retry-After": "120" } }));
    const err = (await p.generate(REQ).then(() => null, (e: unknown) => e)) as BackendError;
    expect(err).toBeInstanceOf(BackendError);
    expect([err.code, err.retryAfterS]).toEqual(["USER_DAILY_LIMIT", 120]);
    const { p: p2 } = provider(() => new Response(JSON.stringify({ error: { code: "<script>" } }), { status: 403 }));
    await expect(p2.generate(REQ)).rejects.toThrow("backend-403");
  });
  it("refuses a 200 that isn't an event stream", async () => {
    const { p } = provider(() => new Response(JSON.stringify({ text: "x" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(p.generate(REQ)).rejects.toThrow("bad-stream");
  });
  it("never sends without sign-in, and never sends cookies", async () => {
    const fetcher = vi.fn();
    const p = backendProvider(URL_, () => true, fetcher as unknown as typeof fetch, () => true, () => null);
    expect(p.available()).toBe(false);
    await expect(p.generate(REQ)).rejects.toThrow("sign-in-required");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("the person's Stop aborts the request", async () => {
    const ctl = new AbortController();
    const fetcher = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const p = backendProvider(URL_, () => true, fetcher as unknown as typeof fetch, () => true, () => "t");
    const pending = p.generate(REQ, ctl.signal);
    ctl.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe("engine with the cloud provider", () => {
  const talk = async (res: () => Response) => {
    const { p } = provider(res);
    const r = await respond({ text: "What is perimenopause?", messageId: "u1", history: [], state: newState(), name: "Test", provider: p });
    return r.turn;
  };
  it("uses a grounded cloud reply and credits the cloud model", async () => {
    const turn = await talk(() => streamOf([ev("delta", { text: "Perimenopause is the transition before menopause, when hormone levels change. " }), ev("done", {})]));
    expect(turn.provider).toBe("femora-backend");
    expect(turn.text).toContain("transition before menopause");
  });
  it("falls back to Muse's own answer when the server holds back an ungrounded number", async () => {
    const turn = await talk(() => streamOf([ev("error", { code: "NUMBER_NOT_IN_EVIDENCE" })]));
    expect(turn.provider).toMatch(/^muse-local/);
    expect(JSON.stringify(turn.quality)).toContain("provider-error:NUMBER_NOT_IN_EVIDENCE");
  });
  it("falls back when a limit is reached", async () => {
    const turn = await talk(() => new Response(JSON.stringify({ error: { code: "DAILY_LIMIT_REACHED" } }), { status: 429 }));
    expect(turn.provider).toMatch(/^muse-local/);
    expect(turn.text.length).toBeGreaterThan(20);
  });
});
