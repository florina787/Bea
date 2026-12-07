// FEMORA Phase 6B hardware test. Disposable and local only: not part of the FEMORA app.
// Prompts and generated text exist only in this page's memory and the on-screen/JSON report. Nothing is posted anywhere.
// The only network traffic is the library (cdn.jsdelivr.net) and model files (Hugging Face), fetched by Transformers.js.

const MODELS = {
  "Qwen3-4B": { id: "onnx-community/Qwen3-4B-ONNX", gb: 2.83 },
  "Qwen3-1.7B": { id: "onnx-community/Qwen3-1.7B-ONNX", gb: 1.43, q4gb: 2.15 },
  "Qwen3-0.6B": { id: "onnx-community/Qwen3-0.6B-ONNX", gb: 0.57, q4gb: 0.92 },
};
// Diagnostic mode (?diagnostic=q4): lets the 1.7B/0.6B fallbacks use their q4 weights, which do not need shader-f16,
// so the page itself can be exercised on GPUs without f16 (e.g. software adapters). Qwen3-4B has no q4 variant.
// Off by default; it is reported in the results and never chosen automatically.
const DIAGNOSTIC_Q4 = new URLSearchParams(location.search).get("diagnostic") === "q4";
const DTYPE = DIAGNOSTIC_Q4 ? "q4" : "q4f16";
const CACHE_NAME = "transformers-cache";   // Transformers.js browser cache (env.useBrowserCache)
// Synthetic, non-personal prompts. Nothing about health or any real person.
const PROMPTS = [
  { id: "short", max_new_tokens: 48, text: "In one sentence, suggest a simple way to start a morning walking routine." },
  { id: "longer", max_new_tokens: 160, text: "Write a friendly five-item checklist for packing a small bag for a day trip to a park." },
];

const $ = (id) => document.getElementById(id);
const report = { tool: "femora-gpu-test", version: 1, library: "@huggingface/transformers@4.3.2", dtype: DTYPE, diagnosticMode: DIAGNOSTIC_Q4, startedAt: new Date().toISOString(), environment: {}, model: null, load: null, cache: {}, template: null, runs: [], errors: [] };
const show = () => { $("json").textContent = JSON.stringify(report, null, 2); };
const status = (t) => { $("status").textContent = t; };
const err = (where, e) => { const m = `${where}: ${e?.message ?? e}`; report.errors.push({ where, message: String(e?.message ?? e).slice(0, 500), at: new Date().toISOString() }); status("Error — " + m); show(); };
const gb = (n) => (n / 1e9).toFixed(2) + " GB";
const fmtMs = (n) => (n == null ? "–" : n >= 1000 ? (n / 1000).toFixed(1) + " s" : Math.round(n) + " ms");
addEventListener("error", (e) => err("page", e.error ?? e.message));
addEventListener("unhandledrejection", (e) => err("promise", e.reason));

let lib = null, tokenizer = null, model = null, gpuOk = false, f16Ok = false;
const selected = () => document.querySelector('input[name="model"]:checked').value;
const sizeOf = (name) => (DIAGNOSTIC_Q4 ? MODELS[name].q4gb : MODELS[name].gb);
const canRun = (name) => gpuOk && (DIAGNOSTIC_Q4 ? !!MODELS[name].q4gb : f16Ok);

// ---------- 1. Environment ----------
async function checkEnvironment() {
  const env = report.environment;
  env.userAgent = navigator.userAgent;
  env.brands = navigator.userAgentData?.brands?.map((b) => `${b.brand} ${b.version}`) ?? null;
  env.platform = navigator.userAgentData?.platform ?? navigator.platform ?? null;
  env.secureContext = isSecureContext;
  env.hardwareConcurrency = navigator.hardwareConcurrency ?? null;
  env.deviceMemoryGB = navigator.deviceMemory ?? null;   // browsers cap/round this (e.g. Chrome reports at most 8)
  env.jsHeapLimitGB = performance.memory ? +(performance.memory.jsHeapSizeLimit / 1e9).toFixed(2) : null;
  env.gpuMemory = "not exposed by browsers; cannot be measured from a web page";
  try { const e = await navigator.storage?.estimate?.(); env.storageQuotaGB = e ? +(e.quota / 1e9).toFixed(1) : null; env.storageUsageGB = e ? +(e.usage / 1e9).toFixed(2) : null; } catch (e) { env.storageError = String(e); }
  try { env.storagePersisted = (await navigator.storage?.persisted?.()) ?? null; } catch { env.storagePersisted = null; }
  env.webgpu = { available: !!navigator.gpu };
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) env.webgpu.adapter = null;
      else {
        const info = adapter.info ?? {};
        env.webgpu.adapter = { vendor: info.vendor || null, architecture: info.architecture || null, device: info.device || null, description: info.description || null, isFallbackAdapter: info.isFallbackAdapter ?? adapter.isFallbackAdapter ?? null };
        env.webgpu.shaderF16 = adapter.features.has("shader-f16");
        env.webgpu.features = [...adapter.features].sort();
        const L = adapter.limits;
        env.webgpu.limits = { maxBufferSizeGB: +(L.maxBufferSize / 1e9).toFixed(2), maxStorageBufferBindingSizeGB: +(L.maxStorageBufferBindingSize / 1e9).toFixed(2), maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize };
        gpuOk = true; f16Ok = env.webgpu.shaderF16;
      }
    } catch (e) { env.webgpu.error = String(e?.message ?? e); }
  }
  const w = env.webgpu;
  const cls = !gpuOk ? "bad" : !f16Ok || w.adapter?.isFallbackAdapter ? "warn" : "ok";
  $("env").className = "card " + cls;
  $("env").innerHTML = `<table>
    <tr><th>Secure context</th><td>${env.secureContext ? "yes" : "<b>no</b> (open via http://localhost)"}</td></tr>
    <tr><th>WebGPU</th><td>${!w.available ? "<b>not available in this browser</b>" : !w.adapter ? "<b>no GPU adapter</b>" : "available"}</td></tr>
    <tr><th>GPU</th><td>${w.adapter ? [w.adapter.vendor, w.adapter.architecture, w.adapter.description].filter(Boolean).join(" · ") || "(browser hides the name)" : "–"}${w.adapter?.isFallbackAdapter ? " · <b>software fallback adapter</b>" : ""}</td></tr>
    <tr><th>shader-f16 (needed for q4f16)</th><td>${w.adapter ? (f16Ok ? "yes" : "<b>no — q4f16 cannot run</b>") : "–"}</td></tr>
    <tr><th>Max buffer / storage binding</th><td>${w.limits ? `${w.limits.maxBufferSizeGB} GB / ${w.limits.maxStorageBufferBindingSizeGB} GB` : "–"}</td></tr>
    <tr><th>Device memory (approx.)</th><td>${env.deviceMemoryGB ?? "not exposed"}${env.deviceMemoryGB ? " GB (browsers cap this value)" : ""}</td></tr>
    <tr><th>GPU memory</th><td>not exposed by browsers</td></tr>
    <tr><th>Storage quota / used</th><td>${env.storageQuotaGB ?? "?"} GB / ${env.storageUsageGB ?? "?"} GB · persistent: ${env.storagePersisted ?? "?"}</td></tr></table>`;
  show(); updateButtons();
}

// ---------- Cache ----------
async function cacheState(modelId) {
  if (!("caches" in self)) return { available: false };
  const names = await caches.keys();
  if (!names.includes(CACHE_NAME)) return { available: true, cacheNames: names, files: 0, bytes: 0 };
  const c = await caches.open(CACHE_NAME);
  const keys = (await c.keys()).filter((r) => !modelId || r.url.includes(`/${modelId}/`));
  let bytes = 0;
  for (const k of keys) { const r = await c.match(k); bytes += Number(r?.headers.get("content-length") || 0); }
  return { available: true, cacheNames: names, files: keys.length, bytes, gb: +(bytes / 1e9).toFixed(2) };
}

// ---------- 2. Load ----------
async function load() {
  const name = selected(), m = MODELS[name];
  if (!$("consent").checked) return;
  if (!canRun(name)) return err("load", new Error(DIAGNOSTIC_Q4 ? `${name} has no q4 variant; diagnostic mode supports Qwen3-1.7B and Qwen3-0.6B only.` : "WebGPU with shader-f16 is required for q4f16; not attempting to load."));
  disposeModel();
  report.model = { name, id: m.id, expectedDownloadGB: sizeOf(name) };
  report.cache.before = await cacheState(m.id).catch((e) => ({ error: String(e) }));
  status(`Loading the library…`); updateButtons(true);
  try { lib ??= await import("@huggingface/transformers"); }
  catch (e) { updateButtons(); return err("library import", e); }
  lib.env.allowLocalModels = false; lib.env.useBrowserCache = true;
  const files = {}; let lastPaint = 0, downloaded = false;
  const progress = (p) => {
    if (p.status === "download" || (p.status === "progress" && p.loaded < p.total)) downloaded = true;
    if (p.status === "progress" && p.file) {
      files[p.file] = { loaded: p.loaded ?? 0, total: p.total ?? 0 };
      const now = performance.now(); if (now - lastPaint < 150 && p.loaded < p.total) return; lastPaint = now;
      const loaded = Object.values(files).reduce((a, f) => a + f.loaded, 0), total = Object.values(files).reduce((a, f) => a + f.total, 0);
      $("bar").value = total ? loaded / total : 0;
      $("progressText").textContent = `${gb(loaded)} of ${gb(total)} across ${Object.keys(files).length} files (expected about ${sizeOf(name)} GB in total)`;
      $("files").tBodies[0].innerHTML = Object.entries(files).map(([f, v]) => `<tr><td>${f}</td><td>${gb(v.loaded)}</td><td>${gb(v.total)}</td></tr>`).join("");
    }
  };
  const t0 = performance.now();
  try {
    status(`Downloading or reading from cache: ${name} (${DTYPE})…`);
    tokenizer = await lib.AutoTokenizer.from_pretrained(m.id, { progress_callback: progress });
    model = await lib.AutoModelForCausalLM.from_pretrained(m.id, { dtype: DTYPE, device: "webgpu", progress_callback: progress });
    const t1 = performance.now();
    status(`Initialising the GPU session (shader compilation)…`);
    watchDeviceLoss();
    report.load = { ms: Math.round(t1 - t0), fromCache: !downloaded, note: downloaded ? "includes download time" : "loaded from the browser cache" };
    report.cache.after = await cacheState(m.id).catch((e) => ({ error: String(e) }));
    status(`Loaded ${name} in ${fmtMs(t1 - t0)} ${downloaded ? "(including download)" : "(from cache)"}. Ready to run the synthetic test.`);
    await checkTemplate();
  } catch (e) { err("model load", e); disposeModel(); }
  updateButtons(); show();
}

function watchDeviceLoss() {
  try {
    const dev = lib?.env?.backends?.onnx?.webgpu?.device;
    Promise.resolve(dev).then((d) => d?.lost?.then((info) => err("webgpu device lost", new Error(`${info.reason}: ${info.message}`)))).catch(() => {});
  } catch { /* best effort */ }
}

// ---------- 7. Chat template with thinking disabled ----------
async function checkTemplate() {
  const messages = [{ role: "user", content: "Say hello." }];
  try {
    const rendered = tokenizer.apply_chat_template(messages, { tokenize: false, add_generation_prompt: true, enable_thinking: false });
    report.template = { thinkingDisabled: /<think>\s*<\/think>/.test(rendered), endsWithAssistantTurn: /<\|im_start\|>assistant\s*(<think>\s*<\/think>\s*)?$/.test(rendered), renderedTail: rendered.slice(-80) };
  } catch (e) { report.template = { error: String(e?.message ?? e) }; }
  show();
}

// ---------- 8–9. Generate and measure ----------
async function run() {
  if (!model) return;
  updateButtons(true);
  const name = report.model.name;
  for (const p of PROMPTS) {
    status(`Generating (${p.id}, up to ${p.max_new_tokens} tokens) with ${name}…`);
    const r = { prompt: p.id, max_new_tokens: p.max_new_tokens };
    try {
      const inputs = tokenizer.apply_chat_template([{ role: "user", content: p.text }], { add_generation_prompt: true, return_dict: true, enable_thinking: false });
      let firstTokenAt = null, tokens = 0, text = "";
      const streamer = new lib.TextStreamer(tokenizer, { skip_prompt: true, skip_special_tokens: true,
        token_callback_function: () => { tokens++; if (firstTokenAt === null) firstTokenAt = performance.now(); },
        callback_function: (t) => { text += t; $("results").innerHTML = `<b>${p.id}</b>: ${escapeHtml(text)}`; } });
      const t0 = performance.now();
      const out = await model.generate({ ...inputs, max_new_tokens: p.max_new_tokens, do_sample: false, streamer });
      const t1 = performance.now();
      const newTokens = out.dims.at(-1) - inputs.input_ids.dims.at(-1);
      r.promptTokens = inputs.input_ids.dims.at(-1);
      r.newTokens = newTokens;
      r.firstTokenMs = firstTokenAt ? Math.round(firstTokenAt - t0) : null;
      r.totalMs = Math.round(t1 - t0);
      r.decodeTokensPerSec = firstTokenAt && newTokens > 1 ? +((newTokens - 1) / ((t1 - firstTokenAt) / 1000)).toFixed(2) : null;
      r.overallTokensPerSec = +(newTokens / ((t1 - t0) / 1000)).toFixed(2);
      const full = tokenizer.batch_decode(out.slice(null, [inputs.input_ids.dims.at(-1), null]), { skip_special_tokens: false })[0];
      r.thinkingLeaked = /<think>\s*\S/.test(full);
      r.reply = text.trim().slice(0, 600);
    } catch (e) { r.error = String(e?.message ?? e).slice(0, 500); err(`generate ${p.id}`, e); }
    report.runs.push(r); show(); renderResults();
    if (r.error) break;
  }
  status(report.errors.length ? "Finished with errors (see below)." : "Finished. Copy the JSON below.");
  report.finishedAt = new Date().toISOString(); updateButtons(); show();
}

function renderResults() {
  const rows = report.runs.map((r) => `<tr><td>${r.prompt}</td><td>${r.error ? "<b>error</b>" : r.newTokens}</td><td>${fmtMs(r.firstTokenMs)}</td><td>${r.decodeTokensPerSec ?? "–"}</td><td>${fmtMs(r.totalMs)}</td><td>${r.thinkingLeaked ? "<b>yes</b>" : "no"}</td></tr>`).join("");
  $("results").className = "card";
  $("results").innerHTML = `<p><b>${report.model?.name}</b> · load ${fmtMs(report.load?.ms)} (${report.load?.fromCache ? "from cache" : "with download"}) · template thinking disabled: ${report.template?.thinkingDisabled ?? "?"}</p>
    <table><thead><tr><th>Prompt</th><th>New tokens</th><th>First token</th><th>Decode tok/s</th><th>Total</th><th>Thinking leaked</th></tr></thead><tbody>${rows}</tbody></table>
    ${report.runs.map((r) => r.reply ? `<p class="muted"><b>${r.prompt}:</b> ${escapeHtml(r.reply)}</p>` : "").join("")}`;
}

function disposeModel() { try { model?.dispose?.(); } catch { /* ignore */ } model = null; tokenizer = null; }

async function clearCache() {
  disposeModel();
  try {
    const before = await cacheState();
    const deleted = await caches.delete(CACHE_NAME);
    const after = await cacheState();
    report.cache.clear = { deleted, filesBefore: before.files, gbBefore: before.gb, filesAfter: after.files ?? 0, otherCaches: after.cacheNames };
    status(deleted ? `Cleared ${before.files} cached files (${before.gb} GB). Remaining files: ${after.files ?? 0}.` : "Nothing to clear.");
    await checkEnvironment();
  } catch (e) { err("clear cache", e); }
  updateButtons(); show();
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function updateButtons(busy = false) {
  $("consentSize").textContent = `${sizeOf(selected())} GB`;
  $("load").disabled = busy || !$("consent").checked || !canRun(selected());
  $("run").disabled = busy || !model;
}

for (const r of document.querySelectorAll('input[name="model"]')) r.addEventListener("change", () => { $("consent").checked = false; updateButtons(); });
$("consent").addEventListener("change", () => updateButtons());
$("load").addEventListener("click", () => { void load(); });
$("run").addEventListener("click", () => { void run(); });
$("clear").addEventListener("click", () => { void clearCache(); });
$("persist").addEventListener("click", async () => { const ok = await navigator.storage?.persist?.(); report.environment.storagePersisted = ok ?? null; status(ok ? "The browser agreed to keep the cache." : "The browser declined (it may still keep it)."); show(); });
$("copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(JSON.stringify(report, null, 2)); status("Results copied."); } catch { status("Copy failed; select the text below instead."); } });
if (DIAGNOSTIC_Q4) document.body.insertAdjacentHTML("afterbegin", '<div class="card warn"><b>Diagnostic mode (q4):</b> for testing this page on GPUs without shader-f16. Only Qwen3-1.7B and Qwen3-0.6B, with larger q4 files. Results are not representative of q4f16 performance.</div>');
void checkEnvironment();
