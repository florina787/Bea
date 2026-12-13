// Regression tests from the randomized QA round: typos, emergency sources, wrong library topics, small talk,
// venting, follow-ups and specific-over-generic answers.
import { describe, expect, it } from "vitest";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { correctTypos } from "../muse/engine/spelling";
import { assessSafety } from "../muse/engine/safetyEngine";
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

describe("typo correction", () => {
  it.each([["I'm bleeding heavily adn feel faint", "I'm bleeding heavily and feel faint"], ["what isp erimenopause", "what is perimenopause"],
    ["what is osteoproosis", "what is osteoporosis"], ["is RHT safe", "is hrt safe"], ["I can't breateh properly", "I can't breathe properly"],
    ["ca nI drink alcohol", "can I drink alcohol"], ["what is a goodb reakfast", "what is a good breakfast"], ["I want ot vent", "I want to vent"]])("%s", (typed, fixed) => {
    expect(correctTypos(typed)).toBe(fixed);
  });
  it.each(["form a group", "sit and rest", "flower beds", "hearts and minds", "I love painting", "dog breeding", "the cat sat on the mat"])("leaves real words alone: %s", (s) => {
    expect(correctTypos(s)).toBe(s);
  });
});

describe("emergencies", () => {
  it.each([["I'm bleeding heavily adn feel faint", "nhs-heavy"], ["I can't breateh properly", "nhs-999"], ["crushing chest pain going down my arm", "nhs-heart-attack"],
    ["my face is drooping", "nhs-stroke"], ["I think I'm having a seizure", "nhs-epilepsy"], ["worst headache of my life", "nhs-brain-aneurysm"], ["I fainted", "nhs-fainting"]])("%s cites %s", async (text, src) => {
    const [t] = await talk([text]);
    expect(t.safety.level).toBe("emergency");
    expect(t.sources).toContain(src);
    for (const id of t.sources) expect(sourceById(id), id).toBeTruthy();
  });
  it("an overdose gets medical advice and a crisis line", async () => {
    const [t] = await talk(["I took too many pills"]);
    expect(t.text).toMatch(/even if you feel okay/);
    expect(t.text).toMatch(/findahelpline|crisis/i);
    const [c] = await talk(["I took an overdose of paracetamol"]);
    expect(c.safety.level).toBe("crisis");
    expect(c.text).toMatch(/medical help now/);
  });
  it("asks gently about 'I want to dye'", () => {
    expect(assessSafety("i want to dye").reason).toBe("ambiguous-dye");
    expect(assessSafety("I want to dye my hair").level).toBe("none");
  });
});

describe("no wrong library topics", () => {
  it.each(["I had a hard week", "cool", "same as before", "nobody understands me", "what can you do", "ok", "lol"])("%s is not a MedlinePlus topic", async (text) => {
    const [t] = await talk([text]);
    expect(t.sources.join(" ")).not.toMatch(/mplus:/);
  });
  it.each([["black cohosh", /herbal/i], ["evening primrose", /herbal/i], ["what is a good breakfast", /nutrition/i], ["is sugar bad for me", /carbohydrate/i]])("%s", async (text, re) => {
    const [t] = await talk([text]);
    expect(t.text).toMatch(re);
  });
  it("no sympathy opener for a request", async () => {
    const [t] = await talk(["make a schedule for my vitamins"]);
    expect(t.text).not.toMatch(/difficult to live with|sorry you're dealing/);
    expect(t.text).toMatch(/can't recommend doses/);
  });
});

describe("small talk and venting", () => {
  it.each([["how are you", /how are (you|things)/i], ["are you a doctor", /not a doctor/], ["are you real", /not a person/], ["who are you", /I'm Muse/],
    ["what can you do", /what I can help with/i], ["bye", /take care|bye for now/i], ["something's wrong", /emergency/]])("%s", async (text, re) => {
    const [t] = await talk([text]);
    expect(t.text).toMatch(re);
  });
  it.each(["my day was awful", "I had a hard week", "I'm grumpy", "I've been cranky and snappy with everyone", "nobody understands me"])("%s is heard", async (text) => {
    const [t] = await talk([text]);
    expect(t.intent).toBe("emotional-support");
  });
  it("irritable before a period is still PMS", async () => {
    const [t] = await talk(["I get really irritable before my period"]);
    expect(t.topic).toBe("pms");
  });
});

describe("follow-ups and specific topics", () => {
  it("tell me more stays on the topic", async () => {
    const [, t] = await talk(["what is perimenopause", "tell me more"]);
    expect(t.topic).toBe("perimenopause");
    expect(t.type).not.toBe("clarify");
  });
  it("HRT risks are answered", async () => {
    const [, t] = await talk(["is HRT safe", "what are the risks"]);
    expect(t.text).toMatch(/outweigh|breast cancer|blood clots/);
    expect(t.text).not.toMatch(/can't tell the cause/);
  });
  it("osteoporosis treatment is answered", async () => {
    const [, t] = await talk(["what is osteoporosis", "how is it treated"]);
    expect(t.text).toMatch(/bisphosphonates/);
  });
  it("should I worry stays on the general topic", async () => {
    const [a, b] = await talk(["my joints ache", "should I worry"]);
    expect(b.sources[0]).toBe(a.sources[0]);
    expect(b.text).toMatch(/clinician/);
  });
  it.each([["exercise and menopause", "exercise"], ["how do I lose weight in menopause", "nutrition"], ["checklist for my doctor visit", "appointment-prep"]])("%s -> %s", async (text, topic) => {
    const [t] = await talk([text]);
    expect(t.topic).toBe(topic);
  });
  it("menopause and heart disease is about the heart", async () => {
    const [t] = await talk(["menopause and heart disease"]);
    expect(t.text).toMatch(/heart disease/i);
    expect(t.text).toMatch(/after menopause/i);
  });
});
