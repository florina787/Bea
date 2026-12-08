// Consent and sign-in for FEMORA's private cloud model (Phase C, staging leadership trial). Shown only when a configured
// staging server says cloud replies are permitted. Nothing is sent until the person signs in with Google AND ticks the
// consent box; either can be undone at any time, and Muse falls back to this device whenever the cloud can't answer.
import { useEffect, useRef, useState } from "react";
import { currentUser, onSignInChange, renderSignInButton, signInConfigured, signOut } from "../../lib/googleSignIn";
import { loadPrivacy, savePrivacy } from "../storage/privacy";

export function CloudReplies() {
  const [user, setUser] = useState(currentUser);
  const [consent, setConsent] = useState(() => loadPrivacy().hostedModel);
  const [err, setErr] = useState("");
  const btn = useRef<HTMLDivElement>(null);
  useEffect(() => onSignInChange(() => setUser(currentUser())), []);
  useEffect(() => {
    if (user || !btn.current || !signInConfigured()) return;
    renderSignInButton(btn.current).catch((e: unknown) => setErr(e instanceof Error ? e.message : "Sign-in couldn't load."));
  }, [user]);
  const set = (on: boolean) => { savePrivacy({ ...loadPrivacy(), hostedModel: on }); setConsent(on); };

  return (
    <div className="mt-4 rounded-lg border border-line p-3 text-sm" data-testid="cloud-replies">
      <b>FEMORA private cloud model (leadership trial)</b>
      <p className="mt-1 text-xs text-muted">
        Qwen3-VL 2B running privately on FEMORA's Google Cloud project in Montréal. It only rephrases Muse's reviewed answer; a sentence
        with a number that isn't in FEMORA's reviewed knowledge is never shown. Your messages are processed to produce the reply and are not
        stored or logged by FEMORA. Only invited accounts can use it, with a daily limit.
      </p>
      {!signInConfigured() ? <p className="mt-2 text-xs">Sign-in isn't configured on this build.</p>
        : user ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <span>Signed in as <b>{user.email}</b></span>
            <button type="button" className="underline" onClick={() => { signOut(); }}>Sign out</button>
          </div>
        ) : <div className="mt-2" ref={btn} data-testid="google-signin" />}
      {err && <p className="mt-1 text-xs" role="alert">{err}</p>}
      <label className="mt-2 flex items-center gap-2">
        <input type="checkbox" checked={consent} disabled={!user} onChange={(e) => set(e.target.checked)} />
        Send my Muse conversation to FEMORA's private cloud model
      </label>
      <p className="mt-1 text-xs text-muted" role="status">
        {!user ? "Sign in first. Until then, Muse answers on this device."
          : consent ? "On: Muse uses the cloud model, and answers on this device if it's unavailable or a limit is reached."
          : "Off: your conversation stays on this device."}
      </p>
    </div>
  );
}
