// End-to-end (jsdom) checks of the real app with and without a configured staging server. fetch is mocked:
// these tests never reach a real server. Message text is synthetic with a marker that must never leave the browser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// These render the whole app and type into it; shared CI runners are slower than a laptop.
vi.setConfig({ testTimeout: 20_000 });
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const URL_ = "https://femora-api-staging-191446371903.northamerica-northeast1.run.app";
const MARK = "SYNTHETIC-7f3a";
const STATUS = { mode: "on-device", on_device_models: ["Qwen3-4B"], hosted_inference_enabled: false, free_hosted_inference_available: false, monthly_inference_budget_usd: 0, hosted_request_permitted: false, local_fallback_recommended: true, reason: "x" };
const HEALTH = { status: "ok", service: "femora-api", environment: "staging", version: "89ed2e8b0ad6", inference: "on-device", hosted_inference_enabled: false, budget_usd: 0, stores_personal_data: false };

let calls: { url: string; init: RequestInit }[] = [];
const realFetch = globalThis.fetch;
function stubFetch() {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); calls.push({ url, init });
    const body = url.endsWith("/v1/health") ? HEALTH : url.endsWith("/v1/muse/status") ? STATUS : null;
    return body ? new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
}
const backendCalls = () => calls.filter((c) => c.url.includes("/v1/"));

async function app(path: string) {
  const { AppStateProvider } = await import("../lib/app-state");
  const { AppRoutes } = await import("../App");
  localStorage.setItem("femora:v1:locations", JSON.stringify({ bea: { region: "North America", city: "Austin" } }));
  return render(<AppStateProvider><MemoryRouter initialEntries={[path]}><AppRoutes /></MemoryRouter></AppStateProvider>);
}

beforeEach(() => { vi.resetModules(); stubFetch(); });
afterEach(() => { vi.unstubAllEnvs(); globalThis.fetch = realFetch; });

describe("live-style build (no backend configured)", () => {
  it("Settings shows no staging block and Muse makes no backend request", async () => {
    const u = userEvent.setup();
    const { unmount } = await app("/app/settings");
    expect(await screen.findByText("Muse model", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("staging-server")).toBeNull();
    unmount();
    await app("/app/copilot");
    const box = await screen.findByLabelText("Message Muse", {}, { timeout: 3000 });
    await u.type(box, `I've been sleeping badly ${MARK}{Enter}`);
    expect(await screen.findByText(/at least 7 hours of sleep/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(backendCalls()).toHaveLength(0);
  });
});

describe("privacy wording (live-style build)", () => {
  it("says FEMORA has a backend, hosted AI is off, Muse works locally and nothing is sent", async () => {
    const u = userEvent.setup();
    await app("/app/copilot");
    await u.click((await screen.findAllByText("Privacy & history", {}, { timeout: 3000 }))[0]);
    const dialog = await screen.findByRole("dialog", { name: "Privacy & history" });
    expect(dialog).toHaveTextContent("FEMORA has a backend service, but hosted AI replies aren't switched on, so nothing you write is sent to it or to any AI service.");
    expect(dialog).toHaveTextContent("Not available yet. Hosted AI replies are switched off, so Muse keeps answering on this device.");
    expect(dialog).not.toHaveTextContent(/no FEMORA server yet|hasn't been built yet/);
    expect(screen.queryByTestId("staging-privacy")).toBeNull();
    expect(backendCalls()).toHaveLength(0);
  });
});

describe("staging build (VITE_MUSE_BACKEND_URL set)", () => {
  beforeEach(() => vi.stubEnv("VITE_MUSE_BACKEND_URL", URL_));

  it("is off by default: no request until the person opts in, then exactly two content-free GETs", async () => {
    const u = userEvent.setup();
    await app("/app/settings");
    const block = await screen.findByTestId("staging-server", {}, { timeout: 3000 });
    expect(block).toHaveTextContent("Staging connection is off");
    expect(backendCalls()).toHaveLength(0);
    await u.click(screen.getByLabelText("Check the staging server's status"));
    await waitFor(() => expect(block).toHaveTextContent("FEMORA staging server is online. Hosted replies are off"), { timeout: 3000 });
    expect(block).toHaveTextContent("version 89ed2e8b0ad6");
    expect(backendCalls().map((c) => c.url)).toEqual([`${URL_}/v1/health`, `${URL_}/v1/muse/status`]);
    await u.click(screen.getByRole("button", { name: "Check connection" }));
    await waitFor(() => expect(backendCalls()).toHaveLength(4));
    for (const c of backendCalls()) { expect(c.init.method).toBe("GET"); expect(c.init.body).toBeUndefined(); expect(c.init.credentials).toBe("omit"); }
  });

  it("Settings does not check on page load, even when checks are already on", async () => {
    const { savePrivacy, DEFAULT_PRIVACY } = await import("../muse/storage/privacy");
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    await app("/app/settings");
    await screen.findByTestId("staging-server", {}, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(backendCalls()).toHaveLength(0);
  });

  it("the privacy panel shows a short status label, not a long technical message", async () => {
    const u = userEvent.setup();
    const { savePrivacy, DEFAULT_PRIVACY } = await import("../muse/storage/privacy");
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    await app("/app/copilot");
    await waitFor(() => expect(backendCalls()).toHaveLength(2), { timeout: 3000 });
    await u.click((await screen.findAllByText("Privacy & history"))[0]);
    const line = await screen.findByTestId("staging-privacy");
    await waitFor(() => expect(line).toHaveTextContent("Test server status: online. Status checks never include your messages."));
    expect(line.textContent!.length).toBeLessThan(90);
  });

  it("with staging online and opted in, a Muse conversation sends no POST and no message content", async () => {
    const u = userEvent.setup();
    const { savePrivacy, DEFAULT_PRIVACY } = await import("../muse/storage/privacy");
    savePrivacy({ ...DEFAULT_PRIVACY, hostedModel: true, stagingChecks: true });   // every toggle on, including hosted consent
    await app("/app/copilot");
    await waitFor(() => expect(backendCalls().length).toBeGreaterThanOrEqual(2), { timeout: 3000 });   // the automatic check on open
    const box = await screen.findByLabelText("Message Muse", {}, { timeout: 3000 });
    await u.type(box, `I've been sleeping badly ${MARK}{Enter}`);
    expect(await screen.findByText(/at least 7 hours of sleep/, {}, { timeout: 3000 })).toBeInTheDocument();
    await u.type(box, `and I have hot flushes ${MARK}{Enter}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(backendCalls()).toHaveLength(2);   // only the one automatic check; no polling, no respond
    for (const c of calls) {
      expect(c.init.method ?? "GET").toBe("GET");
      expect(c.init.body).toBeUndefined();
      expect(c.url).not.toContain(MARK);
      expect(JSON.stringify(c.init.headers ?? {})).not.toContain(MARK);
    }
  });
});
