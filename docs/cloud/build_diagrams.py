"""Generates docs/cloud/FEMORA_CLOUD_ARCHITECTURE.html (diagrams are inline SVG)."""
import html, sys
OUT = sys.argv[1]
C = {"user": "#f3ede2", "gh": "#e8eef7", "gcp": "#e6f2ea", "priv": "#fbe9e4", "ink": "#1c1a17", "line": "#5a544b", "acc": "#7c5f2b"}

class S:
    def __init__(s, w, h): s.w, s.h, s.p = w, h, []
    def box(s, x, y, w, h, title, sub="", fill="#fff", bold=True, stroke="#5a544b", dash=False):
        d = ' stroke-dasharray="5 4"' if dash else ""
        s.p.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill}" stroke="{stroke}" stroke-width="1.3"{d}/>')
        lines = sub.split("|") if sub else []
        ty = y + h / 2 - (len(lines) * 7) + (4 if not lines else 0)
        s.p.append(f'<text x="{x+w/2}" y="{ty}" text-anchor="middle" font-size="12.5" font-weight="{700 if bold else 400}" fill="{C["ink"]}">{html.escape(title)}</text>')
        for i, l in enumerate(lines):
            s.p.append(f'<text x="{x+w/2}" y="{ty+15+i*13}" text-anchor="middle" font-size="10.5" fill="#4a453d">{html.escape(l)}</text>')
    def zone(s, x, y, w, h, label, fill):
        s.p.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill}" stroke="#b9b1a2" stroke-width="1"/>')
        s.p.append(f'<text x="{x+12}" y="{y+18}" font-size="11.5" font-weight="700" fill="{C["acc"]}" letter-spacing=".5">{html.escape(label.upper())}</text>')
    def arrow(s, pts, label="", lx=None, ly=None, dash=False, color="#5a544b"):
        d = " ".join(("M" if i == 0 else "L") + f"{x},{y}" for i, (x, y) in enumerate(pts))
        da = ' stroke-dasharray="5 4"' if dash else ""
        s.p.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.5" marker-end="url(#ah)"{da}/>')
        if label:
            if lx is None:
                (x1, y1), (x2, y2) = pts[-2], pts[-1]; lx, ly = (x1 + x2) / 2 + 4, (y1 + y2) / 2 - 4
            for i, l in enumerate(label.split("|")):
                s.p.append(f'<text x="{lx}" y="{ly+i*12}" font-size="10" fill="#3f5139" font-style="italic">{html.escape(l)}</text>')
    def diamond(s, cx, cy, w, h, text):
        s.p.append(f'<polygon points="{cx},{cy-h/2} {cx+w/2},{cy} {cx},{cy+h/2} {cx-w/2},{cy}" fill="#fff7e6" stroke="#7c5f2b" stroke-width="1.3"/>')
        for i, l in enumerate(text.split("|")):
            s.p.append(f'<text x="{cx}" y="{cy-3+i*12-(len(text.split("|"))-1)*6+4}" text-anchor="middle" font-size="10.5" font-weight="600">{html.escape(l)}</text>')
    def svg(s):
        return (f'<svg viewBox="0 0 {s.w} {s.h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif">'
                '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5a544b"/></marker></defs>'
                + "".join(s.p) + "</svg>")

# ---------- 1. Architecture ----------
a = S(1000, 700)
a.zone(10, 10, 230, 680, "Her device", C["user"])
a.box(30, 50, 190, 70, "Web browser", "FEMORA app (React)|data stays on device")
a.box(30, 150, 190, 62, "Local Muse engine", "safety rules · retrieval|reviewed library")
a.box(30, 240, 190, 55, "Google Identity Services", "Sign in with Google")
a.zone(260, 10, 220, 250, "Outside the project", C["gh"])
a.box(280, 45, 180, 50, "GitHub Pages", "static site hosting")
a.box(280, 125, 180, 50, "Google Sign-In", "issues an ID token")
a.box(280, 190, 180, 50, "GitHub Actions", "tests · build · deploy")
a.zone(500, 10, 490, 680, "Google Cloud project · Montréal", C["gcp"])
a.box(520, 45, 210, 80, "Cloud Run: femora-api-staging", "FastAPI · public HTTPS|checks sign-in, limits,|number & dose gates", fill="#fff", stroke="#2f6b46")
a.box(760, 45, 210, 80, "Cloud Run: femora-llm-staging", "Ollama + Qwen3-VL 2B|8 vCPU · 16 GiB · 0→1|PRIVATE (IAM only)", fill=C["priv"], stroke="#a4452c")
a.box(520, 160, 210, 60, "Firestore", "daily & monthly quota counters|(no message text, TTL)")
a.box(760, 160, 210, 60, "Cloud KMS", "seals Epic tokens|(sandbox connector)")
a.box(520, 260, 210, 60, "Artifact Registry", "femora (API) · femora-llm|container images")
a.box(760, 260, 210, 60, "Workload Identity Federation", "GitHub → Google, keyless|no service-account keys")
a.box(520, 345, 210, 60, "Cloud Logging", "metadata only: status,|timings, token counts")
a.box(760, 345, 210, 60, "Cloud Storage", "Terraform state bucket|(versioned, private)")
a.box(520, 440, 450, 30, "Cost guard-rails", bold=True, fill="#fff7e6", stroke="#7c5f2b")
a.box(520, 480, 135, 70, "Cloud Billing budget", "$10 CAD / month|alerts")
a.box(675, 480, 135, 70, "Pub/Sub topic", "femora-budget")
a.box(830, 480, 140, 70, "Cloud Run:", "femora-killswitch|removes API's|invoker access")
a.box(520, 580, 450, 90, "Service accounts (least privilege)", "runtime (API) · llm_runtime · deployer (GitHub) · killswitch · killswitch_push|API may call the LLM; nobody else can. Deployer can push images and deploy only.", bold=True)
a.arrow([(220, 75), (280, 70)], "loads site", 226, 66)
a.arrow([(220, 267), (250, 267), (250, 150), (280, 150)], "sign in", 196, 230)
a.arrow([(220, 112), (520, 112)], "HTTPS + Google ID token (only if she opts in)", 262, 108)
a.arrow([(730, 85), (760, 85)], "IAM", 734, 79)
a.arrow([(625, 125), (625, 160)], "counters", 630, 146)
a.arrow([(370, 240), (370, 290), (520, 290)], "push images", 378, 284)
a.arrow([(460, 232), (745, 232), (745, 290), (760, 290)], "keyless deploy (OIDC)", 540, 246)
a.arrow([(970, 515), (988, 515), (988, 100), (970, 100)])
a.p.append('<text x="984" y="330" font-size="10" fill="#3f5139" font-style="italic" text-anchor="end" transform="rotate(-90 984 330)">kill switch cuts API → model access</text>')
a.arrow([(655, 515), (675, 515)])
a.arrow([(810, 515), (830, 515)])
ARCH = a.svg()

# ---------- 2. Message flow ----------
f = S(1000, 760)
X = 380
f.box(X, 10, 240, 44, "She types a message in Muse", fill=C["user"])
f.arrow([(X+120, 54), (X+120, 76)])
f.box(X, 76, 240, 50, "Local safety rules (first, always)", "emergency · crisis · abuse · doses")
f.arrow([(X+120, 126), (X+120, 150)])
f.diamond(X+120, 180, 230, 60, "Safety concern?")
f.arrow([(X+235, 180), (720, 180)], "yes", 650, 172)
f.box(720, 155, 250, 50, "Safety reply at once", "e.g. call 911 · crisis lines|never sent to the cloud", fill="#fde8e4", stroke="#a4452c")
f.arrow([(X+120, 210), (X+120, 236)], "no", X+126, 228)
f.box(X, 236, 240, 50, "Understand & retrieve", "typos · intent · reviewed library|1,000+ MedlinePlus topics")
f.arrow([(X+120, 286), (X+120, 310)])
f.diamond(X+120, 345, 250, 66, "Reviewed answer|found?")
f.arrow([(X-5, 345), (250, 345), (250, 380)], "yes", 300, 337)
f.arrow([(X+245, 345), (750, 345), (750, 378)], "no", 650, 337)
f.box(120, 380, 260, 56, "Show reviewed answer instantly", "with sources (<0.1 s)", fill="#eef6ee")
f.arrow([(250, 436), (250, 466)])
f.diamond(250, 500, 260, 64, "Cloud model on|& signed in?")
f.arrow([(120, 500), (112, 500)], "no", 104, 492)
f.box(10, 470, 100, 64, "Done", "reviewed|answer stays", fill="#eef6ee")
f.arrow([(250, 532), (250, 575)], "yes", 256, 556)
f.box(100, 575, 300, 62, "API: sign-in · 10/day · 200/day", "rewrite mode: improve the reviewed draft|every number must come from the sources")
f.arrow([(250, 637), (250, 670)])
f.box(100, 670, 300, 60, "Improved answer replaces the draft", "same facts, warmer wording|(draft stays on any error)", fill="#eef6ee")
f.diamond(750, 410, 250, 64, "Cloud model on|& signed in?")
f.arrow([(875, 410), (890, 410)], "no", 868, 400)
f.box(890, 375, 100, 70, "Ask her to", "say a little|more (local)", fill="#fff")
f.arrow([(750, 442), (750, 520)], "yes", 756, 485)
f.box(600, 520, 300, 62, "API: sign-in · limits · open mode", "Qwen answers in its own words|doses & links blocked")
f.arrow([(750, 582), (750, 615)])
f.box(600, 615, 300, 60, "Answer labelled", "\u201cAI-written · not from Muse's|reviewed sources\u201d", fill="#fff7e6", stroke="#7c5f2b")
FLOW = f.svg()

# ---------- 3. Deployment pipeline ----------
d = S(1000, 430)
steps = [("Developer pushes", "branch on GitHub"), ("Pull request CI", "tests · audit ·|Terraform validate"), ("Manual deploy", "workflow_dispatch|(you approve)"),
         ("Keyless sign-in", "GitHub OIDC →|Workload Identity"), ("Build & push", "container image →|Artifact Registry")]
for i, (t, s_) in enumerate(steps):
    d.box(10 + i * 198, 20, 178, 70, t, s_, fill=C["gh"] if i < 4 else C["gcp"])
    if i: d.arrow([(10 + i * 198 - 20, 55), (10 + i * 198, 55)])
d.arrow([(890, 90), (890, 130)])
steps2 = [("Deploy candidate", "new Cloud Run revision|0% traffic, tag 'candidate'"), ("Smoke tests", "health · status ·|auth refuses anonymous"), ]
d.box(780, 130, 210, 70, *steps2[0], fill=C["gcp"])
d.arrow([(780, 165), (720, 165)])
d.box(520, 130, 200, 70, *steps2[1], fill=C["gcp"])
d.arrow([(520, 165), (470, 165)])
d.diamond(380, 165, 180, 70, "Smoke tests|pass?")
d.arrow([(290, 165), (230, 165)], "yes", 250, 157)
d.box(20, 130, 210, 70, "Shift 100% traffic", "new revision goes live|old one kept for rollback", fill="#eef6ee")
d.arrow([(380, 200), (380, 260)], "no", 386, 232)
d.box(270, 260, 220, 60, "Stop: nothing changes", "live revision untouched", fill="#fde8e4", stroke="#a4452c")
d.box(20, 260, 230, 60, "Rollback any time", "rollback_to_revision input|routes traffic back")
d.box(540, 260, 440, 60, "Website (GitHub Pages)", "separate manual workflow: build React app → upload → publish|site reads API address & Google client ID from repo variables")
d.box(20, 345, 960, 70, "Model service (femora-llm)", "separate workflow builds the Ollama image with the pinned Qwen model inside (no download at start-up),|deploys it privately, then runs the benchmark: first token, speed, concurrency, cancel", fill=C["priv"])
DEPLOY = d.svg()

# ---------- 4. Roadmap ----------
r = S(1000, 330)
phases = [("Now · done", "#2f6b46", ["Private Qwen on Cloud Run", "Google sign-in, limits, kill switch", "Instant + open answers", "$0 at demo scale"]),
          ("Next · 0–3 months", "#7c5f2b", ["Fine-tune Qwen (LoRA, Toronto L4)", "Healthcare module", "Accounts (Firebase Auth)", "Epic sandbox on staging"]),
          ("3–6 months", "#3f5a8a", ["iPhone app (Capacitor/SwiftUI)", "Apple HealthKit, Sign in with Apple", "On-device model (MLX/Core ML)", "Clinician review of library"]),
          ("6–12 months", "#6b3f7a", ["Apple Watch & Android/Wear OS", "Health Connect, wearables", "Production project & SLOs", "Privacy & regulatory review"])]
r.p.append('<line x1="20" y1="60" x2="980" y2="60" stroke="#b9b1a2" stroke-width="3"/>')
for i, (t, col, items) in enumerate(phases):
    x = 20 + i * 245
    r.p.append(f'<circle cx="{x+110}" cy="60" r="10" fill="{col}"/>')
    r.p.append(f'<text x="{x+110}" y="35" text-anchor="middle" font-size="13" font-weight="700" fill="{col}">{html.escape(t)}</text>')
    r.p.append(f'<rect x="{x}" y="85" width="225" height="230" rx="10" fill="#fff" stroke="{col}" stroke-width="1.5"/>')
    for j, it in enumerate(items):
        r.p.append(f'<circle cx="{x+16}" cy="{115+j*52}" r="3.5" fill="{col}"/>')
        words, line, ys = it.split(), "", 0
        rows = []
        for w in words:
            if len(line + " " + w) > 28: rows.append(line); line = w
            else: line = (line + " " + w).strip()
        rows.append(line)
        for k, row in enumerate(rows):
            r.p.append(f'<text x="{x+28}" y="{119+j*52+k*14}" font-size="11.5" fill="#1c1a17">{html.escape(row)}</text>')
ROAD = r.svg()

# ---------- 5. Kill switch ----------
k = S(1000, 120)
ks = [("Spending reaches $10 CAD", "Cloud Billing budget"), ("Notification", "Pub/Sub: femora-budget"), ("Kill switch runs", "verified push identity"),
      ("Access removed", "API's invoker binding deleted"), ("Muse keeps working", "on-device engine only")]
for i, (t, s_) in enumerate(ks):
    k.box(10 + i * 198, 20, 178, 70, t, s_, fill="#fff7e6" if i < 4 else "#eef6ee")
    if i: k.arrow([(10 + i * 198 - 20, 55), (10 + i * 198, 55)])
KILL = k.svg()

TEMPLATE = open(sys.argv[2]).read()
open(OUT, "w").write(TEMPLATE.replace("{{ARCH}}", ARCH).replace("{{FLOW}}", FLOW).replace("{{DEPLOY}}", DEPLOY).replace("{{ROAD}}", ROAD).replace("{{KILL}}", KILL))
print("ok")
