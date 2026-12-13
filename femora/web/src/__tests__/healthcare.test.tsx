import { describe, expect, it, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AppStateProvider, type Symptom } from "../lib/app-state";
import { AppRoutes } from "../App";
import { appointmentICS, daysAway, DIRECTORIES, directoriesFor, guessCountry, sortAppointments, suggestedQuestions, validAppointment, visitSummary, type Appointment } from "../modules/care/logic";
import type { Medication } from "../modules/reminders/logic";

const NOW = new Date("2026-12-12T10:00:00");
const sym = (name: string, daysAgo: number, impact = 1): Symptom => ({ id: name + daysAgo, profileId: "bea", name, severity: 2, at: NOW.getTime() - daysAgo * 86400000, source: "form", impact: impact as 0 });
const med = (name: string): Medication => ({ id: name, profileId: "bea", name, dose: "as prescribed", frequency: "Once daily", times: ["08:00"], log: {} });
const appt = (p: Partial<Appointment>): Appointment => ({ id: "a1", date: "2026-12-20", clinician: "Family doctor / GP", questions: [], ...p });

describe("healthcare logic", () => {
  it("sorts upcoming soonest first and moves done or past ones away", () => {
    const { upcoming, past } = sortAppointments([appt({ id: "b", date: "2027-01-05" }), appt({ id: "a", date: "2026-12-20", time: "09:30" }), appt({ id: "c", date: "2026-11-01" }), appt({ id: "d", date: "2026-12-30", done: true })], NOW);
    expect(upcoming.map((x) => x.id)).toEqual(["a", "b"]);
    expect(past.map((x) => x.id)).toEqual(["d", "c"]);
  });
  it("counts days without time-zone slips", () => { expect(daysAway("2026-12-13", NOW)).toBe(1); expect(daysAway("2026-12-12", NOW)).toBe(0); });
  it("validates dates and times", () => {
    expect(validAppointment({ date: "2026-12-20", clinician: "GP" })).toBe(true);
    expect(validAppointment({ date: "", clinician: "GP" })).toBe(false);
    expect(validAppointment({ date: "2026-12-20", clinician: "GP", time: "25:00" })).toBe(false);
  });
  it("suggests questions from her own logs, never advice or doses", () => {
    const qs = suggestedQuestions([sym("Hot flash", 2, 3), sym("Hot flash", 5), sym("Brain fog", 10)], [med("Levothyroxine")], NOW.getTime());
    expect(qs[0]).toMatch(/hot flash 2 times in the last 3 months/);
    expect(qs.some((q) => /Levothyroxine still right for me/.test(q))).toBe(true);
    expect(qs.some((q) => /affecting my daily life/.test(q))).toBe(true);
    expect(qs.every((q) => q.endsWith("?"))).toBe(true);
    expect(qs.join(" ")).not.toMatch(/\d+\s*mg|you should take|increase|decrease/i);
  });
  it("writes a summary with only what she recorded", () => {
    const s = visitSummary({ name: "Bea", appointment: appt({ reason: "Night sweats", questions: ["Could this be perimenopause?"] }), meds: [med("Vitamin D")], symptoms: [sym("Night sweats", 3)], checkups: [], now: NOW.getTime() });
    expect(s).toMatch(/Visit summary for Bea/);
    expect(s).toMatch(/1\. Could this be perimenopause\?/);
    expect(s).toMatch(/Night sweats: 1 entry/);
    expect(s).toMatch(/Vitamin D: as prescribed/);
    expect(s).toMatch(/Not a clinical record/);
  });
  it("makes a valid calendar file", () => {
    const ics = appointmentICS(appt({ time: "09:30", place: "Clinic, Room 2", questions: ["Q1"] }), NOW);
    expect(ics).toMatch(/DTSTART:20261220T093000\r\nDTEND:20261220T103000/);
    expect(ics).toMatch(/LOCATION:Clinic\\, Room 2/);
    expect(appointmentICS(appt({}), NOW)).toMatch(/DTSTART;VALUE=DATE:20261220/);
  });
  it("lists only official https directories and guesses Canada for Toronto", () => {
    expect(DIRECTORIES.every((d) => d.url.startsWith("https://"))).toBe(true);
    expect(guessCountry("United States", "Toronto")).toBe("Canada");
    expect(guessCountry("United Kingdom")).toBe("United Kingdom");
    expect(directoriesFor("Canada").some((d) => /ontario\.ca/.test(d.url))).toBe(true);
  });
});

describe("healthcare page", () => {
  beforeEach(() => localStorage.setItem("femora:v1:locations", JSON.stringify({ bea: { region: "North America", city: "Toronto" } })));
  it("adds, edits, questions, completes and deletes an appointment, and builds the summary", async () => {
    const u = userEvent.setup();
    render(<AppStateProvider><MemoryRouter initialEntries={["/app/care"]}><AppRoutes /></MemoryRouter></AppStateProvider>);
    await screen.findByRole("heading", { level: 1, name: "Healthcare" }, { timeout: 3000 });
    const form = screen.getByRole("form", { name: "Add appointment" });
    const future = new Date(Date.now() + 5 * 86400000); const d = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, "0")}-${String(future.getDate()).padStart(2, "0")}`;
    await u.type(within(form).getByLabelText("Date"), d);
    await u.selectOptions(within(form).getByLabelText("Who"), "Menopause specialist");
    await u.type(within(form).getByLabelText("Reason (optional)"), "Night sweats");
    await u.click(within(form).getByRole("button", { name: /Add appointment/ }));
    expect(await screen.findByText("In 5 days")).toBeInTheDocument();
    // edit
    await u.click(screen.getByRole("button", { name: "Edit Menopause specialist appointment" }));
    const edit = screen.getByRole("form", { name: "Edit appointment" });
    await u.type(within(edit).getByLabelText("Clinician's name (optional)"), "Dr Example");
    await u.click(within(edit).getByRole("button", { name: /Save changes/ }));
    expect(await screen.findByText(/Menopause specialist · Dr Example/)).toBeInTheDocument();
    // questions
    await u.type(screen.getByLabelText("New question"), "Is HRT an option for me?");
    await u.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(screen.getByLabelText("Visit summary preview")).toHaveTextContent("1. Is HRT an option for me?");
    expect(screen.getByLabelText("Visit summary preview")).toHaveTextContent("Reason: Night sweats");
    // directories default to Canada for Toronto
    expect(screen.getByRole("link", { name: /Find a family doctor or nurse practitioner/ })).toHaveAttribute("href", "https://www.ontario.ca/page/find-family-doctor-or-nurse-practitioner");
    // done, then delete from past
    await u.click(screen.getByRole("button", { name: "Mark Menopause specialist appointment as done" }));
    expect(screen.getByText(/No upcoming appointments/)).toBeInTheDocument();
    await u.click(screen.getByText(/Past and completed \(1\)/));
    await u.click(screen.getByRole("button", { name: "Delete past Menopause specialist appointment" }));
    expect(screen.queryByText(/Past and completed/)).toBeNull();
  });
  it("rejects an appointment without a date", async () => {
    const u = userEvent.setup();
    render(<AppStateProvider><MemoryRouter initialEntries={["/app/care"]}><AppRoutes /></MemoryRouter></AppStateProvider>);
    const form = await screen.findByRole("form", { name: "Add appointment" }, { timeout: 3000 });
    form.setAttribute("novalidate", "");
    await u.click(within(form).getByRole("button", { name: /Add appointment/ }));
    expect(screen.getByRole("alert")).toHaveTextContent(/valid date/);
  });
});
