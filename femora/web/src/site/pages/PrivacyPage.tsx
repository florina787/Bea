// Privacy policy (/privacy). Every statement here must match what the code does; see docs/PHASE_C_REMOTE_INFERENCE.md
// §5b. DRAFT: needs review by a privacy professional before public launch, and a privacy contact (PRIVACY_CONTACT).
import { Link } from "react-router-dom";
import { SiteLayout, Eyebrow } from "../SiteLayout";
import { usePageMeta } from "../usePageMeta";

export const PRIVACY_UPDATED = "2026-12-09";
/** The person responsible for personal information (Québec Law 25) and the address for privacy requests. Set before launch. */
export const PRIVACY_CONTACT = "";

const SENT = [
  ["Your recent Muse conversation", "Up to the last 12 messages, a short running summary, Muse's reviewed draft answer and the reviewed health information it is based on (at most 16 KB in total)."],
  ["Your Google sign-in token", "A token issued by Google that proves who you are. FEMORA's server reads your Google account ID and e-mail address from it and checks that Google has verified the e-mail. Your name and photo may be inside the token; FEMORA does not use or keep them."],
];

const RETENTION: [string, string, string][] = [
  ["Your conversation and the cloud reply", "Processed in memory to write the reply", "Not stored. Not written to FEMORA's logs."],
  ["Daily usage count", "A one-way code made from your Google account ID (not your e-mail) and today's reply count", "Deleted automatically after 3 days"],
  ["Monthly cost meter", "Total compute cost for the month. No personal information", "Deleted after about 2 months"],
  ["FEMORA's server logs", "Time, request ID, status, timings, reply length, and a code for your account that changes whenever the server restarts. Never your messages, e-mail or token", "Up to 30 days (Google Cloud Logging)"],
  ["Google Cloud request logs", "Kept by Google's platform for every web request: your IP address, browser type, time and the address requested", "Up to 30 days"],
  ["Your sign-in token in your browser", "This browser tab only (session storage)", "Until it expires (at most 1 hour), you sign out or you close the tab"],
];

const PROVIDERS = [
  ["Google Cloud (Montréal, Canada)", "Runs FEMORA's server and the cloud model, and stores the daily counts. Google acts as our service provider."],
  ["Google Sign-In", "Signs you in. Google's own privacy policy applies to your Google account. Google's sign-in service may operate outside Canada."],
  ["GitHub Pages", "Hosts this website. GitHub may log your IP address when you visit. GitHub operates outside Canada."],
  ["OpenFreeMap and OpenStreetMap", "Only if you open the map or search for a city (see Science & trust)."],
];

function H2({ children }: { children: string }) {
  return <h2 className="mt-10 font-display text-3xl">{children}</h2>;
}

export function PrivacyPage() {
  usePageMeta("Privacy policy · FEMORA Muse", "How FEMORA Muse handles your information: on-device by default, optional cloud replies with Google sign-in, what is sent, where it is processed, what is kept and for how long, and your rights.", "/privacy");
  return (
    <SiteLayout>
      <article className="mx-auto max-w-3xl px-5 pb-20 pt-32 text-[15px] leading-relaxed text-[#2c2822]" data-testid="privacy-policy">
        <Eyebrow>Privacy policy</Eyebrow>
        <h1 className="mt-3 font-display text-5xl leading-tight">Your privacy, in plain words.</h1>
        <p className="mt-3 text-sm text-[#5a544b]">Last updated {PRIVACY_UPDATED}. This is a preview service, and this policy is a draft pending review.</p>

        <H2>The short version</H2>
        <ul className="mt-3 list-disc space-y-2 pl-5">
          <li>Everything you record in FEMORA Muse stays on your device. FEMORA has no accounts, no analytics and no advertising trackers.</li>
          <li>Cloud replies are optional and off by default. They need you to sign in with Google <b>and</b> turn them on. You can turn them off at any time.</li>
          <li>When cloud replies are on, your recent Muse conversation is sent to FEMORA's server in Montréal, Canada, to write the reply. FEMORA does not store it or write it to its logs.</li>
          <li>FEMORA keeps only an anonymous daily count of your cloud replies, deleted after 3 days.</li>
          <li>FEMORA Muse is not a medical device and does not give medical advice.</li>
        </ul>

        <H2>Who we are</H2>
        <p className="mt-3">FEMORA Muse is an open-source women's health companion, published at <a className="underline" href="https://github.com/florina787/Bea" rel="noopener">github.com/florina787/Bea</a>. "FEMORA", "we" and "us" in this policy mean the team that runs it.</p>

        <H2>Information that stays on your device</H2>
        <p className="mt-3">Your profile, cycles, symptoms, meals, measurements, reminders, emergency card and Muse conversations are kept in your browser's storage on your device. We never receive them unless you turn on cloud replies, and then only the conversation parts described below. You can export or delete them in the app under Profile &amp; privacy. See <Link className="underline" to="/trust">Science &amp; trust</Link> for details.</p>

        <H2>Optional cloud replies</H2>
        <p className="mt-3">Muse normally answers on your device. You can choose to let FEMORA's private cloud model write the replies instead. Anyone with a Google account can use it, within limits: 10 cloud replies per person per day, a shared daily limit for everyone and a monthly cost cap. When a limit is reached, or the cloud is unavailable, Muse answers on your device.</p>
        <p className="mt-3">Cloud replies need two choices from you, in Settings: turning on the FEMORA server, then signing in with Google and ticking <i>Send my Muse conversation to FEMORA's private cloud model</i>. Untick it, or sign out, to stop. Your choice is saved only on your device.</p>
        <h3 className="mt-5 font-semibold">What is sent, with each cloud reply</h3>
        <dl className="mt-2 space-y-3">{SENT.map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-[#4a443c]">{d}</dd></div>)}</dl>
        <h3 className="mt-5 font-semibold">How it is used</h3>
        <p className="mt-2">Only to write your reply, to check it is you and to apply the usage limits. The cloud model (Qwen3-VL 2B, run by FEMORA, not by a third-party AI company) rewrites Muse's reviewed answer. A sentence containing a number that isn't in FEMORA's reviewed health information is never shown. Your conversation is not used to train any model, is not sold and is not used for advertising.</p>
        <p className="mt-2"><b>Please don't include</b> names, addresses, phone numbers, health card or medical record numbers in your messages.</p>

        <H2>What we keep, and for how long</H2>
        <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr className="border-b border-[#17140f]/15"><th className="py-2 pr-3">What</th><th className="py-2 pr-3">Contents</th><th className="py-2">Kept</th></tr></thead>
          <tbody>{RETENTION.map(([a, b, c]) => <tr key={a} className="border-b border-[#17140f]/10 align-top"><td className="py-2 pr-3 font-medium">{a}</td><td className="py-2 pr-3">{b}</td><td className="py-2">{c}</td></tr>)}</tbody>
        </table></div>

        <H2>Where your information is processed</H2>
        <p className="mt-3">FEMORA's server, the cloud model and the daily counts are in Google Cloud's Montréal region, in Québec, Canada. Some services we rely on operate outside Canada:</p>
        <dl className="mt-2 space-y-3">{PROVIDERS.map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-[#4a443c]">{d}</dd></div>)}</dl>

        <H2>Your choices and rights</H2>
        <p className="mt-3">Under Canadian privacy law (PIPEDA) and, in Québec, the Act respecting the protection of personal information in the private sector (Law 25), you can ask to access or correct personal information we hold about you, withdraw your consent, or ask us to delete it. Because we keep almost nothing, most requests are answered by the table above: your conversation is not stored, and the daily count is anonymous and deleted after 3 days. You can withdraw consent at any time by turning off cloud replies or signing out.</p>
        <p className="mt-3">If you are not satisfied with our answer, you can complain to the Office of the Privacy Commissioner of Canada or, in Québec, the Commission d'accès à l'information.</p>

        <H2>Age</H2>
        <p className="mt-3">Cloud replies are intended for adults aged 18 or over.</p>

        <H2>Health information and safety</H2>
        <p className="mt-3">FEMORA Muse gives general information, not medical advice, diagnosis or treatment. In an emergency, call your local emergency number.</p>

        <H2>Security</H2>
        <p className="mt-3">Connections are encrypted (HTTPS). The cloud model is private: only FEMORA's server can call it. Every cloud request must carry a valid Google sign-in. Usage limits and an automatic budget cut-off protect the service. No system is perfectly secure; if a breach affecting you occurs, we will notify you and the authorities as the law requires.</p>

        <H2>Changes</H2>
        <p className="mt-3">We will update this page when our practices change, and change the date at the top.</p>

        <H2>Contact</H2>
        <p className="mt-3" data-testid="privacy-contact">{PRIVACY_CONTACT
          ? <>Privacy questions and requests: <a className="underline" href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a>.</>
          : <>A privacy contact will be published here before cloud replies open to the public. Please don't post health information in public GitHub issues.</>}</p>
      </article>
    </SiteLayout>
  );
}
