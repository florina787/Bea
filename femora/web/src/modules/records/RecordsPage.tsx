import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BookOpen, Clock, Database, FlaskConical, HeartPulse, Link2, Lock, Pill, RefreshCw, ShieldCheck, Sparkles, Unplug } from "lucide-react";
import { Badge, Button, Card, Notice, PageHeader, inputCls, type Tone } from "../../components/ui";
import sample from "./sampleProfile.json";
import type { Flag, HealthProfile, Obs, Src, Trend } from "./types";
import { answerFromRecords, flagText, rangeText, type RecordAnswer } from "./facts";
import { CALLBACK_MESSAGES, EpicApiError, disconnect, epicBackendConfigured, epicStatus, fetchProfile, finishConnect, hasEpicSession, pendingCallback, startConnect, type EpicCallback, type EpicStatus } from "./epicClient";
import { currentUser, onSignInChange, renderSignInButton, signOut, type GoogleUser } from "../../lib/googleSignIn";

const SAMPLE = sample as unknown as HealthProfile;
const fmt = (d?: string | null) => d ? new Date(d.length === 10 ? d + "T12:00:00Z" : d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
const FLAG_TONE: Record<Flag, Tone> = { high: "warn", low: "warn", abnormal: "warn", normal: "good", unknown: "neutral" };
const FLAG_LABEL: Record<Flag, string> = { high: "Above range", low: "Below range", abnormal: "Abnormal", normal: "In range", unknown: "Not flagged" };
const val = (o: Obs) => o.components.length ? o.components.map((c) => c.value ? `${c.value.value}` : c.text).join("/") + ` ${o.components[0]?.value?.unit ?? ""}` : o.value ? `${o.value.value} ${o.value.unit}` : o.value_text || "—";

function SrcTag({ src }: { src: Src }) {
  return <span className="font-mono text-[11px] text-muted" title={`Source: ${src.source}${src.last_updated ? ` · last updated ${src.last_updated}` : ""}`}>{src.resource}/{src.id}</span>;
}

function TrendChart({ t }: { t: Trend }) {
  const vs = t.points.map((p) => p.value);
  const lo = t.reference_range?.low ?? null, hi = t.reference_range?.high ?? null;
  const min = Math.min(...vs, lo ?? Infinity), max = Math.max(...vs, hi ?? -Infinity), r = max - min || 1;
  const y = (v: number) => 54 - ((v - min) / r) * 48;
  const x = (i: number) => 6 + (i / Math.max(1, t.points.length - 1)) * 188;
  return (
    <figure className="rounded-f-sm border border-line p-3">
      <figcaption className="flex items-baseline justify-between gap-2 text-sm"><b>{t.label}</b><span className="text-muted">{t.unit}{t.reference_range ? ` · ${rangeText({ reference_range: t.reference_range } as Obs)}` : ""}</span></figcaption>
      <svg viewBox="0 0 200 60" className="mt-2 h-20 w-full" role="img" aria-label={`${t.label} trend: ${t.points.map((p) => `${p.value} on ${fmt(p.date)}`).join(", ")}`}>
        {lo != null && hi != null && <rect x="0" width="200" y={y(hi)} height={Math.max(1, y(lo) - y(hi))} fill="var(--f-good, #2e7d32)" opacity="0.12" />}
        <polyline points={t.points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} fill="none" stroke="var(--f-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {t.points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r="2.6" fill={p.flag === "normal" ? "var(--f-accent)" : p.flag === "unknown" ? "var(--f-muted, #777)" : "#c26a00"} />)}
      </svg>
      <ol className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">{t.points.map((p, i) => <li key={i}>{fmt(p.date)}: <b className="text-ink">{p.value}</b></li>)}</ol>
    </figure>
  );
}

function AskMuse({ profile }: { profile: HealthProfile }) {
  const [q, setQ] = useState("");
  const [a, setA] = useState<RecordAnswer | null>(null);
  const ask = (text: string) => { setQ(text); setA(answerFromRecords(profile, text)); };
  return (
    <Card title={<span className="flex items-center gap-2"><Sparkles size={18} /> Ask Muse about my records</span>}>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) ask(q.trim()); }} className="flex gap-2">
        <label htmlFor="rec-q" className="sr-only">Question about the records</label>
        <input id="rec-q" className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. How has my thyroid changed?" maxLength={300} />
        <Button type="submit" variant="primary">Ask</Button>
      </form>
      <div className="mt-2 flex flex-wrap gap-2">
        {["How has my thyroid changed?", "What do my iron results show?", "What medications am I on?", "Summarise my records", "Any hormone results?"].map((s) =>
          <button key={s} type="button" onClick={() => ask(s)} className="rounded-full border border-line px-3 py-1 text-xs hover:bg-surface-2">{s}</button>)}
      </div>
      {a && (
        <div className="mt-4 space-y-3" aria-live="polite">
          {a.kind === "safety" && <Notice tone="danger"><span className="whitespace-pre-line">{a.safetyText}</span></Notice>}
          {a.kind !== "safety" && (
            <section aria-label="From the record">
              <h4 className="flex items-center gap-2 text-sm font-semibold"><Database size={15} /> From the record <Badge tone="primary">verified facts, no AI</Badge></h4>
              {a.facts.length ? (
                <ul className="mt-2 space-y-2 text-sm">
                  {a.facts.map((f, i) => (
                    <li key={i} className="rounded-f-sm border border-line p-2">
                      <span>{f.text}</span> {f.stale && f.src.resource === "Observation" && <Badge tone="warn">older than 12 months</Badge>}
                      <div className="mt-1 flex flex-wrap gap-x-2">{(f.trend ?? [f.src]).map((x) => <SrcTag key={x.id} src={x} />)}</div>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-sm text-muted">No matching facts in this record.</p>}
              {a.missing.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm text-muted">{a.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
            </section>
          )}
          {a.evidence.length > 0 && (
            <section aria-label="General evidence">
              <h4 className="flex items-center gap-2 text-sm font-semibold"><BookOpen size={15} /> General evidence <Badge>FEMORA reviewed library, not about this record</Badge></h4>
              {a.evidence.map((e) => <div key={e.title} className="mt-2 text-sm"><b>{e.title}.</b> {e.text} <span className="text-xs text-muted">Sources: {e.sources.join(", ")} · reviewed {e.reviewed}</span></div>)}
            </section>
          )}
          <section aria-label="AI explanation" className="rounded-f-sm border border-dashed border-line p-3 text-sm">
            <h4 className="flex items-center gap-2 font-semibold"><Sparkles size={15} /> AI explanation <Badge tone="warn">pending</Badge></h4>
            <p className="mt-1 text-muted">Muse's remote AI model is not switched on for this site yet (it is waiting for its sign-in and security gates to be approved). Nothing was generated, and no record data was sent to any AI model. The facts above come straight from the record.</p>
          </section>
          <p className="text-xs text-muted">{a.caveat}</p>
        </div>
      )}
    </Card>
  );
}

function Profile({ p }: { p: HealthProfile }) {
  const [labFilter, setLabFilter] = useState<"all" | "flagged">("all");
  const labs = labFilter === "flagged" ? p.labs.filter((o) => o.flag !== "normal" && o.flag !== "unknown") : p.labs;
  const activeMeds = p.medications.filter((m) => m.status === "active");
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><HeartPulse size={18} /> Synthetic patient profile</span>}>
        <dl className="grid gap-3 text-sm sm:grid-cols-4">
          <div><dt className="text-muted">Name (synthetic)</dt><dd className="font-medium">{p.patient.display_name}</dd></div>
          <div><dt className="text-muted">Sex recorded</dt><dd>{p.patient.gender ?? "—"}</dd></div>
          <div><dt className="text-muted">Born</dt><dd>{fmt(p.patient.birth_date)}{p.patient.age_years != null ? ` (age ${p.patient.age_years})` : ""}</dd></div>
          <div><dt className="text-muted">Records retrieved</dt><dd>{fmt(p.retrieved_at)}</dd></div>
        </dl>
        <div className="mt-2"><SrcTag src={p.patient.src} /></div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><FlaskConical size={18} /> Laboratory results</span>}
        actions={<div role="group" aria-label="Filter results" className="flex gap-1 text-xs">{(["all", "flagged"] as const).map((f) => <button key={f} onClick={() => setLabFilter(f)} aria-pressed={labFilter === f} className={`rounded-full border px-3 py-1 ${labFilter === f ? "border-accent bg-accent/10" : "border-line"}`}>{f === "all" ? "All" : "Outside range"}</button>)}</div>}>
        {p.lab_trends.length > 0 && <h4 className="mb-2 text-sm font-semibold">Trends (laboratory results and vital signs with two or more values)</h4>}
        {p.lab_trends.length > 0 && <div className="mb-4 grid gap-3 md:grid-cols-2">{p.lab_trends.map((t) => <TrendChart key={t.key} t={t} />)}</div>}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted"><tr><th className="py-1 pr-3">Test</th><th className="pr-3">Result</th><th className="pr-3">Reference range (from the lab)</th><th className="pr-3">Flag</th><th className="pr-3">Date</th><th>Source</th></tr></thead>
            <tbody>{labs.map((o) => (
              <tr key={o.src.id} className="border-t border-line align-top">
                <td className="py-1.5 pr-3 font-medium">{o.label}</td><td className="pr-3">{val(o)}</td><td className="pr-3 text-muted">{rangeText(o)}</td>
                <td className="pr-3"><Badge tone={FLAG_TONE[o.flag]} title={flagText(o)}>{FLAG_LABEL[o.flag]}</Badge></td><td className="pr-3">{fmt(o.date)}</td><td><SrcTag src={o.src} /></td>
              </tr>))}
            </tbody>
          </table>
          {!labs.length && <p className="py-2 text-sm text-muted">No laboratory results{labFilter === "flagged" ? " outside the lab's range" : ""}.</p>}
        </div>
        {p.vitals.length > 0 && <p className="mt-3 text-sm"><b>Vital signs:</b> {p.vitals.map((o) => `${o.label} ${val(o)} (${fmt(o.date)})`).join(" · ")}</p>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><Pill size={18} /> Medication history</span>}>
          <p className="mb-2 text-xs text-muted">{activeMeds.length} active of {p.medications.length} on record. Shown as written in the record; FEMORA does not give medication advice.</p>
          <ul className="space-y-2 text-sm">{p.medications.map((m) => (
            <li key={m.src.id} className="rounded-f-sm border border-line p-2"><div className="flex flex-wrap items-center gap-2"><b>{m.label}</b><Badge tone={m.status === "active" ? "good" : "neutral"}>{m.status ?? "status not recorded"}</Badge><Badge>{m.kind === "MedicationStatement" ? "reported" : "prescribed"}</Badge></div>
              {m.dosage && <div className="text-muted">“{m.dosage}”</div>}<div className="text-xs text-muted">{fmt(m.authored)} · <SrcTag src={m.src} /></div></li>))}
          </ul>
          {!p.medications.length && <p className="text-sm text-muted">No medications in the records retrieved.</p>}
        </Card>
        <Card title={<span className="flex items-center gap-2"><AlertTriangle size={18} /> Diagnoses and allergies</span>}>
          <h4 className="text-sm font-semibold">Conditions</h4>
          <ul className="mt-1 space-y-1 text-sm">{p.conditions.map((c) => <li key={c.src.id} className="flex flex-wrap items-center gap-2"><span>{c.label}</span><Badge tone={c.clinical_status.toLowerCase() === "active" ? "primary" : "neutral"}>{c.clinical_status || "status not recorded"}</Badge><span className="text-xs text-muted">{fmt(c.onset || c.recorded)}</span><SrcTag src={c.src} /></li>)}</ul>
          {!p.conditions.length && <p className="text-sm text-muted">No conditions in the records retrieved.</p>}
          <h4 className="mt-3 text-sm font-semibold">Allergies</h4>
          <ul className="mt-1 space-y-1 text-sm">{p.allergies.map((a) => <li key={a.src.id} className="flex flex-wrap items-center gap-2"><span>{a.label}</span>{a.reactions.length > 0 && <span className="text-muted">({a.reactions.join(", ")})</span>}<Badge>{a.clinical_status || "status not recorded"}</Badge><SrcTag src={a.src} /></li>)}</ul>
          {!p.allergies.length && <p className="text-sm text-muted">No allergies in the records retrieved (that is not the same as no allergies).</p>}
          {(p.procedures.length > 0 || p.reports.length > 0) && <>
            <h4 className="mt-3 text-sm font-semibold">Procedures and reports</h4>
            <ul className="mt-1 space-y-1 text-sm">
              {p.procedures.map((x) => <li key={"p" + x.src.id}>{x.label} <span className="text-xs text-muted">{fmt(x.date)}</span> <SrcTag src={x.src} /></li>)}
              {p.reports.map((x) => <li key={"r" + x.src.id}>{x.label} <span className="text-xs text-muted">{fmt(x.date)}</span>{x.conclusion ? <div className="text-muted">“{x.conclusion}”</div> : null} <SrcTag src={x.src} /></li>)}
            </ul>
          </>}
        </Card>
      </div>

      <Card title={<span className="flex items-center gap-2"><Clock size={18} /> Health timeline</span>}>
        <ol className="relative space-y-2 border-l border-line pl-4 text-sm">{p.timeline.slice(0, 40).map((t, i) => (
          <li key={i}><span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-accent" aria-hidden /><span className="text-muted">{fmt(t.date)}</span> · <Badge>{t.kind}</Badge> {t.label} <SrcTag src={t.src} /></li>))}
        </ol>
      </Card>

      <AskMuse profile={p} />

      <Card title={<span className="flex items-center gap-2"><ShieldCheck size={18} /> Record provenance and source</span>}>
        <p className="text-sm">Source: <b>{p.source.label}</b>{p.source.fhir_base && <> · FHIR base <span className="font-mono text-xs">{p.source.fhir_base}</span></>}. Retrieved {new Date(p.retrieved_at).toLocaleString()}. Every item above shows the FHIR resource it came from; hover it for the source's last-updated time.</p>
        {p.granted_scope && <p className="mt-1 text-xs text-muted">Scopes granted by Epic: <span className="font-mono">{p.granted_scope}</span></p>}
        <table className="mt-3 w-full text-left text-sm"><thead className="text-muted"><tr><th>Resource</th><th>Status</th><th>Items</th><th>Pages</th></tr></thead>
          <tbody>{Object.entries(p.coverage).map(([k, c]) => <tr key={k} className="border-t border-line"><td className="py-1">{k}</td><td><Badge tone={c.status === "ok" ? "good" : c.status === "empty" ? "neutral" : "warn"}>{c.status}</Badge></td><td>{c.count}</td><td>{c.pages}</td></tr>)}</tbody></table>
        {p.missing.length > 0 && <><h4 className="mt-3 text-sm font-semibold">Missing or unavailable</h4><ul className="list-disc pl-5 text-sm text-muted">{p.missing.map((m) => <li key={m}>{m}</li>)}</ul></>}
      </Card>
    </div>
  );
}

type Source = { kind: "none" } | { kind: "sample" } | { kind: "epic"; profile: HealthProfile };

export function RecordsPage() {
  const [tab, setTab] = useState<"sandbox" | "mychart">("sandbox");
  const [source, setSource] = useState<Source>({ kind: "none" });
  const [status, setStatus] = useState<EpicStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const backend = epicBackendConfigured();
  const [user, setUser] = useState<GoogleUser | null>(() => backend ? currentUser() : null);
  const [cb, setCb] = useState<EpicCallback | null>(() => backend ? pendingCallback() : null);
  const signInEl = useRef<HTMLDivElement>(null);

  useEffect(() => backend ? onSignInChange(() => setUser(currentUser())) : undefined, [backend]);
  useEffect(() => {
    if (!backend) return;
    epicStatus().then(setStatus).catch(() => setStatus(null));
  }, [backend]);
  useEffect(() => {
    if (backend && !user && signInEl.current) renderSignInButton(signInEl.current).catch((e: Error) => setMsg({ tone: "warn", text: e.message }));
  }, [backend, user, status]);
  // After Epic: finish with the signed-in person (sign in first if this tab has no Google session), then fetch.
  useEffect(() => {
    if (!backend || !user) return;
    (async () => {
      try {
        if (cb?.error) { setMsg({ tone: "warn", text: CALLBACK_MESSAGES[cb.error] ?? "The Epic sign-in did not complete." }); setCb(null); return; }
        if (cb?.code) { setBusy("Finishing the Epic sign-in…"); setCb(null); await finishConnect(cb); }
        if (hasEpicSession()) { setBusy("Retrieving synthetic records from Epic's sandbox…"); setSource({ kind: "epic", profile: await fetchProfile() }); }
      } catch (e) { setMsg({ tone: "warn", text: (e as EpicApiError).message }); }
      finally { setBusy(null); }
    })();
  }, [backend, user, cb]);

  const liveBlocked = !backend ? "This public site isn't connected to the FEMORA server (connecting it is a reviewed change awaiting approval)."
    : !status ? "Checking the FEMORA server…" : !status.enabled ? "The Epic connector is not enabled on this server."
    : !status.ready ? `Waiting for setup: ${status.problems.join("; ")}.` : !status.switched_on ? "The Epic connector is switched off by an operator."
    : !user ? "Sign in with Google (an account on the demonstration list) to connect." : null;

  async function connect() {
    setMsg(null); setBusy("Opening Epic's sandbox sign-in…");
    try { window.location.assign(await startConnect()); } catch (e) { setBusy(null); setMsg({ tone: "warn", text: (e as EpicApiError).message }); }
  }
  async function refresh() {
    setBusy("Refreshing from Epic's sandbox…");
    try { setSource({ kind: "epic", profile: await fetchProfile() }); } catch (e) { setMsg({ tone: "warn", text: (e as EpicApiError).message }); if (!hasEpicSession()) setSource({ kind: "none" }); }
    finally { setBusy(null); }
  }
  async function revoke() {
    const text = await disconnect();
    setSource({ kind: "none" }); setMsg({ tone: "good", text });
  }
  const profile = useMemo(() => source.kind === "epic" ? source.profile : source.kind === "sample" ? SAMPLE : null, [source]);

  return (
    <div className="space-y-4">
      <PageHeader title="My Health Records" status="demonstrated"
        sub="Connect a health record through Epic (SMART on FHIR R4), read it in plain language, and ask Muse about it with every fact traced to its source." />
      <div role="tablist" aria-label="Record connection type" className="flex flex-wrap gap-2">
        <button role="tab" aria-selected={tab === "sandbox"} onClick={() => setTab("sandbox")} className={`rounded-full border px-4 py-2 text-sm ${tab === "sandbox" ? "border-accent bg-accent/10 font-semibold" : "border-line"}`}><FlaskConical size={15} className="mr-1 inline" />Epic sandbox demonstration (synthetic)</button>
        <button role="tab" aria-selected={tab === "mychart"} onClick={() => setTab("mychart")} className={`rounded-full border px-4 py-2 text-sm ${tab === "mychart" ? "border-accent bg-accent/10 font-semibold" : "border-line"}`}><Lock size={15} className="mr-1 inline" />Real MyChart connection</button>
      </div>

      {tab === "mychart" && (
        <Card title="Real MyChart connection — disabled">
          <p className="text-sm">Connecting a real MyChart account is <b>not available</b>. It stays disabled until all of these are in place:</p>
          <ul className="mt-2 list-disc pl-5 text-sm">
            <li>Epic production client approval for FEMORA and each health system's activation.</li>
            <li>Production security, privacy and legal review (HIPAA, consent, retention and deletion policy).</li>
            <li>Approved production credentials held only in Google Secret Manager.</li>
            <li>Explicit approval from the FEMORA owner to process real health records.</li>
          </ul>
          <Button className="mt-3" disabled aria-disabled>Connect MyChart (disabled)</Button>
        </Card>
      )}

      {tab === "sandbox" && <>
        <Notice tone="warn"><b>Demonstration with synthetic data only.</b> Everything here is test data: Epic's sandbox test patients or FEMORA's own synthetic sample. None of it is a real person's health record. Do not enter real MyChart credentials.</Notice>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {busy && <div role="status" className="flex items-center gap-2 text-sm"><span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent" />{busy}</div>}

        {!profile && (
          <div className="grid gap-4 md:grid-cols-2">
            <Card title={<span className="flex items-center gap-2"><Link2 size={18} /> Live Epic sandbox</span>}>
              <p className="text-sm">Sign in at Epic's official developer sandbox as one of Epic's published synthetic MyChart test patients. FEMORA's server exchanges the authorisation code (PKCE), reads the records read-only, and keeps the access token on the server, never in your browser.</p>
              <dl className="mt-2 text-sm"><dt className="text-muted">Connection status</dt><dd className="font-medium">{liveBlocked ?? "Ready to connect"}</dd></dl>
              {backend && status?.available && (user
                ? <p className="mt-2 text-xs text-muted">Signed in as {user.email} · <button className="underline" onClick={signOut}>Sign out</button></p>
                : <div className="mt-3" ref={signInEl} aria-label="Sign in with Google" />)}
              {cb?.code && !user && <p className="mt-2 text-sm">Epic sign-in received. Sign in with Google again to finish connecting.</p>}
              {!liveBlocked && <>
                <p className="mt-2 text-xs text-muted">At Epic, sign in as one of the synthetic test patients listed in <a className="underline" href="https://fhir.epic.com/Documentation?docId=testpatients" target="_blank" rel="noreferrer noopener">Epic's sandbox documentation</a>. FEMORA never sees the Epic password.</p>
                <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
                  <span>I understand this uses Epic's sandbox with synthetic test patients only, FEMORA reads {status?.resources.length ?? 10} record types read-only, and the connection is erased after at most an hour or when I disconnect.</span></label>
              </>}
              <Button className="mt-3" variant="primary" disabled={!!liveBlocked || !agreed || !!busy} onClick={connect}>Connect to Epic</Button>
            </Card>
            <Card title={<span className="flex items-center gap-2"><Database size={18} /> Synthetic sample (works everywhere)</span>}>
              <p className="text-sm">Explore the same experience with FEMORA's own synthetic record: a made-up 48-year-old with thyroid, iron and hormone results over three years. It is processed by the same normaliser as Epic data and never leaves this page.</p>
              <Button className="mt-3" onClick={() => { setMsg(null); setSource({ kind: "sample" }); }}>View synthetic sample</Button>
            </Card>
          </div>
        )}

        {profile && <>
          <div className="flex flex-wrap items-center gap-2 rounded-f border border-line bg-surface p-3 text-sm">
            <Badge tone="warn">SYNTHETIC</Badge>
            <Badge tone={source.kind === "epic" ? "good" : "neutral"}>{source.kind === "epic" ? "Connected: Epic sandbox" : "Offline synthetic sample"}</Badge>
            <span className="text-muted">{profile.source.label}</span>
            <span className="ml-auto flex gap-2">
              {source.kind === "epic" && <Button size="sm" onClick={refresh} disabled={!!busy}><RefreshCw size={14} className="mr-1 inline" />Refresh</Button>}
              {source.kind === "epic"
                ? <Button size="sm" variant="secondary" onClick={revoke}><Unplug size={14} className="mr-1 inline" />Disconnect and erase</Button>
                : <Button size="sm" onClick={() => setSource({ kind: "none" })}>Close sample</Button>}
            </span>
          </div>
          <Profile p={profile} />
        </>}
      </>}
    </div>
  );
}
