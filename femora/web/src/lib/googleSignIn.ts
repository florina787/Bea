// "Sign in with Google" (Google Identity Services) for features that need to know who you are (the Epic sandbox
// connector). Only builds configured with VITE_GOOGLE_CLIENT_ID load Google's script; the public GitHub Pages build
// has none and never contacts Google. The ID token is kept in this tab's sessionStorage until it expires (≤ 1 hour)
// so the Epic sign-in round trip doesn't require signing in again; it is sent only to the FEMORA server.
export const GOOGLE_CLIENT_ID = ((import.meta.env?.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? "").trim();
const GIS_SRC = "https://accounts.google.com/gsi/client";
const K = "femora.google.idtoken";

export interface GoogleUser { email: string; exp: number; token: string }
type Gis = { accounts: { id: {
  initialize(o: { client_id: string; callback: (r: { credential: string }) => void; auto_select?: boolean; ux_mode?: string; use_fedcm_for_prompt?: boolean }): void;
  renderButton(el: HTMLElement, o: Record<string, string>): void;
  disableAutoSelect(): void;
} } };
declare global { interface Window { google?: Gis } }

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());
export const onSignInChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const signInConfigured = () => !!GOOGLE_CLIENT_ID;

function decode(token: string): GoogleUser | null {
  try {
    const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { email?: string; exp?: number };
    return p.email && p.exp ? { email: p.email, exp: p.exp, token } : null;
  } catch { return null; }
}

export function currentUser(): GoogleUser | null {
  const u = decode(sessionStorage.getItem(K) ?? "");
  if (u && u.exp * 1000 - Date.now() > 60_000) return u;
  if (u) sessionStorage.removeItem(K);
  return null;
}

export function signOut() {
  sessionStorage.removeItem(K);
  window.google?.accounts.id.disableAutoSelect();
  notify();
}

let loading: Promise<void> | null = null;
function load(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = GIS_SRC; s.async = true; s.referrerPolicy = "no-referrer";
    s.onload = () => resolve(); s.onerror = () => { loading = null; reject(new Error("Google sign-in couldn't load.")); };
    document.head.appendChild(s);
  });
  return loading;
}

/** Renders Google's own sign-in button into `el`. */
export async function renderSignInButton(el: HTMLElement): Promise<void> {
  if (!GOOGLE_CLIENT_ID) throw new Error("Sign-in isn't configured on this build.");
  await load();
  const id = window.google!.accounts.id;
  id.initialize({ client_id: GOOGLE_CLIENT_ID, auto_select: false, use_fedcm_for_prompt: true, callback: (r) => {
    if (decode(r.credential)) { sessionStorage.setItem(K, r.credential); notify(); }
  } });
  id.renderButton(el, { theme: "outline", size: "large", text: "signin_with", shape: "pill" });
}
