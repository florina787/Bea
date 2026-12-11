// Conservative typo correction, so "bleeding heavily adn feel faint" or "what isp erimenopause" are understood.
//
// - Only words Muse already knows are targets: its reviewed topics, glossary and symptom phrases, plus the safety
//   and everyday words its rules look for. Nothing is guessed from outside that list.
// - A word is changed only if it is not itself known and exactly one known word is a single swap, missing or extra
//   letter away (and, for longer words, a single changed letter). Two candidates means no change.
// - Two words run together or split wrongly ("isp erimenopause", "adn") are repaired the same way.
// The user's own text is never altered on screen; this is only what the engine reads.
import { KNOWLEDGE, GLOSSARY } from "../knowledge";
import { SYMPTOM_LEXICON } from "../library/symptomLexicon";
import { COMMON_WORDS } from "./commonWords";

const EXTRA = (
  // safety and urgent symptoms
  "bleeding bleed blood faint fainted fainting dizzy breathe breathing breath chest pain arm jaw stroke drooping droop face slurred numb numbness " +
  "suicide suicidal kill myself die dying dead hurt hurting harm harming pills overdose tablets poison unconscious seizure fit collapse collapsed " +
  "severe sudden worst headache vomiting vomit pregnant miscarriage partner hits hitting abuse abused afraid scared followed threatened unsafe " +
  // everyday words the rules rely on
  "and the what with have just need talk worry worried should tips helps help causes cause treated treatment normal risks risk serious " +
  "about after before because cannot can't don't won't feel feeling really always never every night morning period periods cycle " +
  "perimenopause menopause menopausal postmenopausal hormone hormones hrt flushes flashes sweats sleep sleeping insomnia tired exhausted " +
  "anxious anxiety overwhelmed stressed depressed angry frustrated lonely jealous restless upset grumpy cranky irritable moody tearful " +
  "osteoporosis calcium vitamin protein iron anaemia anemia thyroid diabetes pressure weight joints joint muscles bones heart " +
  "vaginal dryness bladder urine infection discharge spotting heavy irregular missed late early pregnancy contraception " +
  "breakfast lunch dinner snack food foods eat eating drink drinking water alcohol coffee caffeine sugar exercise walking yoga " +
  "doctor appointment clinician nurse gp symptoms symptom thanks thank hello please tell more research evidence study studies"
).split(" ");

/** Short everyday words: corrected only from a swap ("adn" -> "and", "ot" -> "to"). */
const SHORT = "i a and had can the you for not day how why was has her but get got too to is it in on of my me do so no an at am as be by we or up us did now new one two out who all any are its may off own see she way yes".split(" ");
const words = (s: string) => s.toLowerCase().split(/[^a-z']+/).filter((w) => w.length >= 3);
const VOCAB = new Set<string>([
  ...EXTRA, ...SHORT,
  ...KNOWLEDGE.flatMap((k) => [k.title, ...k.patterns].flatMap(words)),
  ...GLOSSARY.flatMap((g) => [g.term, ...g.aliases].flatMap(words)),
  ...SYMPTOM_LEXICON.flatMap(([t, ps]) => [t, ...ps].flatMap(words)),
]);
// Real English words are never "corrected" ("form" stays "form", "sit" does not become "sti"), and they count as
// words when repairing a wrong split ("goodb reakfast" -> "good breakfast"). See commonWords.ts.
const COMMON = new Set<string>(COMMON_WORDS.split(" "));
const known = (w: string) => VOCAB.has(w) || COMMON.has(w);
// Short acronyms are matched by swaps only ("RHT" -> "HRT").
const ACRONYMS = ["hrt", "mht", "ibs", "uti", "pms", "gp", "bp", "pcos", "cbt"];

// Swapped letters are the commonest typo and rarely turn one real word into another, so they are tried for every
// length. Missing or extra letters only from six letters ("vent" must not become "vet"), changed letters from seven.
function swaps(w: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < w.length; i++) out.add(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2));
  return out;
}
function edits1(w: string): Set<string> {
  const out = new Set<string>(); const a = "abcdefghijklmnopqrstuvwxyz";
  if (w.length >= 6) {
    for (let i = 0; i < w.length; i++) out.add(w.slice(0, i) + w.slice(i + 1));
    for (let i = 0; i <= w.length; i++) for (const c of a) out.add(w.slice(0, i) + c + w.slice(i));
  }
  if (w.length >= 7) for (let i = 0; i < w.length; i++) for (const c of a) out.add(w.slice(0, i) + c + w.slice(i + 1));
  return out;
}

// Words that matter for safety. A word that isn't real English and is one edit (any kind, any length from three
// letters) from exactly one of these is corrected to it: "kil" -> "kill", "strok" -> "stroke", "speach" -> "speech".
// Real words are never changed, so "fill myself" can't become "kill myself".
const CRITICAL = ("kill killing die dying dead suicide suicidal myself overdose overdosed pills tablets stroke seizure seizures faint fainted fainting " +
  "dizzy breathe breathing breath chest pain bleeding bleed heavily slurred speech drooping unconscious collapsed harm hurt hurting choking swelling throat").split(" ");
function editDistance1(a: string, b: string) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const cache = new Map<string, string>();
function fixWord(w: string): string {
  if (w.length < 2 || known(w) || /\d/.test(w)) return w;
  const hit = cache.get(w); if (hit !== undefined) return hit;
  let out = w;
  if (w.length <= 4) {
    const sw = ACRONYMS.filter((a) => a.length === w.length && [...a].sort().join("") === [...w].sort().join(""));
    if (sw.length === 1) out = sw[0];
  }
  if (out === w) {
    // A single swap wins over other edits ("breateh" -> "breathe", not "breath"); otherwise exactly one candidate.
    const sw = [...swaps(w)].filter((x) => VOCAB.has(x) && x.length >= 2);
    const c = sw.length ? sw : [...edits1(w)].filter((x) => VOCAB.has(x) && x.length >= 2);
    if (c.length === 1) out = c[0];
  }
  // Held-down keys: "faaaaint" -> "faint", "diizzy" is handled above.
  if (out === w && /(.)\1\1/.test(w)) {
    for (const c of [w.replace(/(.)\1{2,}/g, "$1$1"), w.replace(/(.)\1{2,}/g, "$1")]) if (known(c)) { out = c; break; }
  }
  if (out === w && w.length >= 3) {
    const c = CRITICAL.filter((k) => editDistance1(w, k));
    if (c.length === 1) out = c[0];
  }
  cache.set(w, out);
  return out;
}

/** Returns the text with likely typos corrected, or the same text if nothing changed. */
export function correctTypos(text: string): string {
  const toks = text.split(/(\s+)/);
  // Repair a word split in the wrong place: "isp erimenopause" -> "is perimenopause".
  for (let i = 0; i + 2 < toks.length; i += 2) {
    const a = toks[i].toLowerCase(), b = toks[i + 2].toLowerCase();
    if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b) || (known(a) && known(b))) continue;
    const moveB = a.length > 1 && b.length >= 2 && VOCAB.has(a.slice(-1) + b) && known(a.slice(0, -1));
    const moveA = b.length > 1 && a.length >= 2 && VOCAB.has(a + b[0]) && known(b.slice(1));
    if (moveB && !known(b)) { toks[i + 2] = a.slice(-1) + toks[i + 2]; toks[i] = toks[i].slice(0, -1); }
    else if (moveA && (!known(a) || a.length <= 2) && !known(b)) { toks[i] = toks[i] + toks[i + 2][0]; toks[i + 2] = toks[i + 2].slice(1); }
  }
  const fixed = toks.map((t) => {
    if (/^\s+$/.test(t) || !t) return t;
    const m = t.match(/^([^A-Za-z']*)([A-Za-z']+)([^A-Za-z']*)$/);
    if (!m) return t;
    const lower = m[2].toLowerCase();
    const sp = splitJoined(lower);
    if (sp) return m[1] + sp + m[3];
    const f = fixWord(lower);
    return f === lower ? t : m[1] + f + m[3];
  }).join("");
  return fixed;
}

/** Two words run together ("hairfall", "backpain", "sleepproblems"): split when both halves are real words. */
export function splitJoined(w: string): string | null {
  if (w.length < 7 || known(w)) return null;
  for (let i = 3; i <= w.length - 3; i++) {
    const a = w.slice(0, i), b = w.slice(i);
    if (VOCAB.has(a) && VOCAB.has(b)) return `${a} ${b}`;
  }
  return null;
}
