// Public-site configuration for the GitHub Pages build. Two PUBLIC identifiers can connect the site to FEMORA's hosted
// backend: the staging API URL and the Google OAuth client ID (a client ID is not a secret; the client SECRET is never
// used by the browser and must never be here). They come from repository variables, not secrets.
//
//   node scripts/public-config.mjs            validate FEMORA_PUBLIC_BACKEND_URL / FEMORA_GOOGLE_CLIENT_ID and, in GitHub
//                                             Actions, export VITE_MUSE_BACKEND_URL / VITE_GOOGLE_CLIENT_ID for the build
//   node scripts/public-config.mjs --verify   after the build: check dist/ is connected (or disconnected) exactly as configured
//
// Both values or neither. Neither = the disconnected site (today's behaviour). Anything else fails the build.
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const APPROVED_BACKEND_ORIGINS = ["https://femora-api-staging-191446371903.northamerica-northeast1.run.app"];
const CLIENT_ID = /^[0-9]{6,20}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;

export function resolve(env) {
  const url = (env.FEMORA_PUBLIC_BACKEND_URL ?? "").trim();
  const id = (env.FEMORA_GOOGLE_CLIENT_ID ?? "").trim();
  if (!url && !id) return { mode: "disconnected" };
  if (!url || !id) throw new Error("Set both FEMORA_PUBLIC_BACKEND_URL and FEMORA_GOOGLE_CLIENT_ID, or neither.");
  let origin;
  try { origin = new URL(url).origin; } catch { throw new Error("FEMORA_PUBLIC_BACKEND_URL is not a URL."); }
  if (url.replace(/\/$/, "") !== origin || !APPROVED_BACKEND_ORIGINS.includes(origin)) {
    throw new Error(`FEMORA_PUBLIC_BACKEND_URL must be exactly one of: ${APPROVED_BACKEND_ORIGINS.join(", ")}`);
  }
  if (/GOCSPX-/i.test(id) || !CLIENT_ID.test(id)) {
    throw new Error("FEMORA_GOOGLE_CLIENT_ID must be an OAuth client ID (…apps.googleusercontent.com), never a client secret.");
  }
  return { mode: "connected", backend: origin, clientId: id };
}

function files(dir) {
  const out = [];
  (function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : out.push(p); } })(dir);
  return out.filter((f) => /\.(js|html|json|css|txt|xml|map)$/.test(f));
}

export function verify(dist, cfg) {
  const problems = [];
  const all = files(dist).map((f) => [f, readFileSync(f, "utf8")]);
  const text = all.map(([, s]) => s).join("\n");
  const runApp = new Set(text.match(/https:\/\/[a-z0-9.-]+\.run\.app/g) ?? []);
  if (/GOCSPX-/.test(text)) problems.push("an OAuth client secret (GOCSPX-…) is in the build");
  const index = readFileSync(join(dist, "index.html"), "utf8");
  const csp = (index.match(/Content-Security-Policy" content="([^"]+)"/) ?? [])[1] ?? "";
  if (!csp) problems.push("index.html has no Content-Security-Policy");
  if (cfg.mode === "disconnected") {
    if (runApp.size) problems.push(`backend URL(s) found in a disconnected build: ${[...runApp].join(", ")}`);
    if (text.includes("apps.googleusercontent.com")) problems.push("a Google client ID is in a disconnected build");
    if (csp.includes("accounts.google.com")) problems.push("the CSP allows Google sign-in in a disconnected build");
  } else {
    const other = [...runApp].filter((u) => u !== cfg.backend);
    if (other.length) problems.push(`unapproved backend URL(s): ${other.join(", ")}`);
    if (!runApp.has(cfg.backend)) problems.push("the approved backend URL is missing from the build");
    if (!text.includes(cfg.clientId)) problems.push("the Google client ID is missing from the build");
    for (const need of [`connect-src 'self'`, cfg.backend, "script-src 'self' https://accounts.google.com/gsi/client", "frame-src https://accounts.google.com/gsi/"]) {
      if (!csp.includes(need)) problems.push(`CSP is missing ${need}`);
    }
    if (/connect-src[^;]*\*\.run\.app|connect-src[^;]* https:\s|connect-src[^;]* \*/.test(csp)) problems.push("CSP connect-src is too broad");
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const cfg = resolve(process.env);
    if (process.argv.includes("--verify")) {
      const dist = process.env.FEMORA_DIST ?? new URL("../dist/", import.meta.url).pathname;
      const problems = verify(dist, cfg);
      for (const p of problems) console.error(`✗ ${p}`);
      if (problems.length) process.exit(1);
      console.log(`✓ Public build is ${cfg.mode}${cfg.mode === "connected" ? ` to ${cfg.backend} with Google sign-in` : " (no backend, no sign-in)"}.`);
    } else {
      if (cfg.mode === "connected" && process.env.GITHUB_ENV) {
        appendFileSync(process.env.GITHUB_ENV, `VITE_MUSE_BACKEND_URL=${cfg.backend}\nVITE_GOOGLE_CLIENT_ID=${cfg.clientId}\n`);
      }
      console.log(`Public site mode: ${cfg.mode}${cfg.mode === "connected" ? ` (backend ${cfg.backend})` : ""}.`);
    }
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
}
