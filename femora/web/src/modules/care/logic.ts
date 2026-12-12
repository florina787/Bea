// Healthcare: her appointments, questions to ask, a downloadable visit summary, and official ways to find care.
// Nothing is invented: no clinicians are listed, only official directories (each link checked on the date below),
// and the summary contains only what she recorded herself.
import type { Symptom } from "../../lib/app-state";
import type { Checkup, Medication } from "../reminders/logic";
import { topSymptoms } from "../journey/logic";

export const CLINICIAN_TYPES = ["Family doctor / GP", "Nurse practitioner", "Gynaecologist", "Menopause specialist", "Pharmacist",
  "Mental health professional", "Physiotherapist (incl. pelvic health)", "Dietitian", "Other"];

export interface Appointment {
  id: string; date: string; time?: string; clinician: string; name?: string; place?: string; reason?: string;
  questions: string[]; notes?: string; done?: boolean;
}

export function sortAppointments(a: Appointment[], today = new Date()): { upcoming: Appointment[]; past: Appointment[] } {
  const t = ymd(today);
  const upcoming = a.filter((x) => !x.done && x.date >= t).sort((x, y) => (x.date + (x.time ?? "")).localeCompare(y.date + (y.time ?? "")));
  const past = a.filter((x) => x.done || x.date < t).sort((x, y) => y.date.localeCompare(x.date));
  return { upcoming, past };
}

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function daysAway(date: string, today = new Date()) {
  return Math.round((new Date(date + "T12:00").getTime() - new Date(ymd(today) + "T12:00").getTime()) / 86400000);
}
export const validAppointment = (a: Pick<Appointment, "date" | "clinician" | "time">) =>
  /^\d{4}-\d{2}-\d{2}$/.test(a.date) && !Number.isNaN(new Date(a.date + "T12:00").getTime()) && !!a.clinician && (!a.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(a.time));

/** Questions built from what she logged. They are questions for her clinician, never advice. */
export function suggestedQuestions(symptoms: Symptom[], meds: Medication[], now = Date.now()): string[] {
  const out: string[] = [];
  for (const [name, n] of topSymptoms(symptoms, now - 90 * 86400000).slice(0, 3))
    out.push(`I've logged ${name.toLowerCase()} ${n} time${n === 1 ? "" : "s"} in the last 3 months. What could be causing it, and what are my options?`);
  const strong = symptoms.filter((s) => s.at >= now - 90 * 86400000 && (s.impact ?? 0) >= 2);
  if (strong.length) out.push("Some of these symptoms are affecting my daily life. What would you suggest we try first?");
  for (const m of meds.slice(0, 2)) out.push(`Is ${m.name} still right for me, and could it interact with anything else I take?`);
  if (meds.length > 2) out.push("Could we review all my medicines and supplements together?");
  out.push("Could my symptoms be related to perimenopause or menopause, and are there tests that would help?",
    "Which screenings or check-ups am I due for at my age?", "What changes should make me book a sooner appointment?");
  return [...new Set(out)];
}

const esc = (x: string) => x.replace(/[\\,;]/g, (m) => `\\${m}`).replace(/\n/g, "\\n");
/** A calendar file for one appointment (only created when she asks). */
export function appointmentICS(a: Appointment, stamp = new Date()): string {
  const d = a.date.replace(/-/g, "");
  const [start, end] = a.time
    ? (() => { const s = a.time!.replace(":", "") + "00"; const h = Math.min(23, Number(a.time!.slice(0, 2)) + 1); return [`${d}T${s}`, `${d}T${String(h).padStart(2, "0")}${a.time!.slice(3, 5)}00`]; })()
    : [d, d];
  const dt = (v: string) => (v.length === 8 ? `;VALUE=DATE:${v}` : `:${v}`);
  const ts = stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FEMORA Muse//EN", "BEGIN:VEVENT", `UID:${a.id}@femora`, `DTSTAMP:${ts}`,
    `DTSTART${dt(start)}`, ...(a.time ? [`DTEND${dt(end)}`] : []), `SUMMARY:${esc(`${a.clinician}${a.name ? ` (${a.name})` : ""}`)}`,
    ...(a.place ? [`LOCATION:${esc(a.place)}`] : []),
    `DESCRIPTION:${esc([a.reason, ...a.questions.map((q) => `- ${q}`)].filter(Boolean).join("\n"))}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}

/** Plain-text visit summary from her own records. */
export function visitSummary(o: { name: string; appointment?: Appointment; meds: Medication[]; symptoms: Symptom[]; checkups: Checkup[]; now?: number }): string {
  const now = o.now ?? Date.now();
  const a = o.appointment;
  const top = topSymptoms(o.symptoms, now - 90 * 86400000);
  const recent = [...o.symptoms].filter((s) => s.at >= now - 90 * 86400000).sort((x, y) => y.at - x.at).slice(0, 10);
  const lines = [
    `Visit summary for ${o.name || "me"}`, `Prepared ${new Date(now).toLocaleDateString()} from information I recorded myself in FEMORA. Not a clinical record.`, "",
    ...(a ? ["APPOINTMENT", `${a.date}${a.time ? ` at ${a.time}` : ""} · ${a.clinician}${a.name ? ` (${a.name})` : ""}${a.place ? ` · ${a.place}` : ""}`, ...(a.reason ? [`Reason: ${a.reason}`] : []), ""] : []),
    "WHAT I'D LIKE TO DISCUSS", ...(a?.questions.length ? a.questions.map((q, i) => `${i + 1}. ${q}`) : ["(no questions added yet)"]), "",
    "SYMPTOMS IN THE LAST 3 MONTHS", ...(top.length ? top.map(([n, c]) => `- ${n}: ${c} entr${c === 1 ? "y" : "ies"}`) : ["- none logged"]),
    ...(recent.length ? ["Most recent entries:", ...recent.map((s) => `- ${new Date(s.at).toLocaleDateString()}: ${s.name}, severity ${s.severity}/3${s.impact !== undefined ? `, impact ${s.impact}/3` : ""}${s.note ? ` (${s.note})` : ""}`)] : []), "",
    "MEDICINES AND SUPPLEMENTS (as I entered them)", ...(o.meds.length ? o.meds.map((m) => `- ${m.name}${m.supplement ? " (supplement)" : ""}: ${m.dose || "dose not entered"}, ${m.frequency}${m.prescriber ? `; prescribed by ${m.prescriber}` : ""}`) : ["- none entered"]), "",
    "CHECK-UPS", ...(o.checkups.length ? o.checkups.map((c) => `- ${c.kind}${c.last ? `: last ${c.last}` : ""}${c.next ? `; next ${c.next}` : ""}`) : ["- none entered"]), "",
    "NOTES FROM THE VISIT", "", "", "",
  ];
  return lines.join("\n");
}

export interface Directory { country: string; region?: string; organization: string; title: string; url: string }
export const DIRECTORIES_CHECKED = "2026-12-12";   // each URL answered HTTP 200 on this date
export const DIRECTORIES: Directory[] = [
  { country: "Canada", region: "Ontario", organization: "Government of Ontario", title: "Find a family doctor or nurse practitioner (Health Care Connect)", url: "https://www.ontario.ca/page/find-family-doctor-or-nurse-practitioner" },
  { country: "Canada", region: "Ontario", organization: "College of Physicians and Surgeons of Ontario", title: "Doctor search: check a doctor's registration and specialty", url: "https://doctors.cpso.on.ca/" },
  { country: "Canada", region: "British Columbia", organization: "HealthLink BC", title: "Find health services", url: "https://www.healthlinkbc.ca/find-health-services" },
  { country: "Canada", region: "Québec", organization: "Gouvernement du Québec", title: "Registering with a family doctor", url: "https://www.quebec.ca/en/health/finding-a-resource/registering-with-a-family-doctor" },
  { country: "Canada", organization: "Menopause Foundation of Canada", title: "Menopause information and finding support", url: "https://menopausefoundationcanada.ca/" },
  { country: "United Kingdom", organization: "NHS", title: "Find a GP", url: "https://www.nhs.uk/service-search/find-a-gp" },
  { country: "United Kingdom", organization: "NHS", title: "Find a pharmacy", url: "https://www.nhs.uk/service-search/find-a-pharmacy" },
  { country: "United Kingdom", organization: "British Menopause Society", title: "Find a menopause specialist", url: "https://thebms.org.uk/find-a-menopause-specialist/" },
  { country: "United States", organization: "HealthCare.gov", title: "Find health coverage and plans in your area", url: "https://www.healthcare.gov/find-premium-estimates/" },
  { country: "Australia", organization: "healthdirect", title: "Find a health service", url: "https://www.healthdirect.gov.au/australian-health-services" },
  { country: "Global", organization: "World Health Organization", title: "Menopause fact sheet", url: "https://www.who.int/news-room/fact-sheets/detail/menopause" },
  { country: "Global", organization: "Find A Helpline", title: "Free, confidential emotional support lines worldwide", url: "https://www.findahelpline.com" },
];
export const DIRECTORY_COUNTRIES = ["Canada", "United States", "United Kingdom", "Australia"];
const CANADIAN_CITIES = /\b(toronto|ottawa|mississauga|hamilton|kitchener|waterloo|windsor|brampton|markham|vancouver|victoria|surrey|burnaby|montr[ée]al|qu[ée]bec|laval|gatineau|calgary|edmonton|winnipeg|halifax|regina|saskatoon)\b/i;
/** Best guess of her country from the profile and the location she set; she can change it. */
export function guessCountry(profileCountry: string, city?: string): string {
  if (city && CANADIAN_CITIES.test(city)) return "Canada";
  return DIRECTORY_COUNTRIES.includes(profileCountry) ? profileCountry : "Canada";
}
export const directoriesFor = (country: string) => DIRECTORIES.filter((d) => d.country === country || d.country === "Global");
