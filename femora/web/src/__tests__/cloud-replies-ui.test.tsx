import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_PRIVACY, loadPrivacy, savePrivacy } from "../muse/storage/privacy";

afterEach(() => { localStorage.clear(); sessionStorage.clear(); vi.resetModules(); vi.unstubAllEnvs(); });
const token = () => `h.${btoa(JSON.stringify({ email: "anyone@example.com", exp: Math.floor(Date.now() / 1000) + 3600 }))}.s`;

describe("cloud replies consent", () => {
  it("without a sign-in client the consent box stays disabled and nothing loads from Google", async () => {
    const { CloudReplies } = await import("../muse/ui/CloudReplies");
    savePrivacy({ ...DEFAULT_PRIVACY, stagingChecks: true });
    render(<CloudReplies />);
    expect(screen.getByText(/Sign-in isn't configured/)).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
    expect(document.querySelector('script[src*="accounts.google.com"]')).toBeNull();
  });
  it("signed in: consent can be given and withdrawn; sign-out keeps nothing", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "0000-test.apps.googleusercontent.com");
    sessionStorage.setItem("femora.google.idtoken", token());
    const { CloudReplies } = await import("../muse/ui/CloudReplies");
    render(<CloudReplies />);
    expect(screen.getByText("anyone@example.com")).toBeTruthy();
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(loadPrivacy().hostedModel).toBe(true);
    fireEvent.click(box);
    expect(loadPrivacy().hostedModel).toBe(false);
    fireEvent.click(screen.getByText("Sign out"));
    expect(sessionStorage.getItem("femora.google.idtoken")).toBeNull();
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
  });
  it("explains public access, limits and what is sent, without promising an invitation", async () => {
    const { CloudReplies } = await import("../muse/ui/CloudReplies");
    render(<CloudReplies />);
    const text = screen.getByTestId("cloud-replies").textContent ?? "";
    expect(text).toMatch(/Anyone with a Google account can use it/);
    expect(text).toMatch(/10 cloud replies per person per day/);
    expect(text).toMatch(/shared daily limit/);
    expect(text).toMatch(/not medical advice/);
    expect(text).not.toMatch(/invited|allow-list|leadership trial/i);
  });
});
