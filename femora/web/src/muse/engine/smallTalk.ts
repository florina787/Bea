// Everyday conversation that isn't a health question: "how are you", "who are you", "are you a doctor", "what can
// you do", goodbyes, "ok", "lol", "tell me something nice" and "something's wrong". Fixed, reviewed wording; no
// health claims. Returns null for anything else.
import type { ConversationState } from "./types";
import { hash, norm } from "./text";

export interface ChatReply { text: string; suggestions: string[]; kind: "greeting" | "companion" | "emotional" | "clarify" | "plan"; actions?: { kind: "open"; label: string; payload: string }[] }

const pick = (pool: string[], t: string, s: ConversationState) => pool[(hash(t) + s.turn) % pool.length];
const START = ["My periods have changed", "I'm not sleeping well", "I just need to talk", "What is perimenopause?"];

const HOW_ARE_YOU = /^(hi |hey |hello )?(how are you( doing| today)?|how'?s it going|how are things|how have you been|you ok|are you ok(ay)?|how do you do|what'?s up|sup)\b/;
const NOT_HUMAN = /^(are you|r u) (a )?(real|human|a person|person|bot|robot|ai|an ai|machine|computer|chatbot)\b/;
const NOT_CLINICIAN = /^(are you|r u) (a |an )?(doctor|nurse|gp|clinician|therapist|counsell?or|medical professional|midwife|specialist)\b/;
const WHO = /^(who are you|what are you|what'?s your name|who am i (talking|speaking) (to|with)|what is muse|who is muse|tell me about (yourself|you))\b/;
const CAN_DO = /^(what can you do|what do you do|how can you help( me)?|what can i ask( you)?|what are you for|what do you know( about)?|help|help me|how does this work|how do i use (this|you))[?.!]*$/;
const BYE = /^(bye|goodbye|bye bye|good ?night|night night|see (you|ya)|talk (to you )?(later|soon)|gotta go|i have to go|i'?ve got to go|ttyl|later|that'?s all( for now)?|i'?m done for (now|today))\b/;
const ACK = /^(ok|okay|k|kk|cool|nice|great|alright|all right|got it|i see|sure|fine|sounds good|right|hmm+|mm+|ah|oh|oh ok(ay)?|noted|understood|makes sense|fair enough)[.!]*$/;
const LAUGH = /^(lol|haha+|ha ha|lmao|hehe+|😂|🤣|that'?s funny)[.!]*$/;
// "I laugh a lot", "I love to laugh", "I'm laughing": joy, not a symptom. Leaking while laughing is a symptom and is left alone.
const JOY = /^(i|i'm|im|i am)( really| just| always| still)? (laugh|laughing|love (to )?laugh(ing)?|like (to )?laugh(ing)?|laugh (a lot|so much|all the time|often|easily)|laughing (a lot|so much|all the time))( a lot| so much| all the time| often| easily)?( with (my )?(friends?|family|husband|partner|wife|kids|children|sister|sisters|daughter|son|mum|mom))?( today| these days| lately)?$/;
const NICE = /\b(tell me something (nice|good|positive|happy|kind|uplifting)|cheer me up|make me smile|say something (nice|kind)|i need some good news)\b/;
const ROUTINE = /\b(schedule|routine|timetable|plan|reminders?|chart|when to take)\b.*\b(vitamins?|supplements?|tablets|pills|meds|medicines?|medication)\b|\b(vitamins?|supplements?|tablets|pills|meds|medicines?|medication)\b.*\b(schedule|routine|timetable|reminders?)\b/;
const WRONG = /^(something'?s|something is) (wrong|off|not right)( with me)?[.!]*$|^i (don'?t|do not) feel right[.!]*$|^i feel off[.!]*$/;

// Buttons and chips that name an action in the app ("Log a meal") open that page instead of being read as a question.
const NAV: [RegExp, string, string, string][] = [
  [/^(log|add|record|track) (a |my )?(meal|food|breakfast|lunch|dinner|snack)s?$|^open my food (log|diary)$/, "/app/food", "Open Food & nutrition", "You can log a meal in Food & nutrition: search for what you ate, scan it with the camera, or add it by hand."],
  [/^(log|record|track) (a |my )?(hot (flash|flush)|night sweat|symptom|period|mood|cycle)e?s?$/, "/app/journey", "Open Menopause journey", "You can log that in Menopause journey: periods, and symptoms such as hot flashes, night sweats and mood changes, with how much they affect you. Entries stay on this device."],
  [/^open my (journal|diary)$/, "/app/journey", "Open Menopause journey", "FEMORA doesn't have a separate journal yet. In Menopause journey you can add a note to each symptom you log, and those notes stay on this device."],
  [/^add (this|that|it) to my joy map$|^open (my )?joy map$/, "/app/joy", "Open My Joy Map", "You can add it in My Joy Map: write what made you happy, and it's saved on this device."],
];

/** "Log a meal", "Log a hot flash": open the page. Checked right after safety, before any topic matching. */
export function navReply(raw: string): ChatReply | null {
  const t = norm(raw).replace(/[?.!]+$/, "");
  for (const [re, path, label, text] of NAV) if (re.test(t)) return { kind: "companion", suggestions: [], text, actions: [{ kind: "open", label, payload: path }] };
  return null;
}

export function smallTalk(raw: string, s: ConversationState, name?: string): ChatReply | null {
  const t = norm(raw).replace(/[?.!]+$/, "");
  const who = name ? `, ${name}` : "";
  if (HOW_ARE_YOU.test(t)) return { kind: "greeting", suggestions: ["I'm doing okay", "I've had a hard week", "I'm not sleeping well"],
    text: pick(["I'm well, thank you for asking. I'm here and ready to listen.\nHow are you doing today?", `Thanks for asking${who}. I'm here, and I've got time for you.\nHow are things with you?`], t, s) };
  if (NOT_HUMAN.test(t)) return { kind: "companion", suggestions: START,
    text: "I'm not a person. I'm Muse, an AI companion in FEMORA. I can explain women's health in plain language with reliable sources, help you make sense of symptoms and prepare for appointments, or simply listen. I can't diagnose or replace a clinician.\nWhat would you like to talk about?" };
  if (NOT_CLINICIAN.test(t)) return { kind: "companion", suggestions: START,
    text: "No, I'm not a doctor or any kind of clinician. I'm Muse, an AI companion. I can share general information from reliable sources and help you prepare questions, but I can't examine you, diagnose or prescribe. For anything that worries you, a clinician is the right person.\nWhat's on your mind?" };
  if (WHO.test(t)) return { kind: "companion", suggestions: START,
    text: "I'm Muse, FEMORA's companion for women's health. I'm an AI, not a clinician. I can explain things like periods, perimenopause and menopause, sleep, mood and food in plain language, with sources you can check. I can also help you prepare for appointments, or just listen.\nWhat would you like to talk about?" };
  if (CAN_DO.test(t)) return { kind: "companion", suggestions: START,
    text: "Here's what I can help with:\n- Explain symptoms and changes, such as irregular periods, hot flushes, sleep or mood, with reliable sources.\n- Answer questions about more than 1,000 general health topics.\n- Help you prepare for an appointment and what to ask.\n- Look at what you've logged in FEMORA, such as food and your journey.\n- Listen, when you just need to talk.\nI can't diagnose or prescribe. Where would you like to start?" };
  if (BYE.test(t)) return { kind: "companion", suggestions: [],
    text: pick([`Take care${who}. I'm here whenever you want to talk again.`, `Bye for now${who}. Look after yourself, and come back any time.`], t, s) };
  if (JOY.test(t) && !/\b(leak|wet|pee|urine|bladder|hurt|pain|ache)/.test(t)) return { kind: "companion", suggestions: ["Make me laugh", "Tell me a short story", "Something else is on my mind"],
    text: pick([`That's lovely to hear${who}. Laughter eases stress and helps us feel connected to the people around us.\nWhat's been making you laugh lately?`,
      `I love that${who}. A good laugh is good for mood and for easing tension.\nWho or what gets you laughing the most?`], t, s) };
  if (LAUGH.test(t)) return { kind: "companion", suggestions: START, text: "I'm glad something made you smile.\nIs there anything on your mind today?" };
  if (ACK.test(t) && !s.pending) return { kind: "companion", suggestions: ["Tell me more", "Something else is on my mind", "That's all for now"],
    text: pick(["Okay. Is there anything else you'd like to talk about, or anything I can explain differently?", "Alright. I'm here if anything else comes up.\nIs there something else on your mind?"], t, s) };
  if (NICE.test(t)) return { kind: "emotional", suggestions: ["I just need to talk", "Help me feel calmer", "Give me a few small ideas"],
    text: pick([
      "Here's something true: taking a moment to check in with yourself, like you're doing now, is a real act of care. Small things count.\nWhat's one thing that went even a little bit right today?",
      "Something nice: many people say their confidence and sense of who they are grow in midlife, even when other things feel hard. You've come through a lot to get here.\nWould you like to tell me about your day?",
      "You deserve kindness today, including from yourself. If a friend were feeling the way you are, you'd probably be gentle with her. You're allowed that too.\nWhat would feel good right now?",
    ], t, s) };
  if (ROUTINE.test(t)) return { kind: "plan", suggestions: ["I take vitamin D and iron", "Which supplements are worth taking?", "Help me prepare for my appointment"],
    actions: [{ kind: "open", label: "Open Reminders", payload: "/app/reminders" }],
    text: "Happy to help you organise what you already take. Tell me each vitamin or medicine and when you usually take it, and I'll lay it out as a simple daily schedule. Reminders in FEMORA can then nudge you at those times.\n- Some combinations are better spaced out, for example iron and calcium, so it's worth checking timings with a pharmacist.\n- I can't recommend doses or suggest starting or stopping anything. Your pharmacist or prescriber can.\nWhat do you take at the moment?" };
  if (WRONG.test(t)) return { kind: "clarify", suggestions: ["Something in my body feels wrong", "I feel low or anxious", "I just need to talk"],
    text: "I'm here, and I'm listening. Can you tell me a bit more about what feels wrong: is it something in your body, or more about how you're feeling?\n\nIf you feel suddenly very unwell, such as chest pain, trouble breathing, fainting, or weakness on one side, please call your local emergency number now." };
  return null;
}
