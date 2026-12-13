// My Health Records: deterministic record facts, provenance, safety, and network behaviour with and without a backend.
// fetch is mocked; nothing reaches Epic, the FEMORA server or a local model.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import sample from "../modules/records/sampleProfile.json";
import type { HealthProfile } from "../modules/records/types";
import { isProfile } from "../modules/records/types";

vi.setConfig({ testTimeout: 20_000 });
const P = sample as unknown as HealthProfile;
const NOW = new Date("2026-12-08T12:00:00Z");
const URL_ = "https://femora-api-staging-191446371903.northamerica-northeast1.run.app";

describe("record facts (deterministic, cited)", () => {
  it("the sample is a valid, synthetic profile", () => {
    expect(isProfile(P)).toBe(true);
    expect(P.source.synthetic).toBe(true);
    expect(P.patient.display_name).toMatch(/not a real person/);
  });

  it("thyroid: a trend plus each TSH result, every fact citing its FHIR resource", async () => {
    const { answerFromRecords } = await import("../modules/records/facts");
    const a = answerFromRecords(P, "How has my thyroid changed?", NOW);
    expect(a.kind).toBe("facts");
    expect(a.facts[0].text).toBe("TSH over time, mIU/L: 5.8 (14 Mar 2024) → 3.1 (20 Sept 2024) → 2.4 (11 Jun 2025) → 4.6 (6 May 2026).");
    expect(a.facts[0].trend!.map((x) => x.id)).toEqual(["obs-1", "obs-2", "obs-3", "obs-4"]);
    const latest = a.facts.find((f) => f.src.id === "obs-4" && !f.trend)!;
    expect(latest.text).toBe("TSH: 4.6 mIU/L on 6 May 2026; lab range 0.4–4 mIU/L; above the lab's range.");
    expect(a.facts.find((f) => f.src.id === "obs-1" && !f.trend)!.text).toContain("marked high by the lab");
    expect(a.facts.some((f) => f.text.startsWith("Medication on record: Levothyroxine 75 mcg tablet"))).toBe(true);
    expect(a.facts.some((f) => f.text.startsWith("Condition on record: Hypothyroidism"))).toBe(true);
    for (const f of a.facts) { expect(f.src.resource).toMatch(/^[A-Z]/); expect(f.src.id).toBeTruthy(); }
    expect(a.missing).toContain("Some results are more than 12 months old and may not reflect the present.");
  });

  it("never invents a flag when the record has no numeric range", async () => {
    const { answerFromRecords } = await import("../modules/records/facts");
    const a = answerFromRecords(P, "Any hormone results? FSH?", NOW);
    const fsh = a.facts.find((f) => f.text.startsWith("FSH:"))!;
    expect(fsh.text).toContain('lab note: "Varies with cycle phase and menopausal status"');
    expect(fsh.text).toContain("not flagged");
  });

  it("every number in an answer exists in the record", async () => {
    const { answerFromRecords } = await import("../modules/records/facts");
    const recordNumbers = new Set(JSON.stringify(P).match(/\d+(\.\d+)?/g));
    for (const q of ["thyroid", "iron", "hormones", "cholesterol", "weight", "medications", "allergies", "summarise my records"]) {
      for (const f of answerFromRecords(P, q, NOW).facts) {
        const nums = f.text.replace(/\d{1,2} [A-Z][a-z]{2,4} \d{4}/g, "").match(/\d+(\.\d+)?/g) ?? [];
        for (const n of nums) expect(recordNumbers.has(n), `${n} in "${f.text}"`).toBe(true);
      }
    }
  });

  it("safety rules override record answers", async () => {
    const { answerFromRecords } = await import("../modules/records/facts");
    const a = answerFromRecords(P, "I have crushing chest pain right now, what do my records say?", NOW);
    expect(a.kind).toBe("safety");
    expect(a.facts).toHaveLength(0);
  });

  it("reports missing data instead of guessing", async () => {
    const { answerFromRecords } = await import("../modules/records/facts");
    const empty = { ...P, labs: [], lab_trends: [], allergies: [], coverage: { ...P.coverage, AllergyIntolerance: { status: "forbidden", count: 0, pages: 1, notes: [] } } } as HealthProfile;
    expect(answerFromRecords(empty, "iron levels", NOW).missing).toContain("No iron and blood count test results in the records retrieved.");
    const al = answerFromRecords(empty, "allergies", NOW);
    expect(al.missing.join(" ")).toMatch(/not the same as having no allergies/);
    expect(al.missing.join(" ")).toMatch(/AllergyIntolerance records could not be retrieved \(forbidden\)/);
  });
});

let calls: { url: string; init: RequestInit }[] = [];
const realFetch = globalThis.fetch;
function stubFetch(handler: (url: string, init: RequestInit) => unknown = () => null) {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); calls.push({ url, init });
    const b = handler(url, init);
    return b ? new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
}
async function page() {
  const { AppStateProvider } = await import("../lib/app-state");
  const { AppRoutes } = await import("../App");
  return render(<AppStateProvider><MemoryRouter initialEntries={["/app/records"]}><AppRoutes /></MemoryRouter></AppStateProvider>);
}
beforeEach(() => { vi.resetModules(); sessionStorage.clear(); stubFetch(); });
afterEach(() => { vi.unstubAllEnvs(); globalThis.fetch = realFetch; });

describe("public build (no backend URL)", () => {
  it("shows the synthetic sample, answers from it, and makes no network request at all", async () => {
    const u = userEvent.setup();
    await page();
    expect(await screen.findByRole("heading", { name: "My Health Records" })).toBeInTheDocument();
    expect(screen.getByText(/isn't connected to the FEMORA server/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect to Epic" })).toBeDisabled();
    await u.click(screen.getByRole("button", { name: "View synthetic sample" }));
    expect(screen.getByText("SYNTHETIC")).toBeInTheDocument();
    expect(screen.getAllByText(/Ava Synthetic/).length).toBeGreaterThan(0);
    await u.click(screen.getByRole("button", { name: "How has my thyroid changed?" }));
    const fromRecord = screen.getByRole("region", { name: "From the record" });
    expect(within(fromRecord).getByText(/TSH over time/)).toBeInTheDocument();
    expect(within(fromRecord).getAllByText("Observation/obs-4").length).toBeGreaterThan(0);
    expect(screen.getByRole("region", { name: "AI explanation" })).toHaveTextContent("pending");
    expect(screen.getByRole("region", { name: "AI explanation" })).toHaveTextContent("Nothing was generated");
    expect(calls).toHaveLength(0);                     // no backend, no Epic, no local Ollama
  });

  it("real MyChart is clearly disabled", async () => {
    const u = userEvent.setup();
    await page();
    await u.click(await screen.findByRole("tab", { name: /Real MyChart/ }));
    expect(screen.getByRole("button", { name: "Connect MyChart (disabled)" })).toBeDisabled();
  });
});

const b64u = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fakeIdToken = (email = "alice@example.test") => `${b64u({ alg: "RS256" })}.${b64u({ email, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const hdr = (init: RequestInit, k: string) => new Headers(init.headers).get(k);

describe("staging build (backend + Google sign-in configured)", () => {
  beforeEach(() => { vi.stubEnv("VITE_MUSE_BACKEND_URL", URL_); vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "test-web-client.apps.googleusercontent.com"); });
  afterEach(() => { delete (window as { google?: unknown }).google; });
  const STATUS = { enabled: true, ready: true, switched_on: true, available: true, problems: [], synthetic_only: true, production_mychart: "disabled",
    resources: ["Patient", "Observation"], scope: "openid", redirect_uri: "https://florina787.github.io/Bea/epic-callback.html", session_ttl_s: 3600 };
  const signIn = (email?: string) => sessionStorage.setItem("femora.google.idtoken", fakeIdToken(email));

  it("not configured: explains what is missing, Connect stays disabled", async () => {
    stubFetch((u) => u.endsWith("/v1/epic/status") ? { ...STATUS, ready: false, available: false, problems: ["Epic non-production client ID not configured"] } : null);
    await page();
    expect(await screen.findByText(/Waiting for setup: Epic non-production client ID not configured/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect to Epic" })).toBeDisabled();
  });

  it("switched off by the operator: says so, Connect disabled", async () => {
    stubFetch((u) => u.endsWith("/v1/epic/status") ? { ...STATUS, switched_on: false, available: false } : null);
    await page();
    expect(await screen.findByText("The Epic connector is switched off by an operator.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect to Epic" })).toBeDisabled();
  });

  it("signed out: Google's sign-in button is shown and nothing personal is requested", async () => {
    const renderButton = vi.fn();
    (window as { google?: unknown }).google = { accounts: { id: { initialize: vi.fn(), renderButton, disableAutoSelect: vi.fn() } } };
    stubFetch((u) => u.endsWith("/v1/epic/status") ? STATUS : null);
    await page();
    expect(await screen.findByText(/Sign in with Google \(an account on the demonstration list\)/)).toBeInTheDocument();
    await waitFor(() => expect(renderButton).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Connect to Epic" })).toBeDisabled();
    expect(calls.map((c) => c.url)).toEqual([`${URL_}/v1/epic/status`]);
  });

  it("connect requires sign-in and consent, sends the ID token, and only navigates to Epic's own host", async () => {
    const u = userEvent.setup();
    signIn();
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign, hash: "", pathname: "/app/records", search: "" } as Location);
    stubFetch((url) => url.endsWith("/v1/epic/status") ? STATUS
      : url.endsWith("/v1/epic/connect") ? { authorize_url: "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize?x=1", pending_id: "p".repeat(43), pkce: true } : null);
    await page();
    const btn = await screen.findByRole("button", { name: "Connect to Epic" });
    await waitFor(() => expect(screen.getByText("Ready to connect")).toBeInTheDocument());
    expect(screen.getByText(/Signed in as alice@example.test/)).toBeInTheDocument();
    expect(btn).toBeDisabled();
    await u.click(screen.getByRole("checkbox"));
    await u.click(btn);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize?x=1"));
    const post = calls.find((c) => c.url.endsWith("/v1/epic/connect"))!;
    expect(JSON.parse(String(post.init.body))).toEqual({ consent: { version: "epic-sandbox-2026-12", sandbox_synthetic_only: true, read_only_resources: true } });
    expect(hdr(post.init, "Authorization")).toMatch(/^Bearer ey/);
    expect(post.init.credentials).toBe("omit");
    expect(post.init.referrerPolicy).toBe("no-referrer");
    expect(sessionStorage.getItem("femora.epic.pending")).toBe("p".repeat(43));
    vi.restoreAllMocks();
  });

  it("callback: code and state go in the POST body only, the profile renders, disconnect erases", async () => {
    const u = userEvent.setup();
    signIn();
    sessionStorage.setItem("femora.epic.pending", "p".repeat(43));
    sessionStorage.setItem("femora.epic.callback", JSON.stringify({ at: Date.now(), code: "CODE-123", state: "STATE-456" }));
    const epicProfile = { ...P, source: { ...P.source, kind: "epic-sandbox", label: "Epic on FHIR developer sandbox (synthetic test patient)" } };
    stubFetch((url, init) => url.endsWith("/v1/epic/status") ? STATUS
      : url.endsWith("/v1/epic/callback") ? { session: "s".repeat(43), expires_at: 0 }
      : url.endsWith("/v1/epic/profile") ? (hdr(init, "X-Femora-Epic-Session") === "s".repeat(43) && hdr(init, "Authorization") ? epicProfile : null)
      : url.endsWith("/v1/epic/disconnect") ? { erased: { connections: 1, pending: 0 }, revoke: "FEMORA has deleted its copy." } : null);
    await page();
    expect(await screen.findByText("Connected: Epic sandbox")).toBeInTheDocument();
    const cb = calls.find((c) => c.url.endsWith("/v1/epic/callback"))!;
    expect(cb.init.method).toBe("POST");
    expect(JSON.parse(String(cb.init.body))).toEqual({ code: "CODE-123", state: "STATE-456", pending_id: "p".repeat(43) });
    for (const c of calls) expect(c.url).not.toMatch(/CODE-123|STATE-456/);
    expect(sessionStorage.getItem("femora.epic.callback")).toBeNull();
    expect(sessionStorage.getItem("femora.epic.pending")).toBeNull();
    await u.click(screen.getByRole("button", { name: /Disconnect and erase/ }));
    expect(await screen.findByText("FEMORA has deleted its copy.")).toBeInTheDocument();
    expect(sessionStorage.getItem("femora.epic.session")).toBeNull();
    expect(hdr(calls.find((c) => c.url.endsWith("/v1/epic/disconnect"))!.init, "Authorization")).toMatch(/^Bearer /);
    for (const c of calls) { expect(c.url.startsWith(URL_)).toBe(true); expect(c.url).not.toMatch(/11434|localhost|127\.0\.0\.1/); }
  });

  it("returning from Epic without a Google session waits for sign-in; nothing is sent yet", async () => {
    (window as { google?: unknown }).google = { accounts: { id: { initialize: vi.fn(), renderButton: vi.fn(), disableAutoSelect: vi.fn() } } };
    sessionStorage.setItem("femora.epic.callback", JSON.stringify({ at: Date.now(), code: "CODE-123", state: "STATE-456" }));
    stubFetch((url) => url.endsWith("/v1/epic/status") ? STATUS : null);
    await page();
    expect(await screen.findByText(/Epic sign-in received. Sign in with Google again to finish/)).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith("/v1/epic/callback"))).toBe(false);
  });

  it("a stale callback (over 10 minutes) is discarded", async () => {
    signIn();
    sessionStorage.setItem("femora.epic.callback", JSON.stringify({ at: Date.now() - 11 * 60_000, code: "OLD", state: "OLD" }));
    stubFetch((url) => url.endsWith("/v1/epic/status") ? STATUS : null);
    await page();
    await waitFor(() => expect(screen.getByText("Ready to connect")).toBeInTheDocument());
    expect(calls.some((c) => c.url.endsWith("/v1/epic/callback"))).toBe(false);
    expect(sessionStorage.getItem("femora.epic.callback")).toBeNull();
  });

  it("an error from Epic's callback is shown, not hidden", async () => {
    signIn();
    sessionStorage.setItem("femora.epic.callback", JSON.stringify({ at: Date.now(), error: "access_denied" }));
    stubFetch((url) => url.endsWith("/v1/epic/status") ? STATUS : null);
    await page();
    expect(await screen.findByText("You chose not to share records. Nothing was retrieved.")).toBeInTheDocument();
  });
});
