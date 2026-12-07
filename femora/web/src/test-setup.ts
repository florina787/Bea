import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach } from "vitest";

// Tests are hermetic: any request to a real (non-local) host fails loudly instead of leaving the machine.
// Tests that need a server stub fetch themselves.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/^https?:\/\//i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url)) return Promise.reject(new Error(`Real network blocked in tests: ${new URL(url).host}`));
  return realFetch(input, init);
}) as typeof fetch;
// Most tests start after onboarding; onboarding tests clear this flag themselves.
beforeEach(() => localStorage.setItem("femora:v1:onboarded", "true"));
afterEach(() => { localStorage.clear(); sessionStorage.clear(); });
