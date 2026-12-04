<img src="femora/docs/media/banner.svg" alt="FEMORA Muse: a companion that walks beside you. Women's health, menopause and life." width="100%">

# FEMORA Muse

**Every woman's journey deserves to be understood.**

Meet Muse, a private wellness companion for women's health, menopause and life. It listens first, remembers what you choose to share, asks at most one useful question, and never pretends to be a doctor.

![Tests](https://img.shields.io/badge/tests-215%20passing-2f6a4a?style=for-the-badge)
![Muse evaluation](https://img.shields.io/badge/Muse%20evaluation-221%2F221%20scenarios-7c5f2b?style=for-the-badge)
![Latency](https://img.shields.io/badge/p95%20per%20turn-%E2%89%881%20ms-17140f?style=for-the-badge)
![Secrets in build](https://img.shields.io/badge/secrets%20in%20build-0-2f6a4a?style=for-the-badge)

**[🌐 Website & demo](https://florina787.github.io/Bea/) · [💬 Talk to Muse](https://florina787.github.io/Bea/app/copilot) · [🏛 Architecture showcase](https://florina787.github.io/Bea/architecture/) · [⌚ Wearable ecosystem](https://florina787.github.io/Bea/architecture/wearables/) · [📖 Full story](femora/README.md)**

<p align="center"><img src="femora/docs/media/muse-landing.gif" alt="FEMORA Muse homepage: onyx and champagne hero with the line 'A companion that walks beside you'" width="88%"></p>

---

## 💬 A conversation that remembers

<p align="center"><img src="femora/docs/media/muse-conversation.gif" alt="Talking to Muse: she says she wakes at night and her periods are becoming irregular; Muse answers about sleep and asks how long it has been. She says she is 46 and it has been six months; Muse notes her age and asks how much she sleeps. She asks whether this means she is in menopause; Muse explains menopause is confirmed after 12 months without a period and suggests next steps" width="88%"></p>

- **Remembers.** Muse keeps her age, how long it's been and the topic across turns, and never asks for something she already said.
- **One question at most.** Each possible question is scored for usefulness, safety value and intrusiveness before it's asked.
- **Honest.** Answers come from a reviewed library with 34 public sources (WHO, NHS, NICE and others). Research is shown as a *population figure, not a prediction for you*.
- **Safety first.** Crisis language, emergencies and urgent symptoms always lead to real help before anything else.
- **No AI model, no network.** On this site, Muse is a local knowledge engine running in your browser. Conversations stay in the tab unless you choose to keep them.

### How Muse thinks

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f4efe6','primaryBorderColor':'#7c5f2b','primaryTextColor':'#17140f','lineColor':'#7c5f2b','fontFamily':'Georgia'}}}%%
flowchart LR
    U([Her message]) --> S{Safety<br/>runs first}
    S -- crisis / emergency / urgent --> H[Real help:<br/>local numbers, clinician]
    S -- safe --> X[Read facts:<br/>age, duration, sleep…]
    X --> R[Find reviewed<br/>knowledge + sources]
    R --> I[Intent &<br/>context]
    I --> F{Ask one<br/>question?}
    F --> P[Compose answer]
    P --> Q[Quality checks:<br/>one question, no echo,<br/>no invented numbers]
    Q --> A([Muse replies])
    Q -.-> M[(Opt-in metrics<br/>no message text)]
```

### Tested on whole conversations

A suite of 221 scenarios (305 turns) plays real conversations through the engine before every deploy. On every turn it checks for at most one question, no repeated questions, valid sources and no invented numbers.

```mermaid
%%{init: {'theme':'base','themeVariables':{'xyChart':{'plotColorPalette':'#7c5f2b'}}}}%%
xychart-beta
    title "Muse evaluation scenarios by area (221/221 passing)"
    x-axis ["Safety & crisis", "Everyday & general health", "Multi-turn context", "Cycles & menopause", "Feelings & plans", "Symptom interview"]
    y-axis "Scenarios" 0 --> 70
    bar [45, 49, 31, 19, 13, 64]
```

```mermaid
%%{init: {'theme':'base','themeVariables':{'pie1':'#17140f','pie2':'#7c5f2b','pie3':'#2f6a4a','pie4':'#b5654a','pie5':'#6b645a','pie6':'#d7b57a','pie7':'#4a3c28','pie8':'#3b5b8c','pie9':'#6b4c8a','pie10':'#a3542c','pie11':'#8a8170','pieTitleTextSize':'20px','pieSectionTextColor':'#f7f1e6','fontFamily':'Georgia'}}}%%
pie showData title 215 automated tests
    "Companion quality" : 34
    "Planner, notifications, MedScan, discovery" : 30
    "Muse engine" : 25
    "Website & app flows" : 24
    "Journey & forecasting" : 22
    "Architecture showcase" : 13
    "Guardian & health dashboard" : 12
    "Sisterhood & onboarding" : 12
    "Conversation routing" : 11
    "Nutrition" : 6
    "Muse evaluation suites" : 2
    "General health library" : 5
    "Menopause intelligence" : 19
```

---

## 🏛 Architecture showcase

<p align="center"><img src="femora/docs/media/architecture-showcase.gif" alt="The architecture showcase: an isometric stack of 13 layers with animated data flowing through them, then the wearable ecosystem map switching between built-today and planned views and highlighting Oura's path through vendor cloud adapters and the secure backend" width="88%"></p>

**[FEMORA — Connected Women's Health Intelligence](https://florina787.github.io/Bea/architecture/)** is a 14-section leadership deck you can scroll or present full-screen (with speaker notes):

- a 3D architecture with 13 layers;
- Clinical Lens on a synthetic lab report;
- a live Muse demo;
- how women can reach their own records in 7 regions;
- research datasets and their licences;
- privacy and governance;
- a cost calculator;
- a roadmap with go/no-go gates;
- the decisions leadership needs to make.

**[The wearable ecosystem](https://florina787.github.io/Bea/architecture/wearables/)** maps 11 device routes. Every capability comes from the vendor's own documentation, with a source link and a verification date. Anything not found there is marked *not verified*.

Every part of the platform carries an honest status:

```mermaid
%%{init: {'theme':'base','themeVariables':{'pie1':'#2f6a4a','pie2':'#7c5f2b','pie3':'#3b5b8c','pie4':'#a3542c','pie5':'#6a6a6a','pieTitleTextSize':'18px','pieSectionTextColor':'#f7f1e6','fontFamily':'Georgia'}}}%%
pie showData title The 13 architecture layers today
    "Implemented" : 5
    "Demonstration (synthetic data)" : 2
    "Backend required" : 4
    "External approval required" : 1
    "Research required" : 1
```

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Georgia','cScale0':'#2f6a4a','cScale1':'#3b5b8c','cScale2':'#6b4c8a','cScale3':'#7c5f2b','cScale4':'#a3542c','cScale5':'#a3542c','cScale6':'#6a6a6a','cScaleLabel0':'#ffffff','cScaleLabel1':'#ffffff','cScaleLabel2':'#ffffff','cScaleLabel3':'#ffffff','cScaleLabel4':'#ffffff','cScaleLabel5':'#ffffff','cScaleLabel6':'#ffffff'}}}%%
timeline
    title Roadmap: each phase starts only when the previous go/no-go passes
    Phase 0 · today : Muse engine, safety, evaluation : Public web app, synthetic demos
    Phase 1 : Secure backend : Accounts, consent, encrypted storage
    Phase 2 : iOS & Android apps : Apple Health, Health Connect
    Phase 3 : Clinical Lens in production : Lab reports she uploads
    Phase 4 : Selected wearable vendor APIs : After vendor approval
    Phase 5 : Clinical record networks : Patient-authorised access only
    Phase 6 : Wearable expansion : Only with documented routes
```

---

## ✦ Inside the app

<table>
<tr>
<td width="50%"><img src="femora/docs/media/muse-journey.gif" alt="Journey page: cycle calendar, pattern notes, next-period forecast with range, age-in-context curve from national data, cycle-length and symptom charts"><br><sub><b>Menopause journey.</b> Cycles, symptoms and a forecast that shows its range.</sub></td>
<td width="50%"><img src="femora/docs/media/muse-food.gif" alt="Typing meals in plain language; the energy donut, sugar percentage gauge and weekly goal chart update"><br><sub><b>Food & nutrition.</b> Meals in plain language; numbers calculated by code, not guessed.</sub></td>
</tr>
<tr>
<td width="50%"><img src="femora/docs/media/muse-guardian.gif" alt="Guardian page: red emergency panel with Call 911 and SOS to my people, message draft with optional location, trusted contacts and check-ins"><br><sub><b>Guardian.</b> Emergency help and trusted people, one tap away.</sub></td>
<td width="50%"><img src="femora/docs/media/muse-sisterhood.gif" alt="World map with clustered markers; selecting the British Menopause Society zooms to the UK with a verified detail card"><br><sub><b>Sisterhood.</b> Verified menopause organisations on a map; her location is never shown.</sub></td>
</tr>
</table>

### Population context, never a prediction

<p align="center"><img src="femora/docs/media/chart-menopause-curve.svg" alt="Survey-weighted curve of the share of women who had reached natural menopause by age, from near 0% at 35 to near 100% at 60, crossing 50% at age 51" width="100%"><br><sub>From public CDC NHANES 2013–2018 data (4,640 women). Muse shows it as a population figure, never as a prediction for one woman.</sub></p>

### Fast on every page

<p align="center"><img src="femora/docs/media/chart-lighthouse.svg" alt="Lighthouse performance per page on mobile and desktop; accessibility, best practices and SEO are 100 on every page" width="100%"></p>

---

## 📚 Docs

| | |
|---|---|
| [femora/README.md](femora/README.md) | The full story, features and data |
| [MUSE_ENGINE.md](femora/docs/MUSE_ENGINE.md) | How Muse works, storage, providers, latency, evaluation |
| [ARCHITECTURE_SHOWCASE.md](femora/docs/ARCHITECTURE_SHOWCASE.md) | The leadership showcase and the rules its content follows |
| [WEBSITE.md](femora/docs/WEBSITE.md) | Launch website notes |

FEMORA Muse is a wellbeing companion, not a medical device. It does not diagnose or treat, and it has not been clinically validated. The public site uses synthetic sample data only and holds no real health records. GitHub Pages hosts this demonstration; it is not intended for commercial SaaS.

---
Created by Florina Regius · florinaregius@yahoo.com
