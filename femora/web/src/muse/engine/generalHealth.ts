// Answers for messages the reviewed women's-health library doesn't cover:
//  - "I just need to talk": a listening reply, never a dead end.
//  - Anything health-related: the closest of 1,000+ MedlinePlus topics (public-domain summaries), found by the
//    trained classifier in library/healthLibrary.ts and presented as general information, never a diagnosis.
//  - Otherwise: a helpful clarification that offers the nearest topics.
import type { ConversationState, Fact, SlotKey } from "./types";
import { hash, norm } from "./text";
import { detectSymptoms } from "../menopause/detect";
import { SYMPTOM_LEXICON } from "../library/symptomLexicon";
import { symptomById } from "../menopause/ontology";
import { ALTERNATIVES } from "../menopause/alternatives";
import { loadHealthLibrary, MEDLINEPLUS_PREFIX, type HealthTopic, type TopicMatch } from "../library/healthLibrary";

export const LISTEN = /\b((just )?(need|want|would like) (to|someone to) (talk|vent|chat|offload|let it out)|need (a|someone to) (chat|talk|listen)|can (i|we) (just )?(talk|vent|chat)|(just )?listen to me|someone to talk to|need to get (this|something|it) off my chest|need a friend)\b/;
export const MORE = /^(tell me more|more|go on|more please|and\??|what else|explain more|more detail|keep going|what (helps|can i do|causes (it|that|this))|how is (it|that|this) (treated|diagnosed)|is (it|that|this) (serious|normal|bad|common|dangerous)|what should i do|should i (be )?worr(y|ied)|what are the (risks|treatments|options)|(is|does) (it|that|this) go away)\b/;

const LISTENING = [
  "I'm here, and I'm listening. There's no right or wrong way to start, so share as much or as little as you like. I won't jump in with advice unless you ask for it.\nWhat's been on your mind?",
  "Of course. This is your space, and I'm not going anywhere. You can tell me what's happening in your own words, at your own pace.\nWhere would you like to start?",
  "I'm glad you reached out. Sometimes it helps just to say things out loud. I'm listening, without judgement.\nWhat's weighing on you today?",
];
const FEELINGS = [
  "That sounds really hard, and I'm glad you told me. You don't have to have it all worked out to talk about it.\nWould you like to tell me a bit more about what's been happening?",
  "Thank you for sharing that with me. What you're feeling matters, and you don't have to carry it on your own.\nWhat's been the hardest part lately?",
  "I'm sorry you're going through this. I'm here to listen for as long as you need.\nWhat would help most right now: talking it through, or a few small ideas for today?",
];

// Midlife context, from the NHS list of menopause symptoms (source "nhs-menopause"). Said only when she has
// told Muse she's 40 or over, or when menopause is already part of the conversation.
const MIDLIFE: Record<string, string> = {
  "Memory": "problems with memory or concentration (often called brain fog)", "Joint Disorders": "joint aches and muscle pains", "Muscle Disorders": "muscle aches",
  "Sweat": "night sweats", "Insomnia": "difficulty sleeping", "Hair Loss": "thinning hair", "Weight Control": "changes in body shape and weight gain",
  "Sexual Problems in Women": "a lower sex drive", "Vaginal Diseases": "vaginal dryness", "Arrhythmia": "heart palpitations", "Anxiety": "anxiety",
  "Depression": "low mood", "Headache": "headaches", "Migraine": "worse migraines", "Urinary Tract Infections": "repeated urinary tract infections",
  "Skin Aging": "dry or itchy skin", "Itching": "dry or itchy skin", "Fatigue": "tiredness",
};

export interface GeneralReply { kind: "listen" | "feelings" | "topic" | "more" | "clarify"; text: string; sources: string[]; suggestions: string[]; topic?: HealthTopic; confidence: "high" | "medium" | "low" }

export const listenReply = (text: string, s: ConversationState, feelings = false): GeneralReply => {
  const pool = feelings ? FEELINGS : LISTENING;
  return { kind: feelings ? "feelings" : "listen", text: pool[(hash(text) + s.turn) % pool.length], sources: [], confidence: "high",
    suggestions: feelings ? ["I just need to talk", "Give me a few small ideas", "Help me feel calmer"] : ["I've had a hard week", "I'm worried about my health", "I feel overwhelmed"] };
};

// "I saw blood stains" doesn't say where the blood was, and the right advice depends entirely on that. Ask, with
// the emergency signs up front, instead of guessing from a single word (it once matched "port-wine stains").
const BLOOD_SEEN = /\b(blood|bleeding|bled|bloodstains?|bloody)\b/;
const BLOOD_WHERE = /\b(periods?|menstrua\w*|vagina\w*|underwear|pants|knickers|panties|pads?|tampons?|liners?|sheets|sex|menopaus\w*|spotting|urine|pee\w*|wee|urinat\w*|stools?|poo\w*|bowel\w*|toilet|wip(e|ing)|bottom|rect\w*|cough\w*|sputum|phlegm|nose\w*|gums?|teeth|tooth|brush\w*|vomit\w*|throw\w*|sick|cuts?|wound|pressure|sugar|glucose|tests?|type|donat\w*|clots?|heavy|heavily|eyes?|nipples?|breasts?|bruis\w*|count|cells?|transfusion|thinners?|vessels?|circulation|lose|losing|loss)\b/;
export const bloodUnclear = (raw: string) => { const t = norm(raw); return BLOOD_SEEN.test(t) && !BLOOD_WHERE.test(t) && t.split(/\s+/).length <= 14; };
export const bloodClarify = (): GeneralReply => ({ kind: "clarify", confidence: "high", sources: [],
  text: "Thank you for telling me. Noticing blood can be worrying, and what it means depends on where it came from.\n\nIf you're bleeding heavily, feel faint or dizzy, or are coughing or vomiting up blood, please call your local emergency number now.\n\nSo I can give you the right information, where did you notice it?",
  suggestions: ["On my underwear, between periods", "I saw blood in my pee", "In my poo or on toilet paper", "I coughed up blood", "I've had bleeding after menopause"] });

const FIRST_PERSON_SYMPTOM = /\b(i|i'm|i've|my|me)\b/;
const SUFFERING = /\b(i have|i've (got|had|been)|i get|i keep|i'?m (getting|having|suffering|struggling)|i can'?t|hurts?|hurting|aches?|aching|pain(ful)?|sore|itch\w*|swollen|swelling|rash|bleed\w*|dizzy|tired|exhausted|cough\w*|sick|nause\w*|throbbing|burning|lump|numb|tingl\w*|worse|keeps?)\b/;
const relatedTitles = (t: HealthTopic, byId: Map<string, HealthTopic>) => t.r.map((id) => byId.get(id)?.t).filter(Boolean) as string[];

// Longer-term risks that rise after menopause (NHS menopause overview, source "nhs-menopause").
const MIDLIFE_RISK: Record<string, string> = {
  "Heart Diseases": "After menopause, the risk of heart disease rises, so blood pressure, cholesterol, staying active and not smoking matter even more.",
  "How to Prevent Heart Disease": "After menopause, the risk of heart disease rises, so blood pressure, cholesterol, staying active and not smoking matter even more.",
  "Coronary Artery Disease": "After menopause, the risk of heart disease rises, so blood pressure, cholesterol, staying active and not smoking matter even more.",
  "Osteoporosis": "Bone loss speeds up around menopause, which raises the risk of osteoporosis. Strength exercise, calcium and vitamin D help.",
  "Weight Control": "Many people find their body shape and weight change around menopause. Strength exercise and protein help protect muscle.",
};
function midlifeLine(t: HealthTopic, facts: Partial<Record<SlotKey, Fact>>, s: ConversationState, text: string) {
  const symptom = MIDLIFE[t.t];
  const risk = MIDLIFE_RISK[t.t];
  if (risk) return /\b(menopaus\w*|perimenopaus\w*|the change|midlife)\b/.test(text) || Number(facts.age?.value ?? 0) >= 45 ? risk : "";
  if (!symptom) return "";
  const age = Number(facts.age?.value ?? 0);
  const menoContext = age >= 40 || s.topicsDiscussed.some((x) => /menopause|hot-flushes/.test(x)) || /\b(menopaus\w*|perimenopaus\w*|the change)\b/.test(text);
  return menoContext ? `In midlife, ${symptom} can also be one of the symptoms of perimenopause and menopause, so it's worth mentioning any changes to your periods when you talk to a clinician.` : "";
}

const MENO_WORDS = /\b(the )?(menopaus\w*|perimenopaus\w*|post-?menopaus\w*|peri|the change|midlife|mid-life)\b/g;
const MENO_TOPICS = new Set(["Menopause", "Hormone Therapy for Menopause", "Primary Ovarian Insufficiency"]);
/** "Does menopause cause joint pain?", "menopause and heart disease": answer about the specific topic, with the
 *  menopause context, instead of a definition of menopause. Null unless the rest of the message names a topic clearly. */
export async function specificWithMenopause(text: string, s: ConversationState, facts: Partial<Record<SlotKey, Fact>>, detailed: boolean, brief: boolean, reviewedText = "", inMenopauseTalk = false): Promise<GeneralReply | null> {
  const t = norm(text);
  if (!inMenopauseTalk && !new RegExp(MENO_WORDS.source).test(t)) return null;
  const rest = t.replace(MENO_WORDS, " ").replace(/\s+/g, " ").trim();
  // Only when something specific is left ("what is perimenopause" has nothing), and the reviewed answer doesn't
  // already cover it ("contraception in perimenopause"). Checked before loading the library, which is large.
  const content = rest.split(" ").filter((w) => w.length >= 4 && !/^(what|does|tell|about|with|during|more|some|from|into|been|they|them|their|there|then|than|also|just|really|very|mine|yours|over|under|after|before|again|anything|something|explain|simply|please|could|would|should|might|maybe|okay|thanks|cause[sd]?|causing|have|having|start|starting|still|need|when|will|much|many|signs?|symptoms?|normal|this|that|your|mean|means|going|through|related|link(ed)?|affect(s|ed)?|happen\w*)$/.test(w));
  if (!content.length) return null;
  const known = norm(reviewedText);
  if (content.some((w) => known.includes(w.slice(0, 6)))) return null;
  const lib = await loadHealthLibrary();
  const [best] = lib.classify(rest, 3).filter((x) => x.strong);
  if (!best || best.p < 0.6 || best.coverage < 0.5 || best.score < 4 || MENO_TOPICS.has(best.topic.t)) return null;
  const g = await generalHealthReply(inMenopauseTalk ? `${text} (menopause)` : text, s, facts, detailed, brief, rest);
  return g?.kind === "topic" ? g : null;
}

/** Answer from the general health library. Returns null if nothing health-related matched. */
export async function generalHealthReply(text: string, s: ConversationState, facts: Partial<Record<SlotKey, Fact>>, detailed: boolean, brief: boolean, classifyText = text): Promise<GeneralReply | null> {
  const lib = await loadHealthLibrary();
  const t = norm(text);

  // "Tell me more" about the general topic we just discussed.
  const prev = s.libTopic ? lib.byId.get(s.libTopic) : undefined;
  if (prev && MORE.test(t)) {
    const worry = /\b(worr(y|ied)|serious|dangerous|bad)\b/.test(t);
    const body = (worry ? "I can't tell from here whether it's serious. It's worth seeing a clinician soon if it's new, severe, getting worse, not settling after a couple of weeks, or stopping you from doing everyday things. If you suddenly feel very unwell, call your local emergency number.\n\n" : "") + (prev.m || prev.s);
    return { kind: "more", topic: prev, confidence: "high", sources: [MEDLINEPLUS_PREFIX + prev.id],
      text: `${body}\n\nYou can read the full page on MedlinePlus for treatment options and questions to ask. If this is affecting you, a clinician can look at your situation properly.`,
      suggestions: relatedTitles(prev, lib.byId).slice(0, 3).map((r) => `Tell me about ${r.toLowerCase()}`) };
  }

  // A short question about "it" or "that" with nothing to refer to needs clarifying, not a guess.
  if (t.split(" ").length <= 6 && /\b(it|that|this|those|them)\b/.test(t) && !/\b(it|that|this) (is|was) (a|an|my)\b/.test(t)) return null;
  // A topic needs a real match: its title, a synonym or a symptom phrase, not only a word from its summary.
  const m: TopicMatch[] = lib.classify(classifyText, 3).filter((x) => x.strong);
  if (!m.length || m[0].score < 4) return null;
  const [best] = m;
  // Mostly words no health topic uses ("blue elephant mountain"): offer the nearest topics, don't assert one.
  // Or matched only through a MedlinePlus synonym on a thin message ("car" -> "Car safety", "blue" -> "Baby Blues").
  const thin = !best.titleLex && (best.coverage < 0.5 || t.split(" ").filter((w) => w.length > 2).length <= 1);
  if (best.p < 0.45 || (best.coverage < 0.5 && best.unknown > 0.3) || thin) {
    return { kind: "clarify", confidence: "low", sources: [], suggestions: m.map((x) => `Tell me about ${x.topic.t.toLowerCase()}`),
      text: `I want to be sure I give you the right information. It might be about ${m.map((x) => x.topic.t.toLowerCase()).join(", or ")}.\nWhich of these is closest, or can you tell me a little more?` };
  }
  const topic = best.topic;
  // A midlife symptom from Muse's reviewed menopause ontology ("I have dry skin") beats a loosely related MedlinePlus
  // page ("Skin aging"), unless that page is about the same thing ("Hair loss" for thinning hair).
  const sym = reviewedSymptom(text, topic);
  if (sym) return sym;
  // Sympathy only when she describes something she's going through, not for requests ("a schedule for my vitamins").
  const personal = FIRST_PERSON_SYMPTOM.test(t) && SUFFERING.test(t) && !/\b(not|don'?t|no longer|never)\b/.test(t) && !/^(what|how|why|when|where|which|can|could|is|are|do|does|should|will|would|tell me|explain|define|make|create|write|give|plan|help me)\b/.test(t) && !t.endsWith("?");
  const opener = personal ? ["I'm sorry you're dealing with that.", "Thanks for telling me. That sounds uncomfortable.", "That sounds difficult to live with."][(hash(text) + s.turn) % 3] + " " : "";
  const body = detailed && topic.m ? `${topic.s}\n\n${topic.m}` : topic.s;
  const mid = midlifeLine(topic, facts, s, t);
  // Suicide and self-harm information always comes with a way to reach a person.
  const crisisLine = /suicide|self-harm|self harm/i.test(topic.t) ? "If you're thinking about suicide or harming yourself, please reach out now: findahelpline.com lists free, confidential crisis lines in your country, or call your local emergency number if you're in immediate danger." : "";
  const unsure = best.p < 0.75 ? " If you meant something else, tell me a little more and I'll look again." : "";
  const parts = [`${opener}Here's general information about **${topic.t.toLowerCase()}** from MedlinePlus, the U.S. National Library of Medicine's health site:`, body, mid, crisisLine,
    brief ? "" : `This is general information, not a diagnosis. If it's new, severe, getting worse or worrying you, please talk to a clinician.${unsure}`].filter(Boolean);
  return { kind: "topic", topic, confidence: best.p >= 0.75 ? "high" : "medium", sources: [MEDLINEPLUS_PREFIX + topic.id, ...(mid ? ["nhs-menopause"] : []), ...(crisisLine ? ["findahelpline"] : [])], text: parts.join("\n\n"),
    suggestions: [`Tell me more about ${topic.t.toLowerCase()}`, ...relatedTitles(topic, lib.byId).slice(0, 2).map((r) => `Tell me about ${r.toLowerCase()}`)] };
}

export const CLARIFY_FALLBACK: GeneralReply = {
  kind: "clarify", confidence: "low", sources: [],
  text: "I'm not sure I've understood yet, and I'd like to get it right. I can talk about periods, menopause, sleep, mood, food and more than 1,000 general health topics, or simply listen.\nCould you tell me a little more, in a few words, about what's going on?",
  suggestions: ["My periods have changed", "I'm not sleeping well", "I just need to talk", "What is perimenopause?"],
};

/** The reviewed ontology's own words for a symptom she describes, when the MedlinePlus match is about something else. */
export function reviewedSymptom(text: string, topic?: HealthTopic): GeneralReply | null {
  // Only when she describes her own symptom ("I have dry skin"), not a question that happens to use a word ("why is the sky blue?").
  const n = norm(text);
  if (!/\b(i|i'm|im|i've|my|me)\b/.test(n) || /^(why|what|how|who|when|where|which|is|are|does|do|can)\b/.test(n) && !/\b(my|i|me)\b/.test(n)) return null;
  const found = detectSymptoms(text).present.map(symptomById).filter(Boolean);
  if (found.length !== 1) return null;
  const sy = found[0]!;
  const title = (topic?.t ?? "").toLowerCase();
  const t = n;
  // The same thing: the page's title names the symptom, or she used a phrase curated for that page ("low libido").
  const curated = !!topic && [...(SYMPTOM_LEXICON.find(([ti]) => ti === topic.t)?.[1] ?? []), ...topic.a.map((a) => a.toLowerCase()), title].some((p) => p.length > 3 && t.includes(p));
  const same = curated || (!!topic && [sy.name, sy.id.replace(/-/g, " "), ...sy.synonyms].some((w) => w.length > 3 && (title.includes(w.toLowerCase()) || w.toLowerCase().includes(title))));
  if (same) return null;
  const alts = sy.alternatives.map((id) => ALTERNATIVES.find((a) => a.id === id)?.name).filter(Boolean).slice(0, 3) as string[];
  const parts = [`Here's what Muse's reviewed menopause guide says about **${sy.name.toLowerCase()}**:`, `${sy.explanation} ${sy.stageContext}`, sy.evidenceNote,
    alts.length ? `Other things that can cause it include: ${alts.map((a) => a.toLowerCase()).join(", ")}.` : "",
    "This is general information, not a diagnosis. If it's new, severe, getting worse or worrying you, please talk to a clinician."].filter(Boolean);
  const altSources = sy.alternatives.flatMap((id) => ALTERNATIVES.find((a) => a.id === id)?.sources ?? []);
  return { kind: "topic", confidence: "high", text: parts.join("\n\n"), sources: [...new Set([...sy.sources, ...altSources])],
    suggestions: ["Help me understand my symptoms", "What else could explain this?", "Prepare a summary for my doctor"] };
}
