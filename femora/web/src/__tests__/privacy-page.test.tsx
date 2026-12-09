// The privacy policy must describe what the code actually does (see docs/PHASE_C_REMOTE_INFERENCE.md §5b).
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AppStateProvider } from "../lib/app-state";
import { AppRoutes } from "../App";
import { PRIVACY_CONTACT } from "../site/pages/PrivacyPage";

const at = (p: string) => render(<AppStateProvider><MemoryRouter initialEntries={[p]}><AppRoutes /></MemoryRouter></AppStateProvider>);

describe("privacy policy page", () => {
  it("renders at /privacy and states the facts the code relies on", async () => {
    at("/privacy");
    expect(await screen.findByRole("heading", { level: 1, name: /Your privacy, in plain words/ }, { timeout: 4000 })).toBeInTheDocument();
    const text = screen.getByTestId("privacy-policy").textContent ?? "";
    for (const fact of [/off by default/, /sign in with Google/, /Montréal/, /does not store it or write it to its logs/,
      /10 cloud replies per person per day/, /deleted after 3 days/i, /IP address/, /PIPEDA/, /Law 25/, /18 or over/,
      /not medical advice/, /not used to train any model/, /at most 16 KB/, /last 12 messages/]) {
      expect(text).toMatch(fact);
    }
  });
  it("is linked from the site footer and the Trust page, and has static HTML for Google's consent screen", async () => {
    at("/trust");
    await screen.findByRole("heading", { level: 1, name: /Plain answers/ }, { timeout: 4000 });
    expect(screen.getAllByRole("link", { name: /privacy policy/i }).length).toBeGreaterThanOrEqual(2);
    expect(readFileSync(resolve(process.cwd(), "scripts/postbuild.mjs"), "utf8")).toContain('["privacy"');
  });
  it("shows a placeholder until a privacy contact is set (a launch blocker)", async () => {
    at("/privacy");
    const contact = await screen.findByTestId("privacy-contact", {}, { timeout: 4000 });
    if (!PRIVACY_CONTACT) expect(contact.textContent).toMatch(/will be published here before cloud replies open to the public/);
    else expect(contact.textContent).toContain(PRIVACY_CONTACT);
  });
});
