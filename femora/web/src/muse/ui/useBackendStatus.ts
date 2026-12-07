// Staging connection status for the UI. Checks run once when Muse opens (autoCheck; only if a server is configured AND
// the person enabled staging checks), when they switch checks on, or when they press "Check connection". No polling. Checks never block Muse:
// they run in the background and the chat never waits for them.
import { useCallback, useEffect, useState } from "react";
import { stagingConnection } from "../providers/registry";
import { MESSAGES, type BackendConnection, type ConnectionSnapshot } from "../providers/backendConnection";
import { loadPrivacy, savePrivacy } from "../storage/privacy";

export function useBackendStatus(opts: { autoCheck?: boolean; connection?: BackendConnection } = {}) {
  const conn = opts.connection ?? stagingConnection;
  const configured = !!conn.url;
  const [enabled, setEnabledState] = useState(() => loadPrivacy().stagingChecks);
  const [snap, setSnap] = useState<ConnectionSnapshot>(() => conn.snapshot());
  useEffect(() => conn.subscribe(setSnap), [conn]);

  useEffect(() => {
    if (!opts.autoCheck || !configured || !enabled) return;
    void conn.check();   // fire and forget (bounded by its own timeout); uses the cache and circuit breaker
  }, [opts.autoCheck, configured, enabled, conn]);

  const setEnabled = useCallback((on: boolean) => {
    savePrivacy({ ...loadPrivacy(), stagingChecks: on });
    setEnabledState(on);
    if (on) void conn.check({ force: true });   // the person just asked for it: one check
    else conn.reset();                           // forget any cached status immediately
  }, [conn]);
  const check = useCallback(() => (configured && enabled ? conn.check({ force: true }) : Promise.resolve(conn.snapshot())), [configured, enabled, conn]);

  const shown: ConnectionSnapshot = !configured ? { state: "not-configured", message: MESSAGES["not-configured"], inferencePermitted: false }
    : !enabled ? { state: "off", message: MESSAGES.off, inferencePermitted: false } : snap;
  return { configured, enabled, setEnabled, snapshot: shown, check, host: conn.url ? new URL(conn.url).host : undefined };
}
