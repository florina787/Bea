// Shows which model writes Muse's replies right now. For the on-device model it follows the live loading state.
import { Badge } from "../../components/ui";
import type { MuseProvider } from "../providers/types";
import { useOnDeviceState } from "./useOnDeviceState";

export function ProviderBadge({ provider }: { provider: MuseProvider }) {
  const s = useOnDeviceState();
  if (provider.meta.kind === "local") return <Badge tone="neutral" title={provider.meta.label}>Local knowledge engine · no AI model</Badge>;
  if (provider.meta.kind !== "on-device") return <Badge tone="good" title={provider.meta.label}>{provider.meta.label}</Badge>;
  const m = provider.meta.model;
  if (s.phase === "ready" || s.phase === "generating") return <Badge tone="good" title="Runs in this browser with WebGPU. Conversations stay on this device.">{m} on this device{s.phase === "generating" ? " · writing…" : ""}</Badge>;
  if (s.phase === "downloading" || s.phase === "initialising") return <Badge tone="warn" title={s.detail}>{m} loading {Math.round(s.progress * 100)}% · local engine meanwhile</Badge>;
  return <Badge tone="neutral" title={s.detail}>Local knowledge engine · {m} not loaded</Badge>;
}
