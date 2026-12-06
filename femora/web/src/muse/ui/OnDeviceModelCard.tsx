// Settings card: explicit opt-in to a Qwen3 model that runs in this browser with WebGPU.
// Shows compatibility, download size, progress, status and speed. Never downloads anything without a click.
import { useEffect, useState } from "react";
import { Badge, Button, Card, Notice } from "../../components/ui";
import { MODEL_HOSTS, ON_DEVICE_MODELS, vramFor, type OnDeviceModelId } from "../providers/onDevice/catalog";
import { recommend } from "../providers/onDevice/device";
import { chat, checkDevice, errorText, isCached, load, removeFromCache, unload } from "../providers/onDevice/engine";
import { loadPrivacy, savePrivacy, type MusePrivacy } from "../storage/privacy";
import { useOnDeviceState } from "./useOnDeviceState";

const PHASE: Record<string, string> = { idle: "Not loaded", checking: "Checking device…", unsupported: "Not supported on this device", downloading: "Downloading", initialising: "Starting on your GPU", ready: "Ready", generating: "Writing…", error: "Error" };

export function OnDeviceModelCard() {
  const s = useOnDeviceState();
  const [privacy, setPrivacyState] = useState<MusePrivacy>(() => loadPrivacy());
  const [choice, setChoice] = useState<OnDeviceModelId>(privacy.onDeviceModelId);
  const [cached, setCached] = useState<Record<string, boolean>>({});
  const [test, setTest] = useState<string | null>(null);
  const save = (p: Partial<MusePrivacy>) => { const n = { ...loadPrivacy(), ...p }; savePrivacy(n); setPrivacyState(n); };
  const d = s.device; const rec = d ? recommend(d) : null;

  useEffect(() => { void checkDevice().then(async (dev) => { if (!dev.adapter) return; const r: Record<string, boolean> = {}; for (const m of ON_DEVICE_MODELS) r[m.id] = await isCached(m.id); setCached(r); }); }, [s.phase === "ready"]); // eslint-disable-line react-hooks/exhaustive-deps

  const model = ON_DEVICE_MODELS.find((m) => m.id === choice)!;
  const loaded = (s.phase === "ready" || s.phase === "generating") && s.model === choice;
  const busy = s.phase === "downloading" || s.phase === "initialising" || s.phase === "checking";

  async function activate() {
    save({ onDeviceModelId: choice });
    try { await load(choice); save({ onDeviceModel: true, onDeviceModelId: choice }); setCached((c) => ({ ...c, [choice]: true })); } catch { save({ onDeviceModel: false }); }
  }
  async function runTest() {
    setTest("Running…");
    try { const t0 = performance.now(); const out = await chat([{ role: "system", content: "You are a concise assistant." }, { role: "user", content: "In one sentence, what is perimenopause?" }], { maxTokens: 80, timeoutMs: 120000 }); setTest(`${out}  (${((performance.now() - t0) / 1000).toFixed(1)} s)`); }
    catch (e) { setTest(`Test failed: ${errorText(e)}`); }
  }

  return (
    <Card title="On-device AI model (WebGPU)" actions={<Badge tone={loaded ? "good" : s.phase === "unsupported" || s.phase === "error" ? "danger" : "neutral"}>{PHASE[s.phase]}</Badge>}>
      <p className="text-sm text-muted">Run a Qwen3 language model inside this browser. Muse sends it only the reviewed answer and the recent conversation, and it runs on your own device. <b>No conversation, symptom or health record is sent to any server</b>, and no account or API key is needed. Muse's safety rules, calculations and cycle predictions stay outside the model.</p>

      <div className="mt-3 rounded-f-sm bg-surface-2 p-3 text-sm" aria-live="polite">
        <div className="font-medium">Device compatibility</div>
        {!d ? <p className="text-muted">Checking…</p> : (
          <ul className="mt-1 space-y-0.5 text-muted">
            <li>WebGPU: <b className="text-ink">{d.adapter ? "available" : d.webgpu ? "present, no adapter" : "not supported"}</b>{d.adapterName && ` · ${d.adapterName}`}</li>
            {d.adapter && <li>16-bit shaders: <b className="text-ink">{d.shaderF16 ? "yes" : "no (uses the larger 32-bit build)"}</b>{d.deviceMemoryGb !== undefined && ` · device memory ≈ ${d.deviceMemoryGb} GB`}</li>}
            {d.software && <li className="text-danger">This is a software (CPU-emulated) GPU. Models will be very slow.</li>}
            {rec && <li>{rec.id ? <>Recommended: <b className="text-ink">{ON_DEVICE_MODELS.find((m) => m.id === rec.id)!.label}</b>. </> : null}{rec.why}</li>}
          </ul>)}
      </div>

      {d?.adapter && <>
        <fieldset className="mt-3 space-y-2" disabled={busy}>
          <legend className="text-sm font-medium">Model</legend>
          {ON_DEVICE_MODELS.map((m) => (
            <label key={m.id} className={`flex gap-3 rounded-f-sm border p-3 text-sm ${choice === m.id ? "border-primary" : "border-line"}`}>
              <input type="radio" name="on-device-model" checked={choice === m.id} onChange={() => setChoice(m.id)} />
              <span><b>{m.label}</b> {rec?.id === m.id && <Badge tone="primary">Recommended</Badge>} {cached[m.id] && <Badge tone="good">Downloaded</Badge>}
                <span className="block text-muted">Download {m.downloadGb.toFixed(2)} GB · needs ≈ {(vramFor(m, !!d.shaderF16) / 1024).toFixed(1)} GB graphics memory · {m.contextTokens.toLocaleString()}-token context</span>
                <span className="block text-muted">{m.note}</span></span>
            </label>))}
        </fieldset>

        {(busy || s.phase === "downloading") && <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label="Model loading progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.progress * 100)}><div className="h-full bg-primary transition-all" style={{ width: `${Math.round(s.progress * 100)}%` }} /></div></div>}
        <p className="mt-2 text-xs text-muted" role="status">{s.detail}{s.tokensPerSecond ? ` · last reply ${s.tokensPerSecond} tokens/s` : ""}</p>

        <div className="mt-3 flex flex-wrap gap-2">
          {!loaded && <Button variant="primary" disabled={busy} onClick={activate}>{cached[choice] ? `Load ${model.label}` : `Download ${model.label} (${model.downloadGb.toFixed(2)} GB) and activate`}</Button>}
          {loaded && <Button onClick={runTest} disabled={s.phase === "generating"}>Run a quick test</Button>}
          {loaded && <Button onClick={() => void unload()}>Unload from memory</Button>}
          {cached[choice] && <Button variant="danger" disabled={busy} onClick={async () => { await removeFromCache(choice); setCached((c) => ({ ...c, [choice]: false })); if (privacy.onDeviceModelId === choice) save({ onDeviceModel: false }); }}>Remove downloaded files</Button>}
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={privacy.onDeviceModel} disabled={!loaded && !privacy.onDeviceModel} onChange={(e) => save({ onDeviceModel: e.target.checked, onDeviceModelId: choice })} /> Use {model.label} on this device to write Muse's replies</label>
        {test && <p className="mt-2 rounded-f-sm bg-surface-2 p-2 text-sm" role="status">{test}</p>}
      </>}

      <div className="mt-3 space-y-2">
        <Notice tone="neutral">Downloading contacts {MODEL_HOSTS.join(" and ")}. Those services see your IP address and which public model you downloaded, never your conversations. Files are cached by the browser so later visits start without downloading again; the browser may clear the cache when storage is low.</Notice>
        {(s.phase === "unsupported" || s.phase === "error") && <Notice>Muse keeps working with its local knowledge engine. It will never switch to a cloud AI service on its own.</Notice>}
        <p className="text-xs text-muted">Model replies are AI-generated and can be wrong; they're checked against Muse's reviewed answer, and any number not in it is rejected.</p>
      </div>
    </Card>
  );
}
