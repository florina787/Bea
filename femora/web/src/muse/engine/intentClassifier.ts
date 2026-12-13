// Intent recognition from multiple signals: wording, first-person reference, topic hits, extracted entities and
// the conversation state. "Is that normal?" is a follow-up only because there is something for "that" to mean.
import type { ConversationState, Intent } from "./types";
import type { Extraction } from "./entities";
import type { Hit } from "./retrieval";
import { norm } from "./text";
import { entry } from "../knowledge";

export interface IntentResult { intent: Intent; confidence: number; signals: string[]; focus?: Focus; elliptical: boolean }
export type Focus = "normal" | "causes" | "helps" | "see-care" | "duration" | "risks" | "general";

const FIRST_PERSON = /\b(i|i'm|i'?ve|i'?d|me|my|mine|myself)\b/;
const ELLIPTICAL = /^(and|but|what about|how about|what if|so|ok so|then|also)\b|^(tell me more|more|go on|more please|explain more|more detail|what else|keep going)\b|^(what are the (risks|side effects|downsides|benefits|options|treatments)|is it safe|are there (any )?(risks|side effects)|how is it (treated|diagnosed|managed)|how do (you|they|i) (treat|test for|manage) it)\b|^(what helps|what can i do|what can help|what should i do|any tips|anything that helps)\b|\b(is (that|it|this) (normal|bad|serious|common|ok|okay)|should i (be )?worr(y|ied)|why (is|does) (that|it|this)|does (that|it|this) mean|how long (does|will) (that|it|this)|what (causes|helps with) (that|it|this)|(that|it|this) (normal|serious))\b/;
/** Words that name a feeling and nothing else (no "low", "down", "lost" or "empty": those have physical meanings too). */
const FEELING = String.raw`(angry|angrier|anger|mad|furious|livid|enraged|raging|irritated|annoyed|agitated|resentful|bitter|upset|frustrated|sad|unhappy|miserable|lonely|anxious|nervous|worried sick|panicky|overwhelmed|stressed( out)?|scared|frightened|terrified|afraid|guilty|ashamed|embarrassed|hopeless|helpless|worthless|heartbroken|devastated|depressed|fed up|at my wits'? end|on edge|jealous|envious|restless|bored|empty inside|numb|grumpy|cranky|snappy|snappish|short[- ]tempered|tetchy|moody|irritable|teary|tearful|weepy|fragile|drained|burnt out|burned out|out of sorts|not myself)`;
/** "Restless" and "numb" are feelings unless the body is mentioned (restless legs, a numb hand). */
const BODY = /\b(legs?|arms?|hands?|feet|foot|fingers?|toes?|face|lips?|skin|body|muscles?)\b/;
const PRONOUN_ONLY =/\b(that|it|this|those|them|these)\b/;

export function focusOf(t: string): Focus {
  if (/\b(risks?|side[- ]effects?|downsides?|dangers?|dangerous|is (it|hrt|that) safe|safety)\b/.test(t)) return "risks";
  if (/\b(normal|common|should i (be )?worr|is (that|it|this) bad|serious|concern(ed|ing)?|ok(ay)?\?)\b/.test(t)) return "normal";
  if (/\b(why|cause|causes|causing|reason)\b/.test(t)) return "causes";
  if (/\b(help|helps|what can i do|treat|treatment|manage|relief|fix|improve|tips|options)\b/.test(t)) return "helps";
  if (/\b(doctor|gp|clinician|see someone|get (it )?checked|when should i)\b/.test(t)) return "see-care";
  if (/\bhow long\b/.test(t)) return "duration";
  return "general";
}

export function classify(raw: string, x: Extraction, hits: Hit[], s: ConversationState, hasTerm: boolean): IntentResult {
  const t = norm(raw);
  const sig: string[] = [];
  const firstPerson = FIRST_PERSON.test(t);
  const topicHit = hits[0]?.score ?? 0;
  const words = t.split(" ").length;
  const newTopic = topicHit > 0 && hits[0].entry.id !== s.topic && !PRONOUN_ONLY.test(t);
  const elliptical = !!s.topic && ((ELLIPTICAL.test(t) && !newTopic) || (words <= 7 && PRONOUN_ONLY.test(t) && topicHit === 0) || (x.hypotheticalAge !== undefined && topicHit === 0));
  // A reply to Muse's question, or new information relevant to the current topic ("around 5 hours a night").
  const topicSlots = Object.keys(entry(s.topic)?.slots ?? {});
  const answersPending = !!s.pending && (x.yes || x.no || Object.keys(x.facts).some((k) => k === s.pending!.slot || (topicSlots.includes(k) && topicHit === 0)));
  const focus = focusOf(t);
  const r = (intent: Intent, confidence: number) => ({ intent, confidence, signals: sig, focus, elliptical });

  if (x.correction && (Object.keys(x.facts).length || s.topic)) { sig.push("correction-marker"); return r("correction", 0.9); }
  if (/\b(summari[sz]e|recap|sum (it )?up|what have i told you|what do you know about me|so far)\b/.test(t)) { sig.push("summary-verb"); return r("summary", 0.95); }
  if (words <= 4 && /^(hi|hello|hey|hiya|good (morning|afternoon|evening))\b/.test(t)) return r("greeting", 0.95);
  if (words <= 8 && /^(thanks|thank you|cheers|ty|that'?s (really )?helpful|that helps|great,? thanks)\b/.test(t)) return r("thanks", 0.95);
  if (s.topic && /^(what do you mean|i don'?t (understand|get it)|can you (explain|say) (that|it) (again|differently|more simply)|in (simpler|plain) (terms|words|english)|simpler|huh\??)/.test(t)) { sig.push("clarification-request"); return r("clarification", 0.9); }
  if (answersPending && !(topicHit >= 3 && hits[0].entry.id !== s.topic)) { sig.push("answers-pending-question"); return r("follow-up", 0.85); }
  if (/\b(difference between|differ(ent)? from|compare|comparison|vs\.?|versus)\b/.test(t) && hits.length >= 1) { sig.push("comparison-verb"); return r("comparison", hits.length >= 2 ? 0.9 : 0.6); }
  if (/\b((make|give|create|build|write) (me )?(a |an )?(simple |weekly |daily )?(plan|routine|schedule|checklist)|step[- ]by[- ]step|weekly plan|routine for)\b/.test(t)) { sig.push("plan-verb"); return r("plan", 0.9); }
  if (hasTerm && /\b(what (is|are|does)|what'?s|meaning of|define|definition|stand for|mean)\b/.test(t) && topicHit < 3) { sig.push("term-question"); return r("terminology", 0.85); }
  if (/\b(research|study|studies|evidence|data say|statistics|scientific|science say|trials?|proven|nhanes|swan)\b/.test(t)) { sig.push("research-word"); return r("research", 0.85); }
  if (/\b(my (protein|calcium|food log|steps|blood pressure|bp|weight|mood (this|lately))|how much .* did i (eat|have)|when is my (next )?period|my next period|my (last )?cycles?|my symptoms this)\b/.test(t)) { sig.push("own-data"); return r("personal-data", 0.9); }
  if (firstPerson && /\b(i feel|i'?m feeling|i'?ve been feeling|i'?m so|feel so)\b/.test(t) && /\b(sad|lonely|alone|anxious|overwhelmed|stressed|low|down|lost|scared|frustrated|angry|guilty|ashamed|invisible|empty|worthless|heartbroken|grief|griev)\w*/.test(t)) { sig.push("emotion-first-person"); return r("emotional-support", 0.85); }
  // "I am angry", "I'm really upset", "it makes me furious", or just "angry": a feeling, not a health topic. Only
  // unambiguous feeling words here; "I'm low on iron" or "I'm down to one period" must not become a feeling.
  // Venting about a day or week, or feeling unheard: listen, don't look for a health topic.
  if (/\b(my|the|this|today'?s?) (day|week|month|morning|evening|night|shift|weekend)( has been| was| is| has been so| was so| is so)? (awful|terrible|horrible|bad|rough|hard|long|exhausting|crap|rubbish|the worst|a nightmare|a disaster)\b|\b(had|having|have had) (a|such a|the|another) (really )?(hard|rough|bad|awful|terrible|horrible|long|tough|difficult|crap|rubbish|stressful) (day|week|month|time|night|year)\b|\b(nobody|no one|no-one) (understands|gets|listens to|cares about|notices) me\b|\bi feel (unheard|invisible|ignored|alone|like nobody cares)\b/.test(t)) { sig.push("venting"); return r("emotional-support", 0.85); }
  if ((new RegExp(String.raw`\b(i am|i'?m|im|i'?ve been|i get|i keep getting|makes me|making me)( (so|really|very|just|quite|pretty|getting|feeling|a bit|a little|super|absolutely))* ${FEELING}\b`).test(t))
    || (words <= 3 && new RegExp(String.raw`^((so|really|very|just|feeling|feel) )*${FEELING}[.!]*$`).test(t))
    // Short and in the first person, typos and all ("i aqm restless", "me so jealous").
    || (words <= 4 && /^(i|im|i'm|me|feeling|feel)\b/.test(t) && new RegExp(String.raw`\b${FEELING}[.!]*$`).test(t))) {
    // "Irritable before my period" is PMS, not only a feeling: let the topic rules answer it.
    if (!BODY.test(t) && !/\b(periods?|pms|pmdd|cycle|menopaus\w*|perimenopaus\w*|hot flush\w*|flushes|hormones?|hrt)\b/.test(t)) { sig.push("emotion-stated"); return r("emotional-support", 0.85); }
  }
  if (elliptical) { sig.push("elliptical-reference"); return r("follow-up", 0.8); }
  if (topicHit >= MIN) {
    const cat = hits[0].entry.category;
    if (firstPerson) {
      if (/\b(why (do|am|does|is) (i|my)|what('?s| is) causing|what causes my)\b/.test(t)) { sig.push("why-me"); return r("symptom-explanation", 0.85); }
      sig.push("first-person-topic");
      return r(cat === "menstrual" || cat === "cycle" || cat === "pms" ? "cycle" : cat === "perimenopause" || cat === "menopause" ? "menopause" : "personal-health", 0.8);
    }
    sig.push("topic-question");
    return r(/\?$|^(what|how|why|when|is|are|can|does|do|should)\b/.test(t) ? "education" : "general-question", 0.75);
  }
  if (hasTerm) return r("terminology", 0.7);
  if (/\b(joke|laugh|funny|story|stories|inspire|cheer me up|lonely|alone|husband|partner|wife|kids|children|daughter|son|work|job|boss|garden|friend|grief|mother|mom|mum|confiden|guilty|invisible|body image|hair)\w*/.test(t)) { sig.push("companion-topic"); return r("companion", 0.7); }
  if (firstPerson && /\b(feel|feeling|sad|anxious|overwhelmed|stressed|lonely)\b/.test(t) && !/\bfeel(ing|s)? (so |really |very )?(dizzy|faint|sick|nauseous|unwell|ill|hot|cold|weak|breathless|shaky|lightheaded|light-headed|tired|exhausted)\b/.test(t)) return r("emotional-support", 0.65);
  if (/^(how (do|can) i|where (do|can) i|show me how|help me (use|find|set))\b/.test(t)) { sig.push("app-help"); return r("companion", 0.6); }
  sig.push("no-topic");
  return r("ambiguous", 0.4);
}
const MIN = 1.5;
