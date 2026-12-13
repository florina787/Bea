// End-to-end check of the Epic connector in a real browser against the local harness
// (femora/backend/tests/e2e/epic_harness.py). Synthetic data only; Google sign-in and Epic's login page are stubbed.
//   node e2e/epic-connector.e2e.mjs <screenshot-dir> <request-log> <uvicorn-access-log> <web-host-log-out>
// Exits non-zero on the first failed check. Prints a JSON evidence summary.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");   // the pre-installed Playwright (not a project dependency)
import { readFileSync, writeFileSync } from "node:fs";

const [shots, reqLog, accessLog, webLogOut] = process.argv.slice(2);
const WEB = "http://127.0.0.1:4173", API = "http://127.0.0.1:8090", CTL = "http://127.0.0.1:8099";
const OPERATOR = { Authorization: "Bearer good-operator-token", "Content-Type": "application/json" };
const evidence = { checks: [] };
const ok = (name, cond, detail = "") => { evidence.checks.push({ name, pass: !!cond, detail }); if (!cond) { console.log(JSON.stringify(evidence, null, 2)); throw new Error(`FAILED: ${name} ${detail}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (email, sub) => `${b64u({ alg: "none" })}.${b64u({ iss: "e2e-test-issuer", aud: "e2e-web-client.apps.googleusercontent.com", email, email_verified: true, sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.e2e`;
const control = async (enabled) => (await fetch(`${API}/v1/epic/control`, { method: "POST", headers: OPERATOR, body: JSON.stringify({ enabled }) })).json();
const status = async () => (await fetch(`${API}/v1/epic/status`)).json();

const browser = await chromium.launch();
const browserRequests = [];   // every request any page made, with its Referer

async function person(email, sub) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { localStorage.setItem("femora:v1:onboarded", "true"); localStorage.setItem("femora:v1:locations", JSON.stringify({ bea: { region: "North America", city: "Montréal" } })); });
  // Google Identity Services stub: Google's real button cannot be used offline; this one returns a test ID token.
  await ctx.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: `
    window.google = { accounts: { id: {
      initialize(o) { window.__gisCb = o.callback; },
      renderButton(el) { const b = document.createElement("button"); b.textContent = "Sign in with Google (test stub)";
        b.onclick = () => window.__gisCb({ credential: ${JSON.stringify(idToken(email, sub))} }); el.appendChild(b); },
      disableAutoSelect() {} } } };` }));
  // "Epic": the patient signs in and approves; Epic redirects the browser to the registered redirect URI.
  await ctx.route("https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize**", async (r) => {
    const a = await (await fetch(`${CTL}/approve?url=${encodeURIComponent(r.request().url())}`)).json();
    await r.fulfill({ status: 302, headers: { Location: a.location } });
  });
  ctx.on("request", (q) => browserRequests.push({ who: email, method: q.method(), url: q.url(), referer: q.headers()["referer"] ?? "" }));
  const page = await ctx.newPage();
  return { ctx, page };
}

async function signInAndConnect(page, shotPrefix) {
  await page.goto(`${WEB}/app/records`);
  const signIn = page.getByRole("button", { name: "Sign in with Google (test stub)" });
  await Promise.race([signIn.waitFor(), page.getByText(/Signed in as/).waitFor()]);
  if (await signIn.count()) await signIn.click();
  await page.getByText(/Signed in as/).waitFor();
  await page.getByRole("checkbox").check();
  if (shotPrefix) await page.screenshot({ path: `${shots}/${shotPrefix}-ready.png` });
  await page.getByRole("button", { name: "Connect to Epic" }).click();
  await page.getByText("Connected: Epic sandbox").waitFor({ timeout: 30000 });
}

await fetch(`${CTL}/reset-logs`, { method: "POST" });
// Only what this run produces is examined (the harness may have served earlier runs).
const before = { issued: await (await fetch(`${CTL}/issued`)).json(), front: readFileSync(reqLog, "utf8").length, access: readFileSync(accessLog, "utf8").length };

// 0. A fresh deployment: the persistent switch is absent, so the connector is OFF.
let st = await status();
ok("fresh deployment: switch absent = off", st.switched_on === false && st.available === false);
const alice = await person("alice@example.test", "sub-alice");
await alice.page.goto(`${WEB}/app/records`);
await alice.page.getByText("The Epic connector is switched off by an operator.").waitFor();
await alice.page.screenshot({ path: `${shots}/e2e-01-switched-off-by-default.png` });
ok("UI: connect disabled while switched off", await alice.page.getByRole("button", { name: "Connect to Epic" }).isDisabled());

// 1. Operator turns it on (operator identity required; stranger refused).
const stranger = await fetch(`${API}/v1/epic/control`, { method: "POST", headers: { Authorization: "Bearer good-stranger-token", "Content-Type": "application/json" }, body: '{"enabled":true}' });
ok("switch: non-operator refused", stranger.status === 403);
ok("switch: operator turns on", (await control(true)).enabled === true);
await sleep(5200);                                           // other instances see a change within 5 s (switch cache)

// 2. Alice: Google sign-in → consent → Epic → callback page → POST body → profile.
await signInAndConnect(alice.page, "e2e-02");
ok("landed on records page without code/state in the URL", !/[?&#](code|state)=/.test(alice.page.url()), alice.page.url());
const leftovers = await alice.page.evaluate(() => ({ cb: sessionStorage.getItem("femora.epic.callback"), pending: sessionStorage.getItem("femora.epic.pending"), session: sessionStorage.getItem("femora.epic.session") }));
ok("callback values removed from sessionStorage after use", leftovers.cb === null && leftovers.pending === null && !!leftovers.session);
await alice.page.screenshot({ path: `${shots}/e2e-03-connected-profile.png`, fullPage: false });
const aliceSession = leftovers.session;

// 3. Restart BOTH instances (all in-memory state gone); the next request lands on either one.
await fetch(`${CTL}/restart`, { method: "POST" });
await sleep(2200);                                           // harness sync interval is 2 s
await alice.page.getByRole("button", { name: "Refresh" }).click();
await alice.page.getByText("Connected: Epic sandbox").waitFor();
await sleep(500);
ok("after restart of every instance the connection still works", !(await alice.page.getByText(/Connect again|No active Epic connection/).count()));

// 4. Bob holds Alice's session handle: refused exactly like a stranger.
const bob = await person("bob@example.test", "sub-bob");
await bob.page.goto(`${WEB}/app/records`);
await bob.page.getByRole("button", { name: "Sign in with Google (test stub)" }).click();
await bob.page.getByText(/Signed in as bob/).waitFor();
await bob.page.evaluate((s) => sessionStorage.setItem("femora.epic.session", s), aliceSession);
await bob.page.reload();
await bob.page.getByRole("button", { name: "Sign in with Google (test stub)" }).count();
const bobDirect = await bob.page.evaluate(async ([api, s, tok]) => { const r = await fetch(`${api}/v1/epic/profile`, { referrerPolicy: "no-referrer", headers: { "X-Femora-Epic-Session": s, Authorization: `Bearer ${tok}` } }); return { status: r.status, body: await r.json() }; }, [API, aliceSession, idToken("bob@example.test", "sub-bob")]);
ok("Bob with Alice's session handle gets 401 EPIC_NOT_CONNECTED", bobDirect.status === 401 && bobDirect.body.error.code === "EPIC_NOT_CONNECTED", JSON.stringify(bobDirect));
ok("Bob's UI shows no records", (await bob.page.getByText("Connected: Epic sandbox").count()) === 0);
const mallory = await fetch(`${API}/v1/epic/profile`, { headers: { "X-Femora-Epic-Session": aliceSession, Authorization: `Bearer ${idToken("mallory@example.test", "sub-m")}` } });
ok("not on the allow-list: 403", mallory.status === 403);
const noSignIn = await fetch(`${API}/v1/epic/profile`, { headers: { "X-Femora-Epic-Session": aliceSession } });
ok("no sign-in: 401", noSignIn.status === 401);

// 5. Bob connects his own; Alice disconnects: only Alice's data goes.
await bob.page.evaluate(() => sessionStorage.removeItem("femora.epic.session"));
await signInAndConnect(bob.page);
let dump = await (await fetch(`${CTL}/dump`)).json();
ok("two connections stored (one per person)", Object.keys(dump.epic_connections).length === 2);
await alice.page.getByRole("button", { name: /Disconnect and erase/ }).click();
await alice.page.getByText(/FEMORA has deleted its copy of the Epic access token/).waitFor();
await alice.page.screenshot({ path: `${shots}/e2e-04-disconnected.png` });
dump = await (await fetch(`${CTL}/dump`)).json();
ok("after Alice disconnects only Bob's connection remains", Object.keys(dump.epic_connections).length === 1 && Object.keys(dump.epic_pending).length === 0);
const aliceAfter = await fetch(`${API}/v1/epic/profile`, { headers: { "X-Femora-Epic-Session": aliceSession, Authorization: `Bearer ${idToken("alice@example.test", "sub-alice")}` } });
ok("Alice's old handle is dead", aliceAfter.status === 401);

// 6. Kill switch OFF: erases everyone, persists across restart/redeploy.
const off = await control(false);
ok("switch off erases all connections", off.connections_erased === 1, JSON.stringify(off));
await fetch(`${CTL}/restart`, { method: "POST" });
st = await status();
ok("switch stays off after restart", st.switched_on === false);
await sleep(2200);
await bob.page.getByRole("button", { name: "Refresh" }).click();
await bob.page.getByText(/switched off/).first().waitFor();
await bob.page.screenshot({ path: `${shots}/e2e-05-switched-off-while-connected.png` });
dump = await (await fetch(`${CTL}/dump`)).json();
ok("nothing left in Firestore except switch and counters", Object.keys(dump.epic_connections).length === 0 && Object.keys(dump.epic_pending).length === 0);

// 7. Logs: what Cloud Run would have recorded (front end) and what the instances' access logs recorded.
const all = await (await fetch(`${CTL}/issued`)).json();
const issued = { codes: all.codes.filter((c) => !before.issued.codes.includes(c)), access_tokens: all.access_tokens.filter((c) => !before.issued.access_tokens.includes(c)) };
const front = readFileSync(reqLog, "utf8").slice(before.front), access = readFileSync(accessLog, "utf8").slice(before.access);
// Search the WHOLE logs too: secrets from any run must never be there.
const frontAll = readFileSync(reqLog, "utf8"), accessAll = readFileSync(accessLog, "utf8");
const epicNav = browserRequests.filter((r) => r.url.startsWith(`${WEB}/epic-callback.html`));
const states = epicNav.map((r) => new URL(r.url).searchParams.get("state")).filter(Boolean);
const secrets = [...issued.codes, ...states, ...issued.access_tokens, aliceSession];
ok("the browser really received code+state at the web host's callback page", epicNav.length === 2 && states.length === 2 && issued.codes.length === 2);
for (const s of [...secrets, ...all.codes, ...all.access_tokens]) ok("secret absent from API request log + Referers", !frontAll.includes(s) && !accessAll.includes(s), s.slice(0, 6) + "…");
ok("callback reached the API as a POST with no query", /^POST \/v1\/epic\/callback referer= -> instance/m.test(front));
ok("no GET /v1/epic/callback ever reached the API", !/GET \/v1\/epic\/callback/.test(front));
const toApi = browserRequests.filter((r) => r.url.startsWith(API));
ok("no Referer anywhere contained a code or state", browserRequests.every((r) => !/[?&](code|state)=/.test(r.referer)));
ok("no browser request to the API carried a Referer", toApi.every((r) => !r.referer), JSON.stringify(toApi.filter((r) => r.referer).slice(0, 2)));
ok("instance access logs are not empty (the check above is not vacuous)", access.split("\n").filter(Boolean).length >= 20);
const pairs = [...front.matchAll(/POST \/v1\/epic\/connect .*instance:(\d+)\n(?:.*\n)*?POST \/v1\/epic\/callback .*instance:(\d+)/g)];
ok("each sign-in was completed on a different instance than it was started on", pairs.length === 2 && pairs.every((m) => m[1] !== m[2]), JSON.stringify(pairs.map((m) => [m[1], m[2]])));
ok("requests crossed both instances", /instance:8091/.test(front) && /instance:8092/.test(front));
const persisted = JSON.stringify(dump);
writeFileSync(webLogOut, epicNav.map((r) => `${r.method} ${r.url.replace(/code=[^&]+/, "code=<redacted>").replace(/state=[^&]+/, "state=<redacted>")}`).join("\n") + "\n");
evidence.summary = { api_requests_logged: front.trim().split("\n").length, browser_requests: browserRequests.length,
  web_host_callback_requests: epicNav.length, persisted_after_kill: persisted.length };
console.log(JSON.stringify(evidence, null, 2));
await browser.close();
