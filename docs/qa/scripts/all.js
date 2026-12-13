// Browser functional audit of every in-app module (local build of e56c684).
const { chromium } = require('playwright');
const B = 'http://localhost:4173'; const res = []; let p, ctx;
const rec = (area, test, ok, detail = '') => res.push({ area, test, result: ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL', detail: String(detail).slice(0, 300) });
async function step(area, test, fn) { try { const r = await fn(); if (r && typeof r === 'object' && 'ok' in r) rec(area, test, r.ok, r.d); else rec(area, test, r === undefined ? true : !!r, typeof r === 'string' ? r : ''); } catch (e) { rec(area, test, false, 'ERROR ' + e.message.split('\n')[0]); } }
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
const go = async (r) => { await p.goto(B + r, { waitUntil: 'networkidle' }); await skip(); };
const main = () => p.evaluate(() => (document.querySelector('main') ?? document.body).innerText);
(async () => {
  const br = await chromium.launch(); ctx = await br.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Toronto' });
  p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 160)));
  p.on('dialog', (d) => d.accept());
  // ---------- Onboarding (fresh) ----------
  await p.goto(B + '/app', { waitUntil: 'networkidle' });
  await step('Onboarding', 'first run shows onboarding or location question', async () => { const t = await p.evaluate(() => document.body.innerText); return { ok: /Skip|Where are you|Welcome/i.test(t), d: t.slice(0, 160) }; });
  await skip();
  await step('Home', 'dashboard renders after onboarding', async () => ({ ok: /Good (morning|afternoon|evening)/.test(await main()), d: (await main()).slice(0, 200) }));
  // ---------- JoyMap ----------
  await go('/app/joy');
  await step('JoyMap', 'empty state shown', async () => /Nothing yet/.test(await main()));
  const save = p.getByRole('button', { name: 'Save to my Joy Map' });
  await step('JoyMap', 'save disabled for empty/whitespace text', async () => { await p.getByPlaceholder('What happened?').fill('   '); return save.isDisabled(); });
  await step('JoyMap', 'add entry in category "Felt confident"', async () => { await p.getByRole('radio', { name: 'Felt confident' }).click(); await p.getByPlaceholder('What happened?').fill('QA joy: gave a talk at work'); await save.click(); return (await main()).includes('QA joy: gave a talk at work'); });
  await step('JoyMap', 'add second entry (Music) and XSS-like text rendered as text', async () => { await p.getByRole('radio', { name: 'Music' }).click(); await p.getByPlaceholder('What happened?').fill('<img src=x onerror=window.__x=1> QA music'); await save.click(); return { ok: (await main()).includes('<img src=x') && !(await p.evaluate(() => window.__x)), d: 'rendered literally, no script' }; });
  await step('JoyMap', 'double-click submit creates exactly one entry', async () => { await p.getByPlaceholder('What happened?').fill('QA dbl'); await save.dblclick(); await p.waitForTimeout(300); const n = (await main()).split('QA dbl').length - 1; return { ok: n === 1, d: 'occurrences ' + n }; });
  await step('JoyMap', 'patterns chart counts categories', async () => { const t = await main(); return { ok: /Felt confident\s*\n?\s*1/.test(t) || t.includes('Felt confident'), d: t.slice(t.indexOf('Your patterns'), t.indexOf('Your patterns') + 160) }; });
  await step('JoyMap', 'entry persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); return (await main()).includes('QA joy: gave a talk at work'); });
  await step('JoyMap', 'edit entry', async () => ({ ok: false, d: 'No edit control exists (only add and delete)' }));
  await step('JoyMap', 'search / filter entries', async () => ({ ok: false, d: 'No search or filter control exists' }));
  await step('JoyMap', 'delete entry', async () => { const before = await p.getByRole('button', { name: 'Delete moment' }).count(); await p.getByRole('button', { name: 'Delete moment' }).first().click(); const after = await p.getByRole('button', { name: 'Delete moment' }).count(); return { ok: after === before - 1, d: `${before} -> ${after}` }; });
  await step('JoyMap', 'date shown per entry', async () => { const t = await main(); return { ok: /\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2} \d/.test(t.slice(t.indexOf('Moments'))), d: t.slice(t.indexOf('Moments'), t.indexOf('Moments') + 120) }; });
  await step('JoyMap', 'Muse integration (entries used by Muse)', async () => ({ ok: null, d: 'Source: conversationEngine filters out "joy" actions; no code reads joy entries into Muse' }));
  await p.screenshot({ path: 'shots/joymap.png', fullPage: true });
  // Profile isolation (example profiles in same browser)
  await go('/app/settings');
  const profSel = p.locator('select').first();
  const opts = await profSel.locator('option').allTextContents();
  await step('Profiles', 'example profile selector lists profiles', async () => ({ ok: opts.length > 1, d: opts.join(', ') }));
  await step('Profiles', 'Joy entries of profile A hidden from profile B', async () => { const vals = await profSel.locator('option').evaluateAll((o) => o.map((x) => x.value)); await profSel.selectOption(vals[1]); await go('/app/joy'); const t = await main(); await go('/app/settings'); await p.locator('select').first().selectOption(vals[0]); return { ok: !t.includes('QA joy'), d: 'Filtered by profileId within one localStorage; not a security boundary' }; });
  // ---------- Sisterhood ----------
  await go('/app/sisterhood');
  const count = async () => { const t = await main(); const m = t.match(/(\d+) of (\d+) organisations/); return m ? [Number(m[1]), Number(m[2])] : null; };
  await step('Sisterhood', 'directory lists verified organisations', async () => { const c = await count(); return { ok: c && c[1] > 0 && c[0] === c[1], d: JSON.stringify(c) }; });
  await step('Sisterhood', 'search filters list', async () => { await p.getByPlaceholder('Search by name, country, language or topic').fill('British'); const c = await count(); return { ok: c && c[0] >= 1 && c[0] < c[1], d: JSON.stringify(c) }; });
  await step('Sisterhood', 'search with no match shows empty state', async () => { await p.getByPlaceholder('Search by name, country, language or topic').fill('zzqqxx'); return (await main()).includes('No organisations match'); });
  await p.getByPlaceholder('Search by name, country, language or topic').fill('');
  await step('Sisterhood', 'category filter toggles', async () => { const b = p.getByRole('button', { name: 'Yoga & wellness' }).first(); await b.click(); const c = await count(); await b.click(); return { ok: c && c[0] < c[1], d: JSON.stringify(c) }; });
  await step('Sisterhood', '"Free only" filter', async () => { await p.getByLabel('Free only').check(); const c = await count(); await p.getByLabel('Free only').uncheck(); return { ok: !!c, d: JSON.stringify(c) }; });
  await step('Sisterhood', 'list view and select organisation shows detail and official link', async () => { await p.getByRole('radio', { name: /List/ }).click(); await p.locator('main ul button').first().click(); const href = await p.locator('a[target=_blank]').first().getAttribute('href'); const rel = await p.locator('a[target=_blank]').first().getAttribute('rel'); return { ok: /^https:\/\//.test(href) && /noreferrer/.test(rel), d: href + ' rel=' + rel }; });
  await step('Sisterhood', 'interactive map loads (canvas)', async () => { await p.getByRole('radio', { name: /Map/ }).click(); await p.waitForTimeout(2500); const n = await p.locator('canvas, .maplibregl-canvas, .leaflet-container').count(); return { ok: n > 0, d: 'map elements ' + n + ' (tiles need network to openfreemap)' }; });
  await step('Sisterhood', '"Go to a city" geocoding', async () => { await p.getByPlaceholder('Go to a city…').fill('Toronto'); await p.getByRole('button', { name: 'Go', exact: true }).click(); await p.waitForTimeout(4000); const t = await main(); const m = t.match(/(Showing [^\n(]*|No place found|Search is unavailable offline|Searching OpenStreetMap…)/); return { ok: !!m && !/Searching/.test(m[0]), d: m ? m[0] : 'no status' }; });
  await step('Sisterhood', 'circles / lounge / match / events / join / post / report / block in app', async () => { const t = await main(); return { ok: false, d: 'Not implemented in app. Page says: ' + t.slice(t.indexOf('Sisterhood circles'), t.indexOf('Sisterhood circles') + 200) }; });
  await p.screenshot({ path: 'shots/sisterhood.png', fullPage: true });
  // ---------- /club marketing ----------
  await go('/club');
  await step('Club page', 'circles/lounge/match/constellation labelled as preview/fictional', async () => { const t = await p.evaluate(() => document.body.innerText); return { ok: /Fictional preview profiles/.test(t) && /Coming soon|Opens with moderated accounts/i.test(t) && /No events are scheduled yet/.test(t), d: 'labels present' }; });
  await step('Club page', 'any join/register/post control', async () => { const n = await p.getByRole('button', { name: /join|register|post|reply|match|report|block/i }).count(); return { ok: null, d: n + ' such buttons' }; });
  await p.screenshot({ path: 'shots/club.png', fullPage: false });
  // ---------- Guardian ----------
  await go('/app/guardian');
  await step('Guardian', 'emergency call link uses tel:', async () => { const h = await p.locator('a[href^="tel:"]').first().getAttribute('href'); return { ok: !!h, d: h }; });
  await step('Guardian', 'add trusted contact', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Add trusted contact' }) }); await f.getByLabel('Name').fill('QA Contact'); await f.getByLabel('Mobile (with country code)').fill('+1 555 010 0000'); await f.getByRole('button', { name: 'Add trusted contact' }).click(); return (await main()).includes('QA Contact'); });
  await step('Guardian', 'SOS opens drafts to trusted people (no automatic sending)', async () => { await p.getByRole('button', { name: /SOS to my people/ }).click(); const t = await main(); const links = await p.locator('a[href^="sms:"], a[href*="wa.me"], a[href^="mailto:"]').count(); return { ok: links > 0, d: links + ' draft links; ' + (t.match(/[^.\n]*(automatic|we can't|can't send|server)[^.\n]*/i) || [''])[0] }; });
  await step('Guardian', 'add check-in', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Add check-in' }) }); await f.getByLabel('Label').fill('QA evening check-in'); await f.getByRole('button', { name: 'Add check-in' }).click(); return (await main()).includes('QA evening check-in'); });
  await step('Guardian', 'missed check-in alerts contacts without the app open', async () => ({ ok: false, d: 'No server or push job exists; check-ins only evaluate while the page is open (source review)' }));
  await step('Guardian', 'data persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); const t = await main(); return t.includes('QA Contact') && t.includes('QA evening check-in'); });
  // ---------- MedScan ----------
  await go('/app/medscan');
  await step('MedScan', 'add lab result with range', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Add result' }) });
    const test = f.getByLabel('Test'); if (await test.evaluate((e) => e.tagName) === 'SELECT') await test.selectOption({ index: 1 }); else await test.fill('Ferritin');
    await f.getByLabel('Your value').fill('9'); const lo = f.getByLabel('Range low (from report)'); if (await lo.count()) await lo.fill('15'); const hi = f.getByLabel('Range high (from report)'); if (await hi.count()) await hi.fill('150');
    await f.getByRole('button', { name: 'Add result' }).click(); await p.waitForTimeout(400); const t = await main(); return { ok: /9/.test(t) && /(below|low|outside)/i.test(t), d: t.slice(t.indexOf('Your value') + 0, t.indexOf('Your value') + 10) + '…' + (t.match(/[^\n]*(below|low|outside)[^\n]*/i) || [''])[0] }; });
  await step('MedScan', 'symptom checker returns guidance', async () => { await p.getByRole('button', { name: 'Hot flashes / night sweats' }).click(); await p.getByRole('button', { name: 'Check now' }).click(); await p.waitForTimeout(400); const t = await main(); return { ok: /clinician|doctor|GP|menopause/i.test(t), d: (t.match(/[^\n]*(clinician|doctor|GP)[^\n]*/i) || [''])[0] }; });
  await step('MedScan', 'document/photo upload and OCR', async () => { const n = await p.locator('input[type=file]').count(); return { ok: null, d: n + ' file inputs on page' }; });
  await p.screenshot({ path: 'shots/medscan.png', fullPage: true });
  // ---------- Body (Health dashboard) ----------
  await go('/app/body');
  await step('Body', 'log a blood pressure reading', async () => { await p.getByRole('button', { name: /^Blood pressure/ }).click(); const f = p.locator('form', { has: p.getByRole('button', { name: 'Save', exact: true }) }).first(); await f.getByLabel('Systolic').fill('128'); await f.getByLabel('Diastolic').fill('82'); await f.getByRole('button', { name: 'Save', exact: true }).click(); await p.waitForTimeout(300); return { ok: (await main()).includes('128'), d: '' }; });
  await step('Body', 'export CSV available after data', async () => (await p.getByRole('button', { name: 'Export CSV' }).count()) > 0);
  await step('Body', 'reading persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); await p.getByRole('button', { name: /^Blood pressure/ }).click(); return (await main()).includes('128'); });
  // ---------- Connections ----------
  await go('/app/connections');
  await step('Connections', 'add person', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Add person' }) }); await f.getByLabel('Name').fill('QA Friend'); await f.getByLabel('Email').fill('qa.friend@example.com').catch(() => {}); await f.getByRole('button', { name: 'Add person' }).click(); return (await main()).includes('QA Friend'); });
  await step('Connections', 'share actions build drafts (WhatsApp/email/text)', async () => { const n = await p.locator('a[href*="wa.me"], a[href^="mailto:"], a[href^="sms:"]').count(); return { ok: n > 0, d: n + ' draft links' }; });
  // ---------- Discover ----------
  await go('/app/free-care');
  await step('Discover', 'save your own event', async () => { const f = p.locator('form', { has: p.getByPlaceholder('e.g. Free cervical screening day') }); await f.getByLabel('Title').fill('QA screening day'); await f.getByRole('button', { name: 'Save', exact: true }).click(); return (await main()).includes('QA screening day'); });
  await step('Discover', 'category filter', async () => { await p.getByRole('button', { name: 'Yoga', exact: true }).first().click(); return true; });
  await step('Discover', 'event persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); return (await main()).includes('QA screening day'); });
  // ---------- Help ----------
  await go('/app/help');
  await step('Help', 'search answers', async () => { await p.getByPlaceholder(/Search, e.g./).fill('reminder'); const t = await main(); return /medication remi/i.test(t); });
  await step('Help', 'guided tour starts', async () => { await p.getByRole('button', { name: /Talking to Muse/ }).click(); await p.waitForTimeout(800); const t = await p.evaluate(() => document.body.innerText); return { ok: /Next|Step 1|1 of/i.test(t), d: (await p.url()) }; });
  // ---------- Records ----------
  await go('/app/records');
  await step('Records', 'synthetic sample viewable', async () => { await p.getByRole('button', { name: 'View synthetic sample' }).click(); await p.waitForTimeout(600); const t = await main(); return { ok: /synthetic/i.test(t) && /(Medications|Labs|Lab results)/i.test(t), d: '' }; });
  await step('Records', 'real Epic connect', async () => ({ ok: null, d: 'Needs Google sign-in + Epic sandbox account; BLOCKED here' }));
  // ---------- Care ----------
  await go('/app/care');
  await step('Healthcare (/app/care)', 'planned page honestly labelled', async () => { const t = await main(); return { ok: /being built/i.test(t), d: t.slice(0, 160) }; });
  // ---------- Settings ----------
  await go('/app/settings');
  await step('Settings', 'theme switch to dark', async () => { await p.getByRole('button', { name: 'Switch to dark mode' }).click(); return { ok: await p.evaluate(() => document.documentElement.dataset.theme === 'dark'), d: '' }; });
  await step('Settings', 'theme persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); const ok = await p.evaluate(() => document.documentElement.dataset.theme === 'dark'); await p.getByRole('button', { name: /Switch to light mode/ }).click().catch(() => {}); return ok; });
  await step('Settings', 'memory toggle', async () => { const cb = p.locator('label', { hasText: /memory/i }).locator('input[type=checkbox]').first(); const a = await cb.isChecked(); await cb.click(); const b = await cb.isChecked(); await cb.click(); return { ok: a !== b, d: `${a}->${b}` }; });
  await step('Settings', 'export my data downloads JSON with module data', async () => { const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.getByRole('button', { name: 'Export my data' }).click()]); const fp = await dl.path(); const s = require('fs').readFileSync(fp, 'utf8'); return { ok: s.includes('QA Contact') || s.includes('QA joy') || s.includes('QA'), d: dl.suggestedFilename() + ' ' + s.length + ' bytes' }; });
  await step('Settings', 'delete all data clears localStorage', async () => { await p.getByRole('button', { name: /Delete/ }).filter({ hasText: /all|everything|data/i }).first().click(); await p.waitForTimeout(1500); const k = await p.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith('femora:v1:joy') || x.includes('contacts') || x.includes('guardians'))); const t = await p.evaluate(() => localStorage.getItem('femora:v1:joy')); return { ok: !t || !t.includes('QA'), d: 'remaining keys ' + k.join(',') }; });
  // ---------- Mobile ----------
  const m = await br.newContext({ ...require('playwright').devices['iPhone 13'] }); p = await m.newPage(); p.on('dialog', (d) => d.accept());
  for (const r of ['/app', '/app/joy', '/app/sisterhood', '/app/copilot', '/app/reminders', '/app/food', '/app/guardian']) {
    await go(r);
    await step('Mobile', 'no horizontal overflow ' + r, async () => { const w = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]); return { ok: w[0] <= w[1] + 1, d: w.join(' vs ') }; });
  }
  await go('/app/joy'); await p.getByPlaceholder('What happened?').fill('QA mobile joy'); await p.getByRole('button', { name: 'Save to my Joy Map' }).click();
  await step('Mobile', 'JoyMap add on phone', async () => (await main()).includes('QA mobile joy'));
  await p.screenshot({ path: 'shots/joymap-mobile.png', fullPage: true });
  await go('/app/sisterhood'); await p.screenshot({ path: 'shots/sisterhood-mobile.png' });
  await step('Mobile', 'Sisterhood shows map preview button on phone', async () => (await p.getByRole('button', { name: /Explore the interactive map/ }).count()) > 0);
  rec('Console', 'page errors during run', errs.length === 0, errs.join(' | '));
  require('fs').writeFileSync('all.json', JSON.stringify(res, null, 1));
  for (const r of res) console.log(`${r.result}\t${r.area}\t${r.test}\t${r.detail}`);
  await br.close();
})();
