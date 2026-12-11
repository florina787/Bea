// The Muse conversation engine. One turn:
//   safety → extraction → retrieval → intent → topic/context → follow-up decision → plan → provider → quality → metadata.
// Safety runs first and overrides everything. Health numbers come from deterministic modules, never from a model.
import type { ConversationState, EngineMessage, Intent, Turn } from "./types";
import { assessSafety } from "./safetyEngine";
import { correctTypos } from "./spelling";
import { navReply, smallTalk } from "./smallTalk";
import { extract } from "./entities";
import { retrieve, findTerm, GENERIC } from "./retrieval";
import { classify } from "./intentClassifier";
import { applyUserTurn, contextWindow, resolveTopic } from "./contextManager";
import { chooseFollowUp } from "./followUpEngine";
import { plan } from "./responsePlanner";
import { checkQuality } from "./responseQuality";
import { stopwatch } from "./latencyManager";
import { entry, type KnowledgeEntry } from "../knowledge";
import { localProvider } from "../providers/localProvider";
import type { MuseProvider } from "../providers/types";
import { MUSE_SYSTEM_PROMPT } from "../prompts/museSystemPrompt";
import { libraryReply } from "../../modules/conversation/scriptedProvider";
import type { ReplyContext } from "../../modules/conversation/types";
import { bloodClarify, bloodUnclear, CLARIFY_FALLBACK, generalHealthReply, LISTEN, listenReply, MORE, specificWithMenopause, type GeneralReply } from "./generalHealth";
import { norm } from "./text";
import { interviewStep, appendInterviewQuestion } from "../menopause/interviewTurn";
import { trackSymptoms } from "../menopause/interview";
import { describeFact } from "./contextManager";
import type { Fact } from "./types";

export interface EngineInput {
  text: string;
  messageId: string;
  history: EngineMessage[];               // prior messages, oldest first (not including this one)
  state: ConversationState;
  name: string;
  place?: string;                         // app region, e.g. "North America"; refines crisis resources
  /** Her own logged data, for questions like "how much protein did I eat?". Optional. */
  appData?: Omit<ReplyContext, "text" | "history" | "mode">;
  provider?: MuseProvider;
  signal?: AbortSignal;
  /** The UI's "Brief answers" toggle. */
  brief?: boolean;
  /** Called with the checked local answer just before a hosted model is asked to improve it, so the UI can show
   * it at once instead of waiting for the model. Not called when no hosted model is used. */
  onDraft?: (text: string) => void;
}
export interface EngineOutput { turn: Turn; state: ConversationState }

const groundingText = (es: (KnowledgeEntry | undefined)[]) => es.filter(Boolean).map((e) => [e!.short, ...e!.detail, ...(e!.caveats ?? []), ...(e!.seeCare ?? [])].join(" ")).join(" ");

export async function respond(input: EngineInput): Promise<EngineOutput> {
  const sw = stopwatch();
  // Her words are kept exactly as typed; the engine reads a copy with obvious typos fixed ("adn" -> "and").
  const userMsg: EngineMessage = { id: input.messageId, role: "user", text: input.text, at: Date.now() };
  const typed = input.text;
  input = { ...input, text: correctTypos(typed) };
  const x = extract(input.text);
  const place = input.state.facts.country?.value ?? x.facts.country?.value ?? input.place;

  // 1. Safety first: deterministic, independent of any model.
  // Both the typed and the corrected text are checked, so a typo can never hide an emergency.
  const s1 = assessSafety(typed, input.state, place);
  const s2 = input.text === typed ? s1 : assessSafety(input.text, input.state, place);
  const safety = s1.override ? s1 : s2.override ? s2 : s1.level !== "none" ? s1 : s2;
  sw.lap("safetyMs");

  // 2. Retrieval and intent.
  const hits = retrieve(input.text, input.state.topic);
  sw.lap("retrievalMs");
  const term = findTerm(input.text);
  const ic = classify(input.text, x, hits, input.state, !!term);
  // Crisis-type overrides are labelled "crisis"; medication and urgent-symptom overrides keep the user's intent.
  const intent: Intent = safety.override && ["crisis", "distress", "emergency", "abuse", "eating"].includes(safety.level) ? "crisis" : ic.intent;
  sw.lap("intentMs");

  // 3. Context: topic resolution and fact updates.
  const topicRes = safety.override ? { topic: input.state.topic, changed: false, inherited: true } : resolveTopic(intent, hits, input.state, ic.elliptical);
  const { state, corrected, learned } = applyUserTurn(input.state, userMsg, x, intent, topicRes);
  if (safety.level !== "none") state.safety = { level: safety.level, turn: state.turn };
  const e = entry(state.topic && topicRes.topic ? state.topic : undefined);
  const firstTurnOnTopic = !!e && !input.state.topicsDiscussed.includes(e.id);
  sw.lap("contextMs");

  const base = { intent, topic: e?.id, safety, timings: sw.done(), quality: [] as string[] };

  if (safety.override) {
    const t = sw.done();
    state.pending = undefined;
    return { state, turn: { ...base, text: safety.text!, type: "safety", sources: safety.sources ?? [], suggestions: [], confidence: "high", timings: t, provider: "safety-rules",
      actions: safety.level === "crisis" || safety.level === "abuse" ? [{ kind: "open", label: "Open Guardian", payload: "/app/guardian" }] : undefined } };
  }

  // A button or chip that names an app action ("Log a meal") opens that page.
  const nav = navReply(input.text);
  if (nav) { state.pending = undefined; return { state, turn: { ...base, text: nav.text, type: "companion", sources: [], suggestions: [], confidence: "high", timings: sw.done(), provider: "muse-local", actions: nav.actions } }; }

  const brief0 = !!input.brief || !!state.preferences.brief || x.brief;
  const firstPerson = /\b(i|i'm|i've|my|me)\b/.test(norm(input.text));
  const general = (g: GeneralReply): EngineOutput => {
    let ivq: ReturnType<typeof appendInterviewQuestion> = null;
    if (g.kind === "topic" && firstPerson) {
      ivq = appendInterviewQuestion(state, input.text, brief0);
      if (ivq) { g = { ...g, text: g.text + "\n\n" + ivq.add, suggestions: ivq.suggestions, sources: [...g.sources, ...ivq.sources] }; }
    }
    const q = checkQuality(g.text, { brief: brief0, detailed: x.detailed, grounding: g.text + " " + input.text, allowQuestion: true, userText: input.text,
      recentAssistant: input.history.filter((m) => m.role === "assistant").slice(-3).map((m) => m.text) });
    state.libTopic = g.kind === "topic" || g.kind === "more" ? g.topic?.id : g.kind === "clarify" ? state.libTopic : undefined;
    state.pending = undefined;
    return { state, turn: { ...base, text: q.text, type: g.kind === "topic" ? "factual" : g.kind === "more" ? "detailed" : g.kind === "clarify" ? "clarify" : "emotional",
      sources: g.sources, suggestions: g.suggestions, confidence: g.confidence, timings: sw.done(), provider: g.kind === "topic" || g.kind === "more" ? "muse-health-library" : "muse-local", quality: q.notes,
      interview: state.interview ? { stage: state.interview.stage, question: ivq?.question?.id } : undefined } };
  };

  // 3a. The symptom interview: starting it, answering or skipping its question, or asking for a summary,
  // other explanations, the evidence, or whether it could be a deficiency.
  const facts = (Object.values(state.facts) as Fact[]).filter((f) => f.key !== "country").map(describeFact);
  const iv = interviewStep({ text: input.text, state, intent, firstPerson, brief: brief0, hasReviewedTopic: !!e, facts });
  if (!iv) trackSymptoms(state, input.text);
  if (iv) {
    state.pending = undefined;
    const q = checkQuality(iv.text, { brief: false, detailed: true, grounding: iv.text + " " + input.text, allowQuestion: true, userText: input.text });
    return { state, turn: { ...base, text: q.text, type: iv.type, sources: [...new Set(iv.sources)], suggestions: iv.suggestions, confidence: "high", timings: sw.done(), provider: "muse-interview", quality: q.notes,
      interview: { stage: state.interview!.stage, question: iv.question?.id } } };
  }

  // 3b. "I just need to talk": listen first, whatever else is on the page.
  if (!e && LISTEN.test(norm(input.text))) return general(listenReply(input.text, state));
  // 3c. Blood without a location: ask where before answering.
  if (!e && bloodUnclear(input.text)) return general(bloodClarify());
  // 3c2. A follow-up ("should I worry?", "tell me more") about the general topic we just discussed stays on it,
  // even if a word in it ("worry") would otherwise match another topic.
  if (input.state.libTopic && MORE.test(norm(input.text)) && !(hits[0]?.score >= 3)) {
    const g = await generalHealthReply(input.text, input.state, state.facts, x.detailed, brief0);
    if (g) { state.libTopic = input.state.libTopic; return general(g); }
  }
  // 3d. Small talk: "how are you", "are you a doctor", "what can you do", goodbyes, "ok", "lol".
  const chat = !e ? smallTalk(input.text, input.state, input.name) : null;
  if (chat) {
    const q = checkQuality(chat.text, { brief: false, detailed: false, grounding: chat.text, allowQuestion: true, userText: input.text });
    state.pending = undefined;
    return { state, turn: { ...base, text: q.text, type: chat.kind, sources: [], suggestions: chat.suggestions, confidence: "high", timings: sw.done(), provider: "muse-local", quality: q.notes, actions: chat.actions } };
  }

  // 4. Everyday conversation and her own records come from the reviewed companion library.
  if ((intent === "personal-data" || intent === "companion" || (intent === "emotional-support" && !e)) && input.appData) {
    const lib = libraryReply({ ...input.appData, text: input.text, mode: intent === "emotional-support" ? "emotional" : "talk", history: [] });
    if (lib) {
      const q = checkQuality(lib.text, { brief: !!input.brief || !!state.preferences.brief, detailed: false, grounding: lib.text + input.text, allowQuestion: true, userText: input.text });
      return { state, turn: { ...base, text: q.text, type: intent === "personal-data" ? "personal-data" : intent === "emotional-support" ? "emotional" : "companion",
        sources: lib.sources ?? [], suggestions: lib.followUps ?? [], confidence: "high", timings: sw.done(), provider: "muse-library", quality: q.notes,
        actions: lib.actions?.filter((a) => a.kind !== "joy") as Turn["actions"] } };
    }
  }

  // 4b. Not in the reviewed women's-health library: feelings get a listening reply; health questions get the
  // closest of 1,000+ general health topics; anything else gets a helpful clarification, never a dead end.
  if (!e && !["greeting", "thanks", "summary", "personal-data"].includes(intent) && !(intent === "terminology" && term)) {
    if (intent === "emotional-support") return general(listenReply(input.text, state, true));
    const g = await generalHealthReply(input.text, state, state.facts, x.detailed, brief0);
    sw.lap("retrievalMs");
    // Nothing reviewed fits: with the private cloud model switched on, let it answer in its own words (labelled).
    if (!g || g.kind === "clarify") {
      const open = await openAnswer(input, userMsg, state);
      if (open) {
        state.pending = undefined; state.libTopic = undefined;
        return { state, turn: { ...base, text: open, type: "factual", sources: [], suggestions: g?.suggestions ?? [], confidence: "medium", timings: sw.done(), provider: OPEN_PROVIDER, quality: ["open-answer"] } };
      }
    }
    return general(g ?? CLARIFY_FALLBACK);
  }
  // 4c. "Menopause and heart disease": the specific topic, with the menopause context, beats a definition.
  if (e && GENERIC.has(e.id) && !hits.some((h) => !GENERIC.has(h.entry.id)) && ["education", "general-question", "menopause", "personal-health", "symptom-explanation", "follow-up"].includes(intent)) {
    const aboutWhat = intent === "follow-up" && /^(what|how) about\b/.test(norm(input.text));   // "what about my heart?"
    const g = intent === "follow-up" && !aboutWhat ? null : await specificWithMenopause(input.text, state, state.facts, x.detailed, brief0, groundingText([e]), aboutWhat);
    if (g) return general(g);
  }
  state.libTopic = undefined;

  // 5. Follow-up decision and response plan.
  const brief = !!input.brief || !!state.preferences.brief || x.brief;
  const followUp = chooseFollowUp(e, intent, state, { hypothetical: x.hypotheticalAge !== undefined, brief });
  const second = intent === "comparison" ? hits.find((h) => h.entry.id !== e?.id)?.entry : undefined;
  const p = plan({ intent, focus: ic.focus ?? "general", e, second, term, s: state, facts: state.facts, followUp, brief, detailed: x.detailed, hypotheticalAge: x.hypotheticalAge,
    corrected, firstTurnOnTopic, name: input.name, userText: input.text, newFrequency: x.facts.frequency?.value });
  // Acknowledge a newly shared age if the answer doesn't already use it.
  const newAge = learned.find((f) => f.key === "age");
  if (newAge && !corrected.length && !p.text.includes(newAge.value) && p.type !== "safety") p.text = `Thanks, I've noted that you're ${newAge.value}. ${p.text}`;
  // She mentioned a wearable: be clear that Muse can't see it, and how to use what it shows.
  if (/\b(wearable|smart ?watch|apple watch|oura|fitbit|garmin|whoop|fitness tracker|sleep tracker|my (watch|ring|tracker))\b/i.test(input.text) && !state.wearableNoted) {
    p.text += "\n\nI can't see your wearable's data. If you tell me what it shows, such as your average sleep over the last few weeks, I'll take it into account. Wearable sleep figures are estimates, so trends over weeks are more useful than single nights.";
    state.wearableNoted = true;
  }
  if (followUp) { const a = { slot: followUp.slot, topic: e!.id, turn: state.turn, answered: false }; state.asked.push(a); state.pending = a; }
  // No question of its own: let the symptom interview ask the most useful one.
  let ivq: ReturnType<typeof appendInterviewQuestion> = null;
  if (!followUp && firstPerson && x.hypotheticalAge === undefined && ["personal-health", "symptom-explanation", "cycle", "menopause", "follow-up"].includes(intent) && ["factual", "personal-concern", "detailed"].includes(p.type)) {
    ivq = appendInterviewQuestion(state, input.text, brief);
    if (ivq) { p.text += "\n\n" + ivq.add; p.suggestions = ivq.suggestions; p.sources = [...p.sources, ...ivq.sources]; }
  }
  if (p.usedOpener) state.openerTurns[p.usedOpener] = state.turn;
  if (p.disclaimer) state.disclaimerTurn = state.turn;
  sw.lap("planMs");

  // 6. Provider: local by default; a hosted or user-run model may rephrase within the grounding.
  const provider = input.provider && input.provider.available() ? input.provider : localProvider;
  let text = p.text; let providerId = provider.meta.id; let error: string | undefined;
  const grounding = groundingText([e, second]) + " " + (term?.meaning ?? "") + " " + Object.values(state.facts).map((f) => f!.value + " " + f!.raw).join(" ") + " " + input.text + " " + p.text;
  const recentAssistant = input.history.filter((m) => m.role === "assistant").slice(-3).map((m) => m.text);
  const qopts = { brief, detailed: x.detailed, grounding, allowQuestion: !!followUp || !!ivq?.question || p.type === "clarify" || p.type === "summary" || p.type === "greeting", userText: input.text, recentAssistant };
  if (provider !== localProvider) {
    try { input.onDraft?.(checkQuality(p.text, qopts).text); } catch { /* the draft preview is optional */ }
    try {
      const { summary, recent } = contextWindow([...input.history, userMsg], state);
      text = await provider.generate({ system: MUSE_SYSTEM_PROMPT, summary, recent, draft: p.text, followUp: followUp?.question,
        grounding: [e, second].filter(Boolean).map((k) => ({ title: k!.title, text: [k!.short, ...k!.detail].join("\n"), sources: k!.sources })) }, input.signal);
    } catch (err) { text = p.text; providerId = `${localProvider.meta.id} (fallback)`; error = err instanceof Error ? err.message : "provider-error"; }
  }
  sw.lap("providerMs");

  // 7. Quality: one question at most, no echoes, within length budget, numbers grounded.
  let q = checkQuality(text, qopts);
  if (q.ungroundedNumbers.length && provider !== localProvider) { q = checkQuality(p.text, qopts); providerId = `${localProvider.meta.id} (grounding fallback)`; }
  sw.lap("qualityMs");

  return { state, turn: { ...base, text: q.text, type: p.type, sources: p.sources, suggestions: p.suggestions, followUp: followUp ? { slot: followUp.slot, question: followUp.question, why: followUp.why } : undefined,
    confidence: p.confidence, timings: sw.done(), provider: providerId, quality: error ? [...q.notes, `provider-error:${error}`] : q.notes,
    interview: state.interview ? { stage: state.interview.stage, question: ivq?.question?.id } : undefined } };
}

/** Label for answers the cloud model wrote itself, outside Muse's reviewed sources. The UI shows it on the answer. */
export const OPEN_PROVIDER = "femora-backend-open";
// Defence in depth: the server already refuses these; never show a dose or a link in an unreviewed answer.
const OPEN_DOSE = /\b(\d+(?:[.,]\d+)?|one|two|three|four|five|six|half an?)\s*(?:-|to)?\s*(?:\d+\s*)?(mg|mcg|µg|ug|milligrams?|micrograms?|grams?|g|ml|millilit(?:er|re)s?|iu|units?|tablets?|pills?|capsules?|puffs?|drops?|doses?)\b|\b(once|twice|\d+|one|two|three|four) (times )?(a|per|every) (day|daily|week|hour)|\bevery \d+ hours\b|https?:\/\/|www\./i;

async function openAnswer(input: EngineInput, userMsg: EngineMessage, state: ConversationState): Promise<string | null> {
  const provider = input.provider;
  if (!provider || provider.meta.kind !== "hosted" || !provider.available()) return null;
  try {
    const { summary, recent } = contextWindow([...input.history, userMsg], state);
    const text = (await provider.generate({ system: MUSE_SYSTEM_PROMPT, summary, recent, grounding: [], draft: "", mode: "open" }, input.signal)).trim();
    if (text.length < 20 || OPEN_DOSE.test(text)) return null;
    return text;
  } catch { return null; }
}
