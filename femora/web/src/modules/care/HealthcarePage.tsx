import { useMemo, useState } from "react";
import { CalendarPlus, Check, Download, ExternalLink, Pencil, Plus, Printer, Stethoscope, Trash2, Undo2, X } from "lucide-react";
import { useApp } from "../../lib/app-state";
import { usePersistent } from "../../lib/usePersistent";
import { uid } from "../../lib/storage";
import { Badge, Button, Card, Field, Notice, PageHeader, inputCls } from "../../components/ui";
import { useReminders } from "../reminders/useReminders";
import { checkupState } from "../reminders/logic";
import { CLINICIAN_TYPES, DIRECTORIES_CHECKED, DIRECTORY_COUNTRIES, appointmentICS, daysAway, directoriesFor, guessCountry, sortAppointments,
  suggestedQuestions, validAppointment, visitSummary, ymd, type Appointment } from "./logic";

const blank = () => ({ date: "", time: "", clinician: CLINICIAN_TYPES[0], name: "", place: "", reason: "" });

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

export function HealthcarePage() {
  const app = useApp();
  const { meds, checkups } = useReminders();
  const [appts, setAppts] = usePersistent<Appointment[]>(`appointments:${app.profile.id}`, () => []);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const guessed = guessCountry(app.profile.country, app.location?.city || app.profile.city);
  const [picked, setCountry] = useState<string | null>(null);
  const country = picked ?? guessed;
  const { upcoming, past } = sortAppointments(appts);
  const current = appts.find((a) => a.id === selected) ?? upcoming[0];
  const suggestions = useMemo(() => suggestedQuestions(app.symptoms, meds).filter((s) => !current?.questions.includes(s)), [app.symptoms, meds, current]);
  const summary = visitSummary({ name: app.profile.name, appointment: current, meds, symptoms: app.symptoms, checkups });
  const due = checkups.filter((c) => !c.done && ["overdue", "soon"].includes(checkupState(c)));

  const update = (id: string, f: (a: Appointment) => Appointment) => setAppts((l) => l.map((a) => (a.id === id ? f(a) : a)));
  function save() {
    const v = { ...form, time: form.time || undefined };
    if (!validAppointment(v)) { setError("Please choose a valid date (and time, if you add one)."); return; }
    setError("");
    const clean = { date: v.date, time: v.time, clinician: v.clinician, name: form.name.trim() || undefined, place: form.place.trim() || undefined, reason: form.reason.trim() || undefined };
    if (editing) update(editing, (a) => ({ ...a, ...clean }));
    else { const a: Appointment = { id: uid(), questions: [], ...clean }; setAppts((l) => [...l, a]); setSelected(a.id); }
    setForm(blank()); setEditing(null);
  }
  function edit(a: Appointment) {
    setEditing(a.id);
    setForm({ date: a.date, time: a.time ?? "", clinician: a.clinician, name: a.name ?? "", place: a.place ?? "", reason: a.reason ?? "" });
  }
  function addQuestion(text: string) {
    const t = text.trim();
    if (!t || !current) return;
    update(current.id, (a) => (a.questions.includes(t) ? a : { ...a, questions: [...a.questions, t] }));
    setQ("");
  }
  function printSummary() {
    const w = window.open("", "_blank", "noopener=no");
    if (!w) { download("visit-summary.txt", summary, "text/plain"); return; }
    const safe = summary.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
    w.document.write(`<!doctype html><title>Visit summary</title><pre style="font:13px/1.5 system-ui,sans-serif;white-space:pre-wrap;max-width:720px;margin:32px auto">${safe}</pre>`);
    w.document.close(); w.focus(); w.print();
  }

  return (
    <div>
      <PageHeader title="Healthcare" status="demonstrated"
        sub="Plan appointments, gather the questions you want to ask, and take a clear summary of what you've recorded. Stored only in this browser; Muse never contacts a clinician for you." />

      <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
        <div className="flex flex-col gap-5">
          <Card title={<span className="flex items-center gap-2"><Stethoscope size={18} className="text-primary" /> Appointments</span>}>
            {upcoming.length === 0 && <p className="text-sm text-muted">No upcoming appointments. Add one below.</p>}
            <ul className="divide-y divide-line">
              {upcoming.map((a) => {
                const d = daysAway(a.date);
                return (
                  <li key={a.id} className={`flex flex-wrap items-center gap-2 py-2.5 ${current?.id === a.id ? "font-medium" : ""}`}>
                    <button className="flex-1 text-left" onClick={() => setSelected(a.id)} aria-pressed={current?.id === a.id}>
                      <span className="block">{a.clinician}{a.name ? ` · ${a.name}` : ""}</span>
                      <span className="text-sm text-muted">{new Date(a.date + "T12:00").toLocaleDateString()}{a.time ? ` at ${a.time}` : ""}{a.place ? ` · ${a.place}` : ""} · {a.questions.length} question{a.questions.length === 1 ? "" : "s"}</span>
                    </button>
                    <Badge tone={d <= 2 ? "warn" : "neutral"}>{d === 0 ? "Today" : d === 1 ? "Tomorrow" : `In ${d} days`}</Badge>
                    <Button size="sm" variant="ghost" aria-label={`Add ${a.clinician} appointment to calendar`} onClick={() => download(`appointment-${a.date}.ics`, appointmentICS(a), "text/calendar")}><CalendarPlus size={16} /></Button>
                    <Button size="sm" variant="ghost" aria-label={`Edit ${a.clinician} appointment`} onClick={() => edit(a)}><Pencil size={16} /></Button>
                    <Button size="sm" variant="ghost" aria-label={`Mark ${a.clinician} appointment as done`} onClick={() => update(a.id, (x) => ({ ...x, done: true }))}><Check size={16} /></Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete ${a.clinician} appointment`} onClick={() => { if (confirm("Delete this appointment and its questions?")) setAppts((l) => l.filter((x) => x.id !== a.id)); }}><Trash2 size={16} /></Button>
                  </li>);
              })}
            </ul>

            <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save(); }} aria-label={editing ? "Edit appointment" : "Add appointment"}>
              <Field label="Date"><input type="date" className={inputCls} value={form.date} min={editing ? undefined : ymd(new Date())} onChange={(e) => setForm({ ...form, date: e.target.value })} required /></Field>
              <Field label="Time (optional)"><input type="time" className={inputCls} value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></Field>
              <Field label="Who"><select className={inputCls} value={form.clinician} onChange={(e) => setForm({ ...form, clinician: e.target.value })}>{CLINICIAN_TYPES.map((c) => <option key={c}>{c}</option>)}</select></Field>
              <Field label="Clinician's name (optional)"><input className={inputCls} value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Place or video link (optional)"><input className={inputCls} value={form.place} maxLength={120} onChange={(e) => setForm({ ...form, place: e.target.value })} /></Field>
              <Field label="Reason (optional)"><input className={inputCls} value={form.reason} maxLength={200} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
              {error && <p role="alert" className="text-sm text-danger sm:col-span-2">{error}</p>}
              <div className="flex gap-2 sm:col-span-2">
                <Button type="submit" variant="primary"><Plus size={16} /> {editing ? "Save changes" : "Add appointment"}</Button>
                {editing && <Button onClick={() => { setEditing(null); setForm(blank()); }}><X size={16} /> Cancel</Button>}
              </div>
            </form>

            {past.length > 0 && <details className="mt-4"><summary className="cursor-pointer text-sm text-muted">Past and completed ({past.length})</summary>
              <ul className="mt-2 divide-y divide-line text-sm">{past.map((a) => (
                <li key={a.id} className="flex items-center gap-2 py-2"><span className="flex-1">{a.date} · {a.clinician}{a.name ? ` · ${a.name}` : ""}</span>
                  {a.done && <Button size="sm" variant="ghost" aria-label={`Mark ${a.clinician} appointment as not done`} onClick={() => update(a.id, (x) => ({ ...x, done: false }))}><Undo2 size={15} /></Button>}
                  <Button size="sm" variant="ghost" aria-label={`Delete past ${a.clinician} appointment`} onClick={() => setAppts((l) => l.filter((x) => x.id !== a.id))}><Trash2 size={15} /></Button></li>))}</ul>
            </details>}
          </Card>

          <Card title="Questions to ask">
            {!current ? <p className="text-sm text-muted">Add an appointment to start a list of questions for it.</p> : <>
              <p className="mb-2 text-sm text-muted">For: <b>{current.clinician}</b> on {new Date(current.date + "T12:00").toLocaleDateString()}</p>
              {current.questions.length === 0 && <p className="text-sm text-muted">No questions yet.</p>}
              <ol className="list-decimal space-y-1 pl-5">{current.questions.map((x, i) => (
                <li key={x}><span className="flex items-start gap-2"><span className="flex-1">{x}</span>
                  <Button size="sm" variant="ghost" aria-label={`Remove question ${i + 1}`} onClick={() => update(current.id, (a) => ({ ...a, questions: a.questions.filter((y) => y !== x) }))}><X size={15} /></Button></span></li>))}</ol>
              <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); addQuestion(q); }}>
                <label className="flex-1"><span className="sr-only">New question</span><input className={inputCls} value={q} maxLength={300} placeholder="Type a question…" onChange={(e) => setQ(e.target.value)} /></label>
                <Button type="submit" disabled={!q.trim()}><Plus size={16} /> Add</Button>
              </form>
              {suggestions.length > 0 && <div className="mt-3"><p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Suggestions from what you've logged</p>
                <div className="flex flex-wrap gap-2">{suggestions.slice(0, 6).map((s) => <button key={s} type="button" className="rounded-full border border-line px-3 py-1 text-left text-sm hover:bg-surface-2" onClick={() => addQuestion(s)}>+ {s}</button>)}</div></div>}
            </>}
          </Card>
        </div>

        <div className="flex flex-col gap-5">
          <Card title="Visit summary" actions={<div className="flex gap-2">
            <Button size="sm" onClick={() => download(`visit-summary-${current?.date ?? ymd(new Date())}.txt`, summary, "text/plain")}><Download size={15} /> Download</Button>
            <Button size="sm" onClick={printSummary}><Printer size={15} /> Print or save as PDF</Button></div>}>
            <p className="mb-2 text-sm text-muted">Built from your symptom log, medicines and check-ups{current ? " and this appointment's questions" : ""}. Review it before sharing.</p>
            <pre tabIndex={0} aria-label="Visit summary preview" className="max-h-96 overflow-auto whitespace-pre-wrap rounded-f-sm bg-surface-2 p-3 text-xs leading-relaxed">{summary}</pre>
          </Card>

          {due.length > 0 && <Card title="Check-ups due"><ul className="space-y-1 text-sm">{due.map((c) => <li key={c.id}>{c.kind}{c.next ? `: ${c.next}` : ""} <Badge tone={checkupState(c) === "overdue" ? "danger" : "warn"}>{checkupState(c)}</Badge></li>)}</ul>
            <p className="mt-2 text-xs text-muted">Manage these in Health planner.</p></Card>}

          <Card title="Find care">
            <Field label="Country"><select className={inputCls} value={country} onChange={(e) => setCountry(e.target.value)}>{DIRECTORY_COUNTRIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <ul className="mt-3 space-y-2 text-sm">{directoriesFor(country).map((d) => (
              <li key={d.url}><a className="inline-flex items-start gap-1 text-primary underline-offset-2 hover:underline" href={d.url} target="_blank" rel="noopener noreferrer">{d.title}<ExternalLink size={13} className="mt-1 shrink-0" /></a>
                <span className="block text-xs text-muted">{d.organization}{d.region ? ` · ${d.region}` : ""}</span></li>))}</ul>
            <Notice tone="neutral">Official directories only, checked {DIRECTORIES_CHECKED}. FEMORA doesn't list or recommend individual clinicians. In an emergency, call your local emergency number.</Notice>
          </Card>
        </div>
      </div>
    </div>
  );
}
