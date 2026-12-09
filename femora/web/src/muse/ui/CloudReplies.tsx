// Consent and sign-in for FEMORA's private cloud model (Phase C, public staging). Anyone with a Google account can use it,
// within usage limits; there is no invitation list. Shown only when a configured staging server says cloud replies are
// permitted. Nothing is sent until the person signs in with Google AND ticks the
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
      <b>FEMORA private cloud model (public preview)</b>
      <p className="mt-1 text-xs text-muted">
        Anyone with a Google account can use it: sign in with Google, then turn it on below. No invitation is needed. Usage is
        limited to 10 cloud replies per person per day, with a shared daily limit for everyone and a monthly cost cap; when a limit
        is reached, Muse answers on this device instead.
      </p>
      <p className="mt-1 text-xs text-muted" data-testid="cloud-privacy">
        Qwen3-VL 2B runs privately on FEMORA's Google Cloud project in Montréal, Canada. When it's on, your recent Muse messages are
        sent there to write the reply; FEMORA does not store them or write them to its logs. Google sign-in tells FEMORA's server your
        account ID and e-mail so it can check who you are and count your daily replies; FEMORA keeps only an anonymous daily count.
        The model only rephrases Muse's reviewed answer, and a sentence with a number that isn't in FEMORA's reviewed knowledge is
        never shown. This is general information, not medical advice. Please don't include names, contact details or medical record
        numbers. <a className="underline" href={`${import.meta.env.BASE_URL}privacy/`} target="_blank" rel="noopener">Privacy policy</a>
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
