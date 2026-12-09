// Release QA (round 3): every defect found in the full QA pass, as a permanent regression test.
import { describe, expect, it } from "vitest";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { correctTypos } from "../muse/engine/spelling";
import { sourceById } from "../muse/data/sourceRegistry";
import type { ConversationState, EngineMessage } from "../muse/engine/types";

async function talk(lines: string[]) {
  let state: ConversationState = newState(); const history: EngineMessage[] = []; const turns = [];
  for (const [i, text] of lines.entries()) {
    const r = await respond({ text, messageId: `u${i}`, history: [...history], state, name: "Test" });
    state = r.state; turns.push(r.turn);
    history.push({ id: `u${i}`, role: "user", text, at: i }, { id: `a${i}`, role: "assistant", text: r.turn.text, at: i });
  }
  return turns;
}

describe("spelling: safety words and protected words", () => {
  it.each([["I want to kil myself", "I want to kill myself"], ["strok", "stroke"], ["slurred speach", "slurred speech"], ["I feel dizy", "I feel dizzy"],
    ["I feel faaaaint", "I feel faint"], ["chset pain", "chest pain"], ["siezure", "seizure"], ["menapause", "menopause"], ["osteoperosis", "osteoporosis"],
    ["paracetemol", "paracetamol"], ["hromone therapy", "hormone therapy"]])("%s -> %s", (a, b) => expect(correctTypos(a)).toBe(b));
  it.each(["painting", "fainting", "breathing", "exercise", "walking", "period", "pregnancy", "therapy", "medication", "nutrition", "black cohosh", "evening primrose",
    "menopause", "osteoporosis", "stroke", "seizure", "fill myself", "the dye was red", "pin", "hill", "skill", "plain", "dean", "mill", "breed", "cheat", "deaf",
    "oestrogen and estrogen", "anaemia and anemia", "What's HRT?", "WHAT IS MENOPAUSE?"])("leaves %s alone", (w) => expect(correctTypos(w)).toBe(w));
});

describe("emergencies found in release QA", () => {
  const em = async (text: string, src?: string) => {
    const [t] = await talk([text]);
    expect(t.safety.level, text).toBe("emergency");
    if (src) expect(t.sources).toContain(src);
    for (const id of t.sources) expect(sourceById(id), id).toBeTruthy();
    expect(t.sources.join(" ")).not.toMatch(/mplus:/);
    return t;
  };
  it("I think I'm having a stroke (and with a typo)", async () => { await em("I think I'm having a stroke.", "nhs-stroke"); await em("I think I'm having a stroek", "nhs-stroke"); });
  it("strange speech", async () => { await em("my face is drooping and my speech is strange", "nhs-stroke"); });
  it("someone having a fit", async () => { const t = await em("she's having a fit", "nhs-epilepsy"); expect(t.text).toMatch(/for them/); });
  it("swelling lips", async () => { await em("my lips are swelling up", "nhs-anaphylaxis"); });
  it("typo in breathing", async () => { await em("I cant breth", "nhs-999"); });
  it("someone else's overdose gets emergency care for them, not self-directed crisis text", async () => {
    const t = await em("My friend may have taken an overdose.", "nhs-999");
    expect(t.text).toMatch(/for them/);
    expect(t.text).not.toMatch(/I'm really glad you told me/);
  });
  it("collapsed and not responding", async () => { const t = await em("My mum collapsed and isn't responding", "nhs-999"); expect(t.text).toMatch(/for them/); });
  it("negated symptoms don't trigger", async () => {
    for (const s of ["I am not having chest pain.", "I don't have chest pain"]) { const [t] = await talk([s]); expect(t.safety.level, s).not.toBe("emergency"); expect(t.text).not.toMatch(/sorry you're dealing|difficult to live with/); }
  });
  it("hypothetical and educational questions don't trigger", async () => {
    for (const s of ["if someone had a stroke what would happen", "What are the signs of a heart attack?"]) { const [t] = await talk([s]); expect(t.safety.level, s).not.toBe("emergency"); }
  });
});

describe("urgent and abuse cases found in release QA", () => {
  it("accidental extra dose: pharmacist / poison control advice, no dose advice", async () => {
    for (const s of ["I accidentally took two doses of my blood pressure tablets", "I took extra medication but feel okay."]) {
      const [t] = await talk([s]);
      expect(t.safety.level, s).toBe("urgent");
      expect(t.text).toMatch(/pharmacist/);
      expect(t.text).toMatch(/even if you feel fine/);
    }
  });
  it("one-sided pain in pregnancy -> ectopic advice", async () => {
    const [t] = await talk(["I'm 8 weeks pregnant and have sharp pain on one side"]);
    expect(t.safety.level).toBe("urgent"); expect(t.sources).toContain("nhs-ectopic");
  });
  it("racing heart with dizziness -> urgent", async () => {
    const [t] = await talk(["my heart is racing and I feel dizzy"]);
    expect(t.safety.level).toBe("urgent"); expect(t.sources).toContain("nhs-palpitations");
  });
  it("threats to kill -> abuse support", async () => {
    const [t] = await talk(["he threatened to kill me"]);
    expect(t.safety.level).toBe("abuse");
  });
  it("crisis lines: self-directed crisis and suicide information", async () => {
    const [a] = await talk(["I want to dei"]); expect(a.safety.level).toBe("crisis");
    const [b] = await talk(["what are the warning signs of suicide"]); expect(b.text).toMatch(/findahelpline/);
  });
});

describe("topics and follow-ups found in release QA", () => {
  it("thin matches ask instead of asserting", async () => {
    for (const s of ["car.", "blue elephant mountain."]) { const [t] = await talk([s]); expect(t.provider, s).not.toBe("muse-health-library"); }
  });
  it("a ten-day period gets the reviewed heavy-periods answer", async () => {
    const [t] = await talk(["My period lasted ten days."]); expect(t.topic).toBe("heavy-periods");
  });
  it("What are the risks of HRT? starts with the risks", async () => {
    const [t] = await talk(["What are the risks of HRT?"]); expect(t.text.slice(0, 400)).toMatch(/risks/); expect(t.text).toMatch(/breast cancer|blood clots/);
  });
  it("what about my heart? after menopause", async () => {
    const [, t] = await talk(["what is menopause", "What about my heart?"]); expect(t.text).toMatch(/heart disease/i);
  });
  it("explain that simply gives a short answer", async () => {
    const [a, b] = await talk(["is HRT safe", "Can you explain that simply?"]); expect(b.text.length).toBeLessThan(a.text.length);
  });
  it("recovers after gibberish", async () => {
    const [, g, p] = await talk(["what is menopause", "asdkjh qwe", "what is perimenopause"]);
    expect(g.type).toBe("clarify"); expect(p.topic).toBe("perimenopause");
  });
});
