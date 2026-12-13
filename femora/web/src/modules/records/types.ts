// Mirrors femora/backend/app/epic/normalise.py (schema femora.health-profile/1). The backend builds it; the browser
// only reads it. Every item carries `src`: the FHIR resource type and ID it came from.

export interface Src { resource: string; id: string; last_updated?: string | null; source: string }
export interface Qty { value: number; unit: string; comparator?: string | null }
export interface RefRange { low: number | null; high: number | null; unit: string; text: string }
export type Flag = "high" | "low" | "normal" | "abnormal" | "unknown";

export interface Obs {
  label: string; codes: { system?: string; code?: string; display?: string }[]; category: string[];
  value: Qty | null; value_text: string; components: { label: string; value: Qty | null; text: string }[];
  reference_range: RefRange | null; flag: Flag; flag_basis: string; status?: string; date?: string | null; issued?: string | null; src: Src;
}
export interface Trend { key: string; label: string; unit: string; reference_range: RefRange | null; points: { date: string; value: number; flag: Flag; src: Src }[] }
export interface Condition { label: string; clinical_status: string; verification: string; category: string[]; onset?: string | null; recorded?: string | null; src: Src }
export interface Medication { label: string; kind: string; status?: string; intent?: string; authored?: string | null; dosage: string; src: Src }
export interface Allergy { label: string; clinical_status: string; criticality?: string | null; reactions: string[]; recorded?: string | null; src: Src }
export interface Dated { label: string; status?: string; date?: string | null; src: Src }
export interface Report extends Dated { category: string[]; issued?: string | null; conclusion: string; result_count: number }
export interface Doc extends Dated { category: string[]; author?: string | null; content_types: string[] }
export interface Coverage { status: "ok" | "empty" | "forbidden" | "unsupported" | "error" | "truncated"; count: number; pages: number; notes: string[] }

export interface HealthProfile {
  schema: "femora.health-profile/1";
  source: { kind: "epic-sandbox" | "femora-synthetic-sample"; label: string; fhir_base: string; organisation: string; synthetic: true };
  retrieved_at: string;
  granted_scope?: string;
  patient: { display_name: string; gender?: string; birth_date?: string; age_years?: number | null; src: Src };
  labs: Obs[]; vitals: Obs[]; other_observations: Obs[]; lab_trends: Trend[];
  conditions: Condition[]; medications: Medication[]; allergies: Allergy[];
  procedures: Dated[]; reports: Report[]; encounters: (Dated & { class?: string; location?: string | null })[]; documents: Doc[];
  timeline: { date: string; kind: string; label: string; src: Src }[];
  coverage: Record<string, Coverage>;
  missing: string[];
}

/** Defensive check before rendering anything that came over the network. */
export function isProfile(x: unknown): x is HealthProfile {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  return p.schema === "femora.health-profile/1" && typeof p.patient === "object" && Array.isArray(p.labs) && Array.isArray(p.timeline)
    && typeof p.source === "object" && (p.source as Record<string, unknown>).synthetic === true;
}
