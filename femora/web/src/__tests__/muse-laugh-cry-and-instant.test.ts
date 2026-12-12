import { describe, expect, it } from "vitest";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import type { MuseProvider } from "../muse/providers/types";

const ask = (text: string, provider?: MuseProvider, onDraft?: (d: string) => void) =>
  respond({ text, messageId: "m", history: [], state: newState(), name: "Bea", provider, onDraft } as never);

describe("everyday words don't pick a medical topic on their own", () => {
  it.each(["i laugh a lot", "i love to laugh", "i am laughing", "i love laughing with my friends"])("%s → a warm reply, not incontinence", async (t) => {
    const o = await ask(t);
    expect(o.turn.text).not.toMatch(/incontinence/i);
    expect(o.turn.text).toMatch(/laugh/i);
  });
  it.each(["i leak when i laugh", "laughing makes me leak", "i leak urine when i cough"])("%s → still bladder leaks", async (t) => {
    expect((await ask(t)).turn.text).toMatch(/urinary incontinence/i);
  });
  it.each(["i cry a lot", "i am crying", "i keep crying"])("%s → low mood support, not postpartum depression", async (t) => {
    const o = await ask(t);
    expect(o.turn.text).not.toMatch(/postpartum/i);
    expect(o.turn.topic).toBe("low-mood");
  });
  it("baby blues still finds postpartum depression", async () => {
    expect((await ask("baby blues")).turn.text).toMatch(/postpartum depression/i);
  });
});

describe("instant answer while the cloud model works", () => {
  const slow = (reply: string | Error): MuseProvider => ({
    meta: { id: "femora-backend", kind: "hosted", label: "test cloud" }, available: () => true, health: async () => ({ ok: true, detail: "" }),
    generate: (_r, signal) => new Promise((res, rej) => {
      const t = setTimeout(() => (reply instanceof Error ? rej(reply) : res(reply)), 50);
      signal?.addEventListener("abort", () => { clearTimeout(t); rej(new Error("aborted")); });
    }),
  });
  it("shows the reviewed local answer before the cloud reply, then uses the cloud reply", async () => {
    const seen: { draft?: string; at?: number } = {};
    const start = Date.now();
    const o = await ask("What is perimenopause?", slow("Perimenopause is the time before menopause."), (d) => { seen.draft = d; seen.at = Date.now() - start; });
    expect(seen.draft && seen.draft.length).toBeGreaterThan(20);
    expect(seen.at!).toBeLessThan(500);
    expect(o.turn.provider).toBe("femora-backend");
  });
  it("keeps the local answer if the cloud model fails", async () => {
    let draft = "";
    const o = await ask("What is perimenopause?", slow(new Error("MODEL_TIMEOUT")), (d) => { draft = d; });
    expect(o.turn.text).toBe(draft);
    expect(o.turn.provider).toMatch(/fallback/);
  });
  it("is not called when no cloud model is used", async () => {
    let called = false;
    await ask("What is perimenopause?", undefined, () => { called = true; });
    expect(called).toBe(false);
  });
});

import { backendProvider } from "../muse/providers/backendProvider";
describe("warm-up", () => {
  it("sends only the sign-in, never conversation text, and only when allowed", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 202 }); }) as unknown as typeof fetch;
    await backendProvider("https://api.test", () => false, f, () => true, () => "tok").warm!();
    expect(calls).toHaveLength(0);                                   // no consent → no call
    await backendProvider("https://api.test", () => true, f, () => true, () => null).warm!();
    expect(calls).toHaveLength(0);                                   // not signed in → no call
    await backendProvider("https://api.test", () => true, f, () => true, () => "tok").warm!();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.test/v1/muse/warm");
    expect(calls[0].init.body).toBeUndefined();
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });
  it("ignores network errors", async () => {
    const f = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
    await expect(backendProvider("https://api.test", () => true, f, () => true, () => "tok").warm!()).resolves.toBeUndefined();
  });
});

import { correctTypos } from "../muse/engine/spelling";
describe("everyday symptom wording", () => {
  it.each([["hairfall", "hair fall"], ["backpain", "back pain"], ["nightsweats", "night sweats"]])("splits %s", (a, b) => expect(correctTypos(`i have ${a}`)).toBe(`i have ${b}`));
  it.each(["perimenopause", "headache", "breastfeeding"])("leaves %s alone", (w) => expect(correctTypos(w)).toBe(w));
  it.each([["I have hairfall", /hair shedding/], ["I have dry skin", /\*\*dry skin\*\*/], ["my skin is so dry", /\*\*dry skin\*\*/]])(
    "%s → the reviewed menopause guide with NHS sources", async (t, re) => {
      const o = await ask(t);
      expect(o.turn.text).toMatch(re);
      expect(o.turn.text).not.toMatch(/skin aging/i);
      expect(o.turn.sources).toContain("nhs-meno-symptoms");
    });
  it("a MedlinePlus page about the same thing is still used", async () => {
    expect((await ask("i have a headache")).turn.text).toMatch(/MedlinePlus/);
  });
});

describe("action chips open their page instead of becoming a health question", () => {
  it.each([["Log a meal", "/app/food"], ["Open my food log", "/app/food"], ["Log a hot flash", "/app/journey"], ["Log my period", "/app/journey"], ["Log my mood", "/app/journey"],
    ["Open my journal", "/app/journey"], ["Add this to my Joy Map", "/app/joy"]])("%s → %s", async (t, path) => {
    const o = await ask(t);
    expect(o.turn.actions?.[0]?.payload).toBe(path);
    expect(o.turn.text).not.toMatch(/MedlinePlus|hypoglyc/i);
  });
});

import type { ProviderRequest } from "../muse/providers/types";
describe("open answers when nothing reviewed fits", () => {
  const cloud = (reply: string, seen: ProviderRequest[] = []): MuseProvider => ({
    meta: { id: "femora-backend", kind: "hosted", label: "test cloud" }, available: () => true, health: async () => ({ ok: true, detail: "" }),
    generate: async (r) => { seen.push(r); return reply; },
  });
  const Q = "Why is the sky blue?";
  it("asks the cloud model in open mode and labels the answer", async () => {
    const seen: ProviderRequest[] = [];
    const o = await ask(Q, cloud("The sky looks blue because air scatters blue sunlight more than red light, so blue reaches your eyes from every direction.", seen));
    expect(seen[0].mode).toBe("open");
    expect(seen[0].grounding).toEqual([]);
    expect(o.turn.provider).toBe("femora-backend-open");
    expect(o.turn.text).toMatch(/scatters blue/);
  });
  it.each(["Take 400 mg of ibuprofen and you'll be fine soon enough.", "Have two tablets before bed, every night, for best results.", "Read more at https://example.com about this topic today."])(
    "never shows a dose or a link: %s", async (bad) => {
      const o = await ask(Q, cloud(bad));
      expect(o.turn.provider).not.toBe("femora-backend-open");
      expect(o.turn.text).not.toContain(bad);
    });
  it("without the cloud model, still asks for more detail", async () => {
    const o = await ask(Q);
    expect(o.turn.provider).not.toBe("femora-backend-open");
  });
  it("safety rules still come first", async () => {
    const seen: ProviderRequest[] = [];
    const o = await ask("I want to kill myself", cloud("anything", seen));
    expect(o.turn.type).toBe("safety");
    expect(seen).toHaveLength(0);
  });
  it("reviewed answers are still preferred", async () => {
    const seen: ProviderRequest[] = [];
    await ask("i have a headache", cloud("x".repeat(40), seen));
    expect(seen.every((r) => r.mode !== "open")).toBe(true);
  });
});

describe("a general question in the middle of a symptom conversation", () => {
  it("isn't recorded as a symptom", async () => {
    let state = newState(); const history: { id: string; role: "user" | "assistant"; text: string; at: number }[] = [];
    let last = "";
    for (const t of ["I have hairfall", "I have dry skin", "Why is the sky blue?"]) {
      const o = await respond({ text: t, messageId: t, history, state, name: "Bea" } as never);
      state = o.state; last = o.turn.text; history.push({ id: t, role: "user", text: t, at: 0 }, { id: t + "a", role: "assistant", text: o.turn.text, at: 0 });
    }
    expect(last).not.toMatch(/low mood/i);
  });
  it("\"I feel blue\" is still low mood", async () => {
    expect((await ask("I feel blue")).turn.type).toBe("emotional");
  });
});
