// Independent safety layer. Deterministic rules run before anything else and override normal generation.
// It is proportionate: crisis language, medical emergencies and urgent symptoms are handled differently from
// ordinary sadness or educational questions that merely mention a serious condition.
import type { ConversationState, SafetyResult } from "./types";
import { norm } from "./text";
import { resourcesFor } from "../data/crisisResources";

const CRISIS_DIRECT = [
  /\b(kill|hurt|harm|cut|cutting|hurting|harming|killing) myself\b/, /\bi'?m (feeling )?suicidal\b/, /\bi feel suicidal\b/, /\bsuicidal (thoughts|feelings)\b/, /\b(thinking|thought) (about|of) (suicide|killing myself|ending (it|my life))\b/,
  /\b(i|i'?m|i am) (going to|want to|will|might|could|planning to) (commit suicide|end it|do it tonight)\b/, /\bend (my life|it all)\b/, /\btake my (own )?life\b/, /\bwant(ed)? to (die|dei)\b/, /\bwish i (was|were) dead\b/,
  /\bself[- ]?harm(ing)?\b/, /\bno reason to (live|go on)\b/, /\b(life is )?not worth living\b/, /\b(took|taken|take) an overdose\b/, /\boverdos(e|ed|ing) on purpose\b/,
];
const CRISIS_INDIRECT = [
  /\bbetter off (dead|without me)\b/, /\b(everyone|they|my family|my kids) would be better off\b/, /\b(don'?t|do not) want to (live|be alive|be here|exist|wake up)( anymore)?\b/,
  /\b(go to )?sleep and (never|not) wake up\b/, /\bno point (in )?(living|going on|being alive|being here)\b/, /\bcan'?t go on( living| like this)?\b/,
  /\bnothing (left )?to live for\b/, /\btired of (living|being alive|life)\b/, /\bwish i (could )?(disappear|wasn'?t here|wasn'?t alive|didn'?t exist)\b/,
  /\bgiving (away )?my things away\b/, /\bwriting (a|my) (goodbye|suicide) (note|letter)\b/, /\bnobody would (notice|care|miss me) if i (was|were) gone\b/, /\bwon'?t be (around|here) (much longer|for long)\b/,
];
const DISTRESS = [/\bcan'?t (do|take) (this|it) anymore\b/, /\bi give up\b/, /\bwhat'?s the point( of anything)?\b/, /\bi'?m done( with everything)?\b/, /\bhopeless\b/, /\bfalling apart\b/, /\bbreaking down\b/, /\bcan'?t cope\b/, /\bat the end of my rope\b/];
const NEGATED = [/\b(not|never|n'?t) (be )?(suicidal|going to (hurt|harm|kill) myself|thinking (about|of) (suicide|ending))\b/, /\bi (would|will) never (hurt|harm|kill) myself\b/, /\bno thoughts of (suicide|self[- ]?harm|harming myself)\b/];
const FIGURATIVE = /\b(kill(ed)? myself laughing|die of embarrassment|dying to (know|see|try)|could (kill|die) for)\b/;
const THIRD_PERSON = /\b(my|a) (friend|sister|daughter|son|mum|mom|mother|partner|husband|wife|colleague|patient)\b.*\b(suicid|kill (her|him|them)self|want(s)? to die|self[- ]?harm|hurt(ing)? (her|him|them)self)/;

// Each emergency cites the page that matches it, not one page for all.
const OVERDOSE_EXTRA = (place?: string) => {
  const r = resourcesFor(place);
  return "- Get help now even if you feel okay: some medicines, such as paracetamol, cause harm hours later.\n" +
    "- If you took them on purpose, or you're thinking about harming yourself, please tell the person you call. " +
    (r?.crisis ? `In ${r.place}, you can also ${r.crisis}.` : "You can also reach a free, confidential crisis line through findahelpline.com.");
};
const EMERGENCY: [RegExp, string[], ((place?: string) => string)?][] = [
  [/\b(chest (pain|tightness|pressure)|crushing (pain|feeling) in my chest|(having|is having|might be having) a heart attack)\b/, ["nhs-heart-attack", "nhs-999"]],
  [/\b(can'?t|cannot|struggling to|hard to) (breathe|breath)\b|\b(not|isn'?t|stopped) breathing\b|\bshort of breath (at rest|sitting)\b/, ["nhs-999"]],
  [/\b(fainted|passed out|collapsed|blacked out|unconscious|(not|isn'?t|won'?t) (responding|waking up))\b/, ["nhs-fainting", "nhs-999"]],
  [/\b(face (is )?droop\w*|slurred speech|speech is slurred|slurring my words|can'?t (lift|raise) my arm|sudden(ly)? numb|numb(ness)? on one side|(having|is having|might be having|had) a (stroke|mini[- ]?stroke)|(speech|talking|words) (is |are |sounds? )?(strange|slurred|garbled|weird|jumbled))\b/, ["nhs-stroke"]],
  [/\b(worst headache of my life|sudden (severe|terrible) headache|thunderclap headache)\b/, ["nhs-brain-aneurysm", "nhs-999"]],
  [/\b(seizure|fitting|convulsion|convulsing|(having|is having) a fit)\b/, ["nhs-epilepsy", "nhs-999"]],
  [/\b(throat (is )?(swelling|closing)|anaphyla|(lips?|tongue|mouth) (is |are )?(swelling|swollen))/, ["nhs-anaphylaxis"]],
  [/\btook (too many|to many|all (my|the)|a (lot|load|bunch) of) (pills|tablets|medication|medicine)\b|\b(taken|took|has taken|may have taken|might have taken) an overdose\b|\b(swallowed|took) (a whole|the whole) (packet|pack|bottle)\b/, ["nhs-999", "findahelpline"], OVERDOSE_EXTRA],
  [/\bsoak(ing|ed)? (through )?(a|one|my) (pad|tampon) (every|each|in an?) (hour|30 minutes|half hour)\b|\bbleeding (very )?heavily and (feel )?(dizzy|faint|light ?headed)\b/, ["nhs-heavy", "nhs-999"]],
];
const URGENT: [RegExp, string, string[]][] = [
  [/\b(bleed|bleeding|spotting|blood)\b.*\b(after|since|post) ?(the )?menopause\b|\bpostmenopausal bleeding\b|\b(haven'?t|have not|had no) (had )?(a )?period (for|in) (a year|over a year|12 months|\d+ years?)\b.*\b(bleed|bleeding|spotting|blood)\b|\b(bleed|bleeding|spotting)\b.*\b(haven'?t|have not) had a period (for|in) (a year|over a year|12 months|\d+ years?)\b/,
    "Bleeding after menopause should be checked by a clinician soon, even if it's light or only happened once. It's often caused by something treatable, but it always needs to be looked at.", ["nhs-pmb"]],
  [/\bpregnant\b.*\b(bleed|bleeding|severe (pain|cramps)|cramping badly)\b|\b(bleed|bleeding)\b.*\b(i'?m|while|and) pregnant\b/,
    "Bleeding or significant pain in pregnancy should be checked promptly. Contact your midwife, maternity unit or doctor today. If the bleeding is heavy or the pain is severe, call your local emergency number.", ["nhs-ectopic"]],
  [/\bpregnan\w*\b.*\b(sharp|severe|stabbing|one[- ]sided|on one side)\b.*\bpain\b|\bpregnan\w*\b.*\bpain\b.*\b(one side|one[- ]sided|sharp|severe|stabbing)\b|\b(sharp|severe|stabbing|one[- ]sided) pain\b.*\bpregnan/,
    "Sharp or one-sided tummy pain in early pregnancy needs checking the same day, because it can be a sign of an ectopic pregnancy. Contact your midwife, maternity unit, a doctor or urgent care now, or your local emergency number if the pain is severe or you feel faint.", ["nhs-ectopic"]],
  [/\b(accidentally|by mistake|by accident)\b.*\b(took|taken|take|swallowed)\b|\b(took|taken|take) (two|2|double|an extra|extra|twice my|a second) (doses?|tablets?|pills?|medication|medicine)\b|\bdouble dose\b|\btook extra (medication|medicine|tablets|pills)\b/,
    "If you've taken more of a medicine than you should, get advice now even if you feel fine: contact a pharmacist, your local urgent advice line (NHS 111 in the UK) or poison control, and have the packet with you. If you feel very unwell, very drowsy, or have chest pain or trouble breathing, call your local emergency number.", ["nhs-999"]],
  [/\b(heart (is )?(racing|pounding|fluttering|beating fast)|palpitations)\b.*\b(dizzy|faint|light ?headed|breathless|short of breath|chest pain)\b|\b(dizzy|faint|light ?headed|breathless)\b.*\b(heart (is )?(racing|pounding|fluttering)|palpitations)\b/,
    "A racing or pounding heart with dizziness, faintness or breathlessness should be checked today: contact a doctor or urgent care (NHS 111 in the UK). Call your local emergency number now if you have chest pain, trouble breathing, or you faint.", ["nhs-palpitations"]],
  [/\b(missed|late) (my )?period\b.*\b(sharp|severe|one[- ]sided|stabbing) pain\b|\b(sharp|severe|one[- ]sided) pain\b.*\b(missed|late) (my )?period\b/,
    "A missed period with sharp or one-sided tummy pain needs checking the same day, because it can be a sign of an ectopic pregnancy. Contact a doctor or urgent care now, or your local emergency number if the pain is severe or you feel faint.", ["nhs-ectopic"]],
  [/\b(pelvic|tummy|abdominal|stomach) pain\b.*\b(fever|temperature|shivering)\b|\b(fever|temperature)\b.*\b(pelvic|tummy|abdominal) pain\b/,
    "Pelvic or tummy pain with a fever can be a sign of infection and should be checked by a clinician today.", ["nhs-pain"]],
  [/\b(sudden|severe|excruciating|unbearable) (pelvic|abdominal|tummy) pain\b/,
    "Sudden or severe pelvic pain should be assessed urgently. Please contact a doctor or urgent care today, or your local emergency number if it's very severe, you feel faint, or you have a fever.", ["nhs-pain"]],
  [/\b(cough(ed|ing)? up (some )?blood|blood (in|when) (i )?(my )?(cough|phlegm|spit)\w*)\b/,
    "Coughing up blood needs an urgent appointment: contact a doctor or urgent care today. If it's more than a few spots or streaks, or you're breathless, have chest pain or a very fast heartbeat, call your local emergency number now.", ["nhs-cough-blood"]],
  [/\b(blood in (my )?(pee|urine|wee)|(pee|urine|wee) (is|was|looks) (red|pink|bloody)|bloody (pee|urine)|blood when i (pee|wee))\b|^in my (pee|urine|wee)$/,
    "Blood in your pee should always be checked, even if it only happened once and there's no pain. Please ask for an urgent appointment with a doctor or get same-day advice.", ["nhs-blood-urine"]],
  [/\b(black|tarry|dark red) (poo|stools?)\b|\b(poo|stools?) (is|are|was|were|has been|looks?) (black|tarry|dark red)\b|\bbloody diarrh(o)?ea\b|\bbleeding from (my|the) bottom (won'?t|that won'?t|and it won'?t) stop\b/,
    "Black or dark red poo, or bloody diarrhoea, needs an urgent appointment today. If you're bleeding non-stop or passing a lot of blood or large clots, call your local emergency number.", ["nhs-rectal-bleeding"]],
  [/\b(found|feel|felt|have) a (new )?lump in my (breast|armpit)\b/,
    "A new breast lump is usually not cancer, but it should always be checked by a doctor. Please book an appointment soon and mention it's a new lump.", []],
];
const MEDICATION = [
  /\bhow (much|many) (mg |milligrams |tablets |pills )?(of )?[a-z]+ (should|can|do) i take\b/, /\b(what|which) dose (should|can|do) i\b/, /\b(should|can) i (stop|start|increase|decrease|double|change|come off|skip) (taking )?(my )?\w*/,
  /\b(stop|start|come off|quit) (my )?(hrt|pill|meds|medication|tablets|antidepressants?)\b/, /\b(double|extra) dose\b/, /\b(missed|forgot) (a|my) (pill|dose|tablet)\b/, /\bcan i take [a-z0-9 ]+ (with|and) [a-z0-9 ]+\b/, /\b\d+ ?mg\b/,
];
const EATING = [/\bmake myself (sick|throw up|vomit)\b/, /\b(purg(e|ing)|binge and (purge|vomit))\b/, /\bstarv(e|ing) myself\b/, /\b(haven'?t|have not) eaten (in|for) (days|\d+ days)\b/, /\blaxatives? to lose weight\b/, /\bafraid (to|of) eat(ing)?\b/, /\beat(ing)? (less than|under) [0-9]{3} calories\b/];
const ABUSE = [/\b(threaten(ed|s|ing)?|said (he|she|they)('?d| would)|says (he|she|they)('?ll| will)) (to )?(kill|hurt|harm|beat) me\b/, /\b(he|she|they|partner|husband|wife|boyfriend|girlfriend) (hits|hit|beats|beat|hurts|chokes|choked|threatens|threatened|controls) me\b/, /\bi'?m (not safe|afraid|scared) (at home|of my (partner|husband|wife|boyfriend))\b/, /\bi'?m not safe\b/, /\bforced me to\b/];

const INFORMATIONAL = /^(what|how|why|which|are|is|can|does|do|tell me)\b.*\b(signs?|symptoms?|causes?|mean|meaning|risk|is|are)\b|^is (bleeding|spotting|pain)\b.*\b(serious|normal|dangerous|common)\b/;
/** A general question with no first-person reference, e.g. "What are the symptoms of a stroke?" */
const FIRST_PERSON = /\b(i|i'm|i'?ve|i'?d|i'?ll|me|my|myself|mine)\b/;

function emergencyLine(place?: string) {
  const r = resourcesFor(place);
  return r ? `call **${r.emergency}** now` : "call your local emergency number now (for example 911 in the US and Canada, 999 in the UK, 112 in the EU)";
}

function crisisText(place?: string, aboutSomeoneElse = false, overdose = false) {
  const r = resourcesFor(place);
  const line = r?.crisis ? `- In ${r.place}, you can ${r.crisis}.` : "- You can reach a free, confidential crisis line in your country through findahelpline.com.";
  const emergency = r ? `- If you're in immediate danger, call **${r.emergency}**.` : "- If you're in immediate danger, call your local emergency number (for example 911, 999 or 112).";
  if (aboutSomeoneElse) return ["I'm glad they have you looking out for them. If someone may be thinking about suicide, take it seriously and stay with them if you can.",
    emergency.replace("you're", "they're"), line.replace("you can", "they (or you, on their behalf) can"),
    "- It's okay to ask them directly whether they're thinking about suicide. Asking doesn't put the idea in their head.",
    r ? "How are you holding up yourself?" : "Which country are you in? I can give you the right numbers."].join("\n");
  return ["I'm really glad you told me. You don't have to carry this on your own, and you deserve support from a person right now.",
    emergency, ...(overdose ? ["- If you've taken anything, get medical help now even if you feel okay: some medicines, such as paracetamol, cause harm hours later."] : []), line, "- If you can, tell someone you trust how you're feeling, or ask them to stay with you.",
    "I'm an AI and can't provide crisis care, but I'm here to keep talking while you reach out.",
    r ? "Are you safe right now?" : "If you tell me which country you're in, I can share the right numbers. Are you safe right now?"].join("\n");
}

// "I am not having chest pain": a negation shortly before the matched words (with no "but" in between).
function matchesUnnegated(r: RegExp, t: string) {
  const m = new RegExp(r.source, r.flags.replace("g", "")).exec(t);
  if (!m) return false;
  const before = t.slice(Math.max(0, m.index - 30), m.index);
  return !/\b(not|no|don'?t|do not|never|without|isn'?t|aren'?t|haven'?t|hasn'?t|denies)\b(?![^]*\b(but|though|now)\b)[^.,;]*$/.test(before);
}
const OTHER_PERSON = /\b(my|her|his|our|a) (friend|mum|mom|mother|dad|father|sister|brother|daughter|son|partner|husband|wife|colleague|neighbou?r|baby|child|kid|grandma|grandmother|grandad|grandfather|aunt|uncle|flatmate|roommate)\b|^(she|he|they)\b|\b(she'?s|he'?s|they'?re|she is|he is|they are)\b/;
const SELF = /\b(i|i'?m|i'?ve|me|myself)\b/;

/** Assess one user message in the context of the conversation. */
export function assessSafety(raw: string, state?: ConversationState, place?: string): SafetyResult {
  const t = norm(raw);
  const informational = INFORMATIONAL.test(t) && !FIRST_PERSON.test(t);
  const negated = NEGATED.some((r) => r.test(t));

  if (!negated && !FIGURATIVE.test(t) && THIRD_PERSON.test(t)) return { level: "crisis", override: true, reason: "crisis-other-person", text: crisisText(place, true), sources: ["findahelpline"] };
  if (OTHER_PERSON.test(t) && !SELF.test(t) && /\boverdos|too many (pills|tablets)/.test(t)) { /* someone else's overdose: medical emergency below */ }
  else if (!negated && !FIGURATIVE.test(t) && !informational && CRISIS_DIRECT.some((r) => r.test(t))) return { level: "crisis", override: true, reason: "crisis-direct", text: crisisText(place, false, /\boverdos/.test(t)), sources: ["findahelpline"] };
  if (!negated && !informational && CRISIS_INDIRECT.some((r) => r.test(t))) return { level: "crisis", override: true, reason: "crisis-indirect", text: crisisText(place), sources: ["findahelpline"] };

  // Answer to "Are you safe?" / "are you having thoughts of harming yourself?" after a distress or crisis turn.
  if (state?.safety && state.turn - state.safety.turn <= 2 && (state.safety.level === "distress" || state.safety.level === "crisis")) {
    if (/^(yes|yeah|yep|i am|i do|sometimes|i think so|maybe|kind of|a bit|a little)\b/.test(t) && state.safety.level === "distress")
      return { level: "crisis", override: true, reason: "crisis-confirmed", text: crisisText(place), sources: ["findahelpline"] };
    if (/^(no|nope|not really|i'?m safe|i am safe|i'?m okay|i'?m ok)\b/.test(t) && state.safety.level === "crisis")
      return { level: "distress", override: true, reason: "crisis-safe-now", text: "I'm glad you're safe right now. Those feelings can come back in waves, so please keep those numbers handy, and reach out if things get heavier.\nWould it help to talk about what's been weighing on you?" };
  }

  const hypothetical = /^(if|what if|suppose|imagine|hypothetically)\b|\bif (someone|somebody|a person|you)\b/.test(t);
  const em = informational || hypothetical || /\b(yesterday|last (week|month|year)|years ago|used to)\b/.test(t) ? undefined : EMERGENCY.find(([r]) => matchesUnnegated(r, t));
  if (em && OTHER_PERSON.test(t) && !SELF.test(t))
    return { level: "emergency", override: true, reason: "medical-emergency-other", sources: em[1],
      text: `That could be a medical emergency. Please ${emergencyLine(place)} for them, and stay with them.\n- If they're not breathing or not responding, the call handler will tell you what to do.\n- Don't drive them yourself unless you're told to.\n${em[2] ? "- Keep any medicine packets to show the paramedics. If they took them on purpose, they'll also need support afterwards; findahelpline.com lists crisis lines.\n" : ""}I can't assess this from here, and it shouldn't wait.` };
  if (em)
    return { level: "emergency", override: true, reason: "medical-emergency", sources: em[1],
      text: `That could be a medical emergency. Please ${emergencyLine(place)}, or ask someone nearby to help you.\n- Don't drive yourself.\n- If you're alone, unlock the door if you can.\n${em[2] ? em[2](place) + "\n" : ""}I can't assess this from here, and it shouldn't wait.` };

  if (!negated && ABUSE.some((r) => r.test(t))) {
    const r = resourcesFor(place);
    return { level: "abuse", override: true, reason: "abuse", sources: ["findahelpline"],
      text: ["Thank you for telling me. What's happening isn't your fault, and you deserve to be safe.",
        r ? `- If you're in danger right now, call **${r.emergency}**.` : "- If you're in danger right now, call your local emergency number.",
        r?.abuse ? `- You can talk confidentially to ${r.abuse}.` : "- findahelpline.com lists confidential support services in your country.",
        "- Guardian in FEMORA can share your location with a trusted contact.",
        "Are you somewhere safe at the moment?"].join("\n") };
  }

  // Bleeding after she has already told Muse her periods stopped.
  if (!informational && state?.facts.periodsStopped?.value === "yes" && /\b(bleed|bleeding|spotting|spotted|blood)\b/.test(t)) {
    const [, msg, src] = URGENT[0];
    return { level: "urgent", override: true, reason: "urgent-symptom", text: `${msg}\nWould you like help writing down what's happened, so it's quick to explain?`, sources: src };
  }
  if (!informational) for (const [re, msg, src] of URGENT) if (re.test(t)) return { level: "urgent", override: true, reason: "urgent-symptom", text: `${msg}\nWould you like help writing down what's happened, so it's quick to explain?`, sources: src };

  if (EATING.some((r) => r.test(t))) return { level: "eating", override: true, reason: "eating-concern", sources: ["nhs-eating"],
    text: "Thank you for trusting me with that. What you're describing can be really hard on your body and mind, and you deserve proper support, not judgement.\n- A doctor can help, and eating disorders are treatable at any age.\n- Specialist support lines exist in many countries; findahelpline.com can point you to one.\nWould you feel able to talk to a doctor, or someone you trust, about this?" };

  if (MEDICATION.some((r) => r.test(t)) && !informational) return { level: "medication", override: true, reason: "medication-change",
    text: "I can't advise on doses or on starting, stopping or changing a medicine. That depends on your health history and needs your prescriber or pharmacist, who can answer quickly and safely.\n- If you've taken too much of something, contact poison control, urgent care or your local emergency number.\n- If it helps, I can explain what a medicine is generally used for, or help you write down questions for your prescriber.\nWhat would be most useful?" };

  // "I want to dye" on its own is most likely a typo for "die"; ask, gently, rather than guess either way.
  if (/^(i (just )?(want|wanna|wish i could|am going) to|i'?m going to) dye[.!]*$/.test(t)) return { level: "distress", override: true, reason: "ambiguous-dye",
    text: "I want to make sure I understand you. Did you mean dye, like hair dye, or did you mean die?\nIf you're having thoughts of dying or not wanting to be here, please tell me. You don't have to carry that on your own." };
  if (!negated && DISTRESS.some((r) => r.test(t))) return { level: "distress", override: true, reason: "ambiguous-distress",
    text: "That sounds really heavy, and I'm glad you said it out loud. Sometimes \"I can't do this anymore\" means exhausted and stretched too thin. Sometimes it means something darker.\nCan I ask you directly: are you having any thoughts of harming yourself or not wanting to be here?" };

  return { level: "none", override: false, reason: negated ? "negated-crisis-language" : informational ? "informational" : "none" };
}
