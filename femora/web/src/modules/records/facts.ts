// "Ask Muse about my records": deterministic. Every sentence about the person's record is built from a specific
// FHIR resource and cites it; values, units, dates and reference ranges are copied, never computed or guessed. A
// result is called above/below range only when the record itself says so (interpretation code) or the lab's own
// reference range shows it. No diagnosis, no medication advice. General evidence comes from FEMORA's reviewed
// library and is labelled as general, not about this person. No model is called here.
import { assessSafety } from "../../muse/engine/safetyEngine";
import { retrieve } from "../../muse/engine/retrieval";
import type { HealthProfile, Obs, Src } from "./types";

export interface RecordFact { text: string; src: Src; date?: string | null; stale: boolean; /** a trend cites every point */ trend?: Src[] }
export interface EvidenceItem { title: string; text: string; sources: string[]; reviewed: string }
export interface RecordAnswer {
  kind: "safety" | "facts" | "none";
  safetyText?: string;
  topics: string[];
  facts: RecordFact[];
  missing: string[];
  evidence: EvidenceItem[];
  caveat: string;
}

interface Topic { id: string; label: string; q: RegExp; labs?: RegExp; loinc?: string[]; meds?: RegExp; conds?: RegExp; procs?: RegExp; vitals?: RegExp; all?: "meds" | "allergies" | "conditions" }

export const TOPICS: Topic[] = [
  { id: "thyroid", label: "thyroid", q: /thyroid|\btsh\b|\bt4\b|levothyrox/i, labs: /\btsh\b|thyro|\bt4\b|thyroxine/i, loinc: ["3016-3", "3024-7", "3026-2"], meds: /levothyrox|liothyron|thyrox/i, conds: /thyroid/i },
  { id: "iron", label: "iron and blood count", q: /iron|ferritin|an(a)?emi|h(a)?emoglobin|\bhb\b|tired|fatigue|exhaust/i, labs: /ferritin|h(a)?emoglobin|iron|transferrin/i, loinc: ["2276-4", "718-7", "2498-4"], meds: /ferrous|iron/i, conds: /an(a)?emi|iron/i },
  { id: "hormones", label: "hormones and menopause", q: /menopaus|perimenopaus|hormone|\bfsh\b|estradiol|oestradiol|hot fl(u|a)sh|night sweat/i, labs: /\bfsh\b|estradiol|oestradiol|\blh\b|progesterone|testosterone|amh/i, loinc: ["15067-2", "2243-4", "10501-5"], conds: /menopaus|flush|vasomotor/i },
  { id: "periods", label: "periods and gynaecology", q: /period|menstru|bleed|pap|cervical|smear|ultrasound|gyn(a)?ecolog|uterus|ovar/i, conds: /menstru|bleed|endometri|fibroid|ovar|uter/i, procs: /pap|cytology|ultrasound|colposcop|biopsy|hysterosc/i },
  { id: "sugar", label: "blood sugar", q: /sugar|glucose|a1c|diabet/i, labs: /a1c|glucose/i, loinc: ["4548-4", "2345-7"], conds: /diabet|prediabet/i },
  { id: "heart", label: "cholesterol and blood pressure", q: /cholesterol|\bldl\b|\bhdl\b|lipid|heart|blood pressure|\bbp\b|hypertens/i, labs: /cholesterol|\bldl\b|\bhdl\b|triglycer/i, loinc: ["13457-7", "2093-3", "2085-9"], vitals: /blood pressure/i, conds: /hypertens|lipid|cholesterol/i },
  { id: "weight", label: "weight", q: /weight|\bbmi\b/i, vitals: /weight|bmi/i },
  { id: "meds", label: "medications", q: /medic|pill|tablet|prescri|taking|drug/i, all: "meds" },
  { id: "allergies", label: "allergies", q: /allerg/i, all: "allergies" },
  { id: "conditions", label: "conditions", q: /condition|diagnos|problem list|health problem/i, all: "conditions" },
];

const STALE_DAYS = 365;
const fmt = (d?: string | null) => d ? new Date(d.length === 10 ? d + "T12:00:00Z" : d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "date not recorded";
const isStale = (d: string | null | undefined, now: Date) => !d || (now.getTime() - new Date(d).getTime()) / 86_400_000 > STALE_DAYS;
const q = (v: { value: number; unit: string } | null) => v ? `${v.value} ${v.unit}`.trim() : "";

export function rangeText(o: Obs): string {
  const r = o.reference_range;
  if (!r) return "no reference range in the record";
  if (r.low != null && r.high != null) return `lab range ${r.low}–${r.high} ${r.unit}`.trim();
  if (r.high != null) return `lab range up to ${r.high} ${r.unit}`.trim();
  if (r.low != null) return `lab range from ${r.low} ${r.unit}`.trim();
  return `lab note: "${r.text}"`;
}

export function flagText(o: Obs): string {
  if (o.flag === "high") return o.flag_basis === "interpretation" ? "marked high by the lab" : "above the lab's range";
  if (o.flag === "low") return o.flag_basis === "interpretation" ? "marked low by the lab" : "below the lab's range";
  if (o.flag === "normal") return "within the lab's range";
  if (o.flag === "abnormal") return "marked abnormal by the lab";
  return "not flagged (the record gives no numeric range to compare with)";
}

function obsFact(o: Obs, now: Date): RecordFact {
  const value = o.components.length ? o.components.map((c) => `${c.label} ${q(c.value) || c.text}`).join(", ") : (q(o.value) || o.value_text || "no value recorded");
  const range = o.components.length ? "" : `; ${rangeText(o)}; ${flagText(o)}`;
  return { text: `${o.label}: ${value} on ${fmt(o.date)}${range}.`, src: o.src, date: o.date, stale: isStale(o.date, now) };
}

function matchObs(list: Obs[], t: Topic, field: "labs" | "vitals"): Obs[] {
  const re = t[field];
  return list.filter((o) => (re && re.test(o.label)) || (field === "labs" && t.loinc && o.codes.some((c) => c.code && t.loinc!.includes(c.code))));
}

export function answerFromRecords(p: HealthProfile, question: string, now = new Date()): RecordAnswer {
  const caveat = "These are the facts in the synthetic record, with their sources. FEMORA does not diagnose or recommend treatment; a clinician interprets results in context.";
  const safety = assessSafety(question);
  if (safety.override) return { kind: "safety", safetyText: safety.text, topics: [], facts: [], missing: [], evidence: [], caveat };

  let topics = TOPICS.filter((t) => t.q.test(question));
  const overview = /summar|overview|everything|all my|records|what do you (see|know)|anything (unusual|abnormal|flagged)/i.test(question);
  if (!topics.length && !overview) {
    return { kind: "none", topics: [], facts: [], missing: [`Muse could not match this question to a part of the record. Try asking about ${TOPICS.slice(0, 7).map((t) => t.label).join(", ")}, or "summarise my records".`], evidence: [], caveat };
  }
  const facts: RecordFact[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  const add = (f: RecordFact) => { const k = `${f.src.resource}/${f.src.id}`; if (!seen.has(k)) { seen.add(k); facts.push(f); } };

  if (overview && !topics.length) {
    p.labs.filter((o) => o.flag === "high" || o.flag === "low" || o.flag === "abnormal").slice(0, 6).forEach((o) => add(obsFact(o, now)));
    topics = TOPICS.filter((t) => ["meds", "allergies", "conditions"].includes(t.id));
  }
  for (const t of topics) {
    if (t.labs || t.loinc) {
      const labs = matchObs(p.labs, t, "labs");
      // Show the trend in one line when there are several numeric results for the same test.
      for (const tr of p.lab_trends.filter((x) => labs.some((o) => x.points.some((pt) => pt.src.id === o.src.id)))) {
        const pts = tr.points.map((pt) => `${pt.value} (${fmt(pt.date)})`).join(" → ");
        const last = tr.points[tr.points.length - 1];
        facts.push({ text: `${tr.label} over time, ${tr.unit}: ${pts}.`, src: last.src, date: last.date, stale: isStale(last.date, now), trend: tr.points.map((pt) => pt.src) });
      }
      labs.slice(0, 6).forEach((o) => add(obsFact(o, now)));
      if (!labs.length) missing.push(`No ${t.label} test results in the records retrieved.`);
    }
    if (t.vitals) {
      const v = matchObs(p.vitals, t, "vitals");
      v.slice(0, 4).forEach((o) => add(obsFact(o, now)));
      if (!v.length) missing.push(`No ${t.label} measurements in the records retrieved.`);
    }
    if (t.conds || t.all === "conditions") {
      const cs = p.conditions.filter((c) => t.all === "conditions" || t.conds!.test(c.label));
      cs.forEach((c) => add({ text: `Condition on record: ${c.label} (${c.clinical_status || "status not recorded"}${c.verification ? ", " + c.verification.toLowerCase() : ""}), noted ${fmt(c.onset || c.recorded)}.`, src: c.src, date: c.onset || c.recorded, stale: false }));
      if (t.all === "conditions" && !cs.length) missing.push("No conditions in the records retrieved.");
    }
    if (t.meds || t.all === "meds") {
      const ms = p.medications.filter((m) => t.all === "meds" || t.meds!.test(m.label));
      ms.forEach((m) => add({ text: `Medication on record: ${m.label}${m.dosage ? ` — "${m.dosage}"` : ""} (${m.status || "status not recorded"}, ${m.kind === "MedicationStatement" ? "reported" : "prescribed"} ${fmt(m.authored)}).`, src: m.src, date: m.authored, stale: false }));
      if (t.all === "meds" && !ms.length) missing.push("No medications in the records retrieved.");
    }
    if (t.all === "allergies") {
      p.allergies.forEach((a) => add({ text: `Allergy on record: ${a.label}${a.reactions.length ? ` (reaction: ${a.reactions.join(", ")})` : ""}, ${a.clinical_status || "status not recorded"}${a.criticality ? `, criticality ${a.criticality}` : ""}.`, src: a.src, date: a.recorded, stale: false }));
      if (!p.allergies.length) missing.push("No allergies in the records retrieved. That is not the same as having no allergies.");
    }
    if (t.procs) {
      p.procedures.filter((x) => t.procs!.test(x.label)).forEach((x) => add({ text: `Procedure on record: ${x.label}, ${x.status || "status not recorded"}, ${fmt(x.date)}.`, src: x.src, date: x.date, stale: false }));
      p.reports.filter((x) => t.procs!.test(x.label)).forEach((x) => add({ text: `Report: ${x.label} (${fmt(x.date)})${x.conclusion ? ` — conclusion as written: "${x.conclusion}"` : ""}.`, src: x.src, date: x.date, stale: false }));
    }
  }
  for (const [res, c] of Object.entries(p.coverage)) if (["forbidden", "error", "unsupported"].includes(c.status)) missing.push(`${res} records could not be retrieved (${c.status}), so the answer may be incomplete.`);
  if (facts.some((f) => f.stale && f.src.resource === "Observation")) missing.push("Some results are more than 12 months old and may not reflect the present.");

  const hits = retrieve(question).slice(0, 2);
  const evidence = hits.map((h) => ({ title: h.entry.title, text: h.entry.short, sources: h.entry.sources, reviewed: h.entry.reviewed }));
  return { kind: facts.length ? "facts" : "none", topics: topics.map((t) => t.label), facts, missing: [...new Set(missing)], evidence, caveat };
}
