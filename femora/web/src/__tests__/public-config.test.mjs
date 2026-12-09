// The Pages build's public configuration: only the approved backend and a real-looking OAuth client ID, both or neither.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolve, verify } from "../../scripts/public-config.mjs";

const URL_ = "https://femora-api-staging-191446371903.northamerica-northeast1.run.app";
const ID = "123456789012-abcdefghijklmnop0123.apps.googleusercontent.com";

describe("public site configuration", () => {
  it("neither value: the disconnected site", () => {
    expect(resolve({})).toEqual({ mode: "disconnected" });
  });
  it("both values: connected to exactly the approved origin", () => {
    expect(resolve({ FEMORA_PUBLIC_BACKEND_URL: URL_ + "/", FEMORA_GOOGLE_CLIENT_ID: ID })).toEqual({ mode: "connected", backend: URL_, clientId: ID });
  });
  it.each([
    [{ FEMORA_PUBLIC_BACKEND_URL: URL_ }, /both/],
    [{ FEMORA_GOOGLE_CLIENT_ID: ID }, /both/],
    [{ FEMORA_PUBLIC_BACKEND_URL: "https://evil.run.app", FEMORA_GOOGLE_CLIENT_ID: ID }, /exactly/],
    [{ FEMORA_PUBLIC_BACKEND_URL: "http://femora-api-staging-191446371903.northamerica-northeast1.run.app", FEMORA_GOOGLE_CLIENT_ID: ID }, /exactly/],
    [{ FEMORA_PUBLIC_BACKEND_URL: URL_ + "/v1", FEMORA_GOOGLE_CLIENT_ID: ID }, /exactly/],
    [{ FEMORA_PUBLIC_BACKEND_URL: URL_, FEMORA_GOOGLE_CLIENT_ID: "GOCSPX-abcdefghijklmnopqrstuv" }, /client secret/],
    [{ FEMORA_PUBLIC_BACKEND_URL: URL_, FEMORA_GOOGLE_CLIENT_ID: "not-a-client-id" }, /client ID/],
  ])("refuses %j", (env, msg) => {
    expect(() => resolve(env)).toThrow(msg);
  });

  const dist = (index, js) => {
    const d = mkdtempSync(join(tmpdir(), "femora-dist-"));
    writeFileSync(join(d, "index.html"), index);
    writeFileSync(join(d, "app.js"), js);
    return d;
  };
  const csp = (extra) => `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; ${extra}" />`;
  const goodCsp = csp(`script-src 'self' https://accounts.google.com/gsi/client; connect-src 'self' https://tiles.openfreemap.org ${URL_} https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/`);

  it("verifies a connected build", () => {
    const cfg = resolve({ FEMORA_PUBLIC_BACKEND_URL: URL_, FEMORA_GOOGLE_CLIENT_ID: ID });
    expect(verify(dist(goodCsp, `const a="${URL_}",b="${ID}"`), cfg)).toEqual([]);
    expect(verify(dist(goodCsp, `const a="${URL_}",b="${ID}",c="https://other-123.a.run.app"`), cfg).join()).toMatch(/unapproved/);
    expect(verify(dist(goodCsp, `const a="${URL_}",b="${ID}",s="GOCSPX-x"`), cfg).join()).toMatch(/client secret/);
    expect(verify(dist(csp("connect-src 'self'"), `const a="${URL_}",b="${ID}"`), cfg).join()).toMatch(/CSP is missing/);
  });
  it("verifies a disconnected build", () => {
    const cfg = { mode: "disconnected" };
    expect(verify(dist(csp("connect-src 'self'"), "const a=1"), cfg)).toEqual([]);
    expect(verify(dist(csp("connect-src 'self'"), `const a="${URL_}"`), cfg).join()).toMatch(/disconnected/);
  });
});
