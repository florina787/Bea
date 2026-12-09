const { chromium } = require('playwright'); const fs = require('fs');
const B = 'http://localhost:4173'; let p; const res = [];
const rec = (area, test, ok, d = '') => res.push({ area, test, result: ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL', detail: String(d).slice(0, 260) });
async function step(a, t, fn) { try { const r = await fn(); if (r && typeof r === 'object' && 'ok' in r) rec(a, t, r.ok, r.d); else rec(a, t, !!r, typeof r === 'string' ? r : ''); } catch (e) { rec(a, t, false, 'ERROR ' + e.message.split('\n')[0]); } }
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
const go = async (r) => { await p.goto(B + r, { waitUntil: 'networkidle' }); await skip(); };
const body = () => p.evaluate(() => document.body.innerText);
const send = async (t) => { await p.getByPlaceholder('Write as much as you like…').fill(t); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); };
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({ acceptDownloads: true }); p = await ctx.newPage(); p.on('dialog', (d) => d.accept());
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  // Conversation history
  await go('/app/copilot'); await send('Tell me about hot flushes');
  await p.getByRole('button', { name: 'New conversation' }).click(); await send('How can I sleep better');
  await step('Muse history', 'two conversations listed', async () => { const t = await p.getByRole('navigation', { name: 'Conversations' }).or(p.locator('[aria-label="Conversations"]')).first().innerText(); return { ok: /hot flushes/i.test(t) && /sleep better/i.test(t), d: t.slice(0, 200).replace(/\n/g, ' / ') }; });
  await step('Muse history', 'search conversations filters', async () => { await p.getByPlaceholder('Search conversations').fill('flushes'); const t = await p.locator('[aria-label="Conversations"]').first().innerText(); await p.getByPlaceholder('Search conversations').fill(''); return { ok: /hot flushes/i.test(t) && !/sleep better/i.test(t), d: t.slice(0, 160).replace(/\n/g, ' / ') }; });
  await step('Muse history', 'export conversation downloads text', async () => { const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.getByRole('button', { name: 'Export conversation' }).click()]); const s = fs.readFileSync(await dl.path(), 'utf8'); return { ok: /sleep better/i.test(s), d: dl.suggestedFilename() + ' ' + s.length + 'B' }; });
  await step('Muse history', 'archive tab exists', async () => (await p.getByRole('button', { name: 'Archived' }).count()) > 0);
  await step('Muse history', 'clear conversation', async () => { await p.getByRole('button', { name: 'Clear conversation' }).click(); await p.waitForTimeout(500); return !(await p.locator('[aria-label="Messages"]').innerText().catch(() => '')).includes('sleep better'); });
  await step('Muse history', 'history across tab close (keep-history off by default)', async () => { const p2 = await ctx.newPage(); await p2.goto(B + '/app/copilot', { waitUntil: 'networkidle' }); const t = await p2.evaluate(() => document.body.innerText); await p2.close(); return { ok: null, d: 'New tab shows old conversation: ' + /hot flushes/i.test(t) + ' (session-only by design unless "keep history" is on)' }; });
  // Memory consent
  await go('/app/settings'); const mem = p.getByLabel('Allow Muse to remember approved facts'); if (!(await mem.isChecked())) await mem.click();
  await go('/app/copilot'); await send('I am vegetarian and I live alone');
  await step('Memory', 'Muse asks before remembering (consent prompt)', async () => { const t = await body(); const m = t.match(/[^\n]*(remember|Save to memory|Remember)[^\n]*/); return { ok: !!m, d: m ? m[0] : 'no consent prompt seen for this message' }; });
  // Home proactive + notifications
  await go('/app');
  await step('Home', 'proactive suggestions shown', async () => { const t = await body(); return { ok: /Talk to Muse|suggest|today/i.test(t), d: t.slice(0, 300).replace(/\n+/g, ' / ') }; });
  await step('Notifications', 'bell opens notification centre', async () => { await p.getByRole('button', { name: /^Notifications/ }).click(); const d = p.getByRole('dialog', { name: 'Notifications' }); return { ok: await d.isVisible(), d: (await d.innerText()).slice(0, 200).replace(/\n+/g, ' / ') }; });
  await go('/app/settings');
  await step('Notifications', 'quiet hours setting persists', async () => { const q = p.getByLabel('Quiet hours start'); await q.fill('21:30'); await p.reload({ waitUntil: 'networkidle' }); await skip(); return { ok: (await p.getByLabel('Quiet hours start').inputValue()) === '21:30', d: await p.getByLabel('Quiet hours start').inputValue() }; });
  await step('Muse model', 'own llama.cpp URL unreachable is handled', async () => { const b = p.getByRole('button', { name: /Test connection|Test/ }).first(); if (!(await b.count())) return { ok: null, d: 'no test button' }; await b.click(); await p.waitForTimeout(3000); const t = await body(); const m = t.match(/(Not reachable[^\n]*|Connected[^\n]*)/); return { ok: !!m, d: m ? m[0] : 'no status' }; });
  // Journey: period + summary
  await go('/app/journey');
  await step('Journey', 'save a period', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Save period' }) }); await f.getByLabel('First day').fill('2026-11-20'); await f.getByRole('button', { name: 'Save period' }).click(); await p.waitForTimeout(400); return { ok: /Nov(ember)? 20|20 Nov|11\/20/.test(await body()), d: '' }; });
  await step('Journey', 'doctor-ready summary downloads', async () => { const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.getByRole('button', { name: 'Doctor-ready summary' }).click()]); const s = fs.readFileSync(await dl.path(), 'utf8'); return { ok: /summary/i.test(s) && /2026/.test(s), d: dl.suggestedFilename() + ' ' + s.length + 'B' }; });
  await step('Journey', 'period persists after reload', async () => { await p.reload({ waitUntil: 'networkidle' }); await skip(); return /Nov(ember)? 20|20 Nov|11\/20/.test(await body()); });
  await step('Journey', 'invalid: future first day', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Save period' }) }); await f.getByLabel('First day').fill('2030-01-01'); const dis = await f.getByRole('button', { name: 'Save period' }).isDisabled(); const max = await f.getByLabel('First day').getAttribute('max'); return { ok: dis || !!max, d: `disabled=${dis} max=${max}` }; });
  // Food scan + Muse follow-up integration
  await go('/app/food');
  await step('Food', 'scan opens photo picker / dish choice', async () => { await p.getByRole('button', { name: 'Scan', exact: true }).click(); await p.waitForTimeout(500); const n = await p.locator('input[type=file]').count(); return { ok: n > 0, d: n + ' file inputs' }; });
  await step('Food', 'search dishes', async () => { await p.keyboard.press('Escape'); await p.getByPlaceholder(/Search dishes/).fill('dal'); await p.waitForTimeout(300); const t = await body(); return { ok: /dal/i.test(t), d: (t.match(/[^\n]*[Dd]al[^\n]*/) || [''])[0] }; });
  await go('/app/copilot'); await send('How much protein should I eat?');
  await step('Food→Muse', 'Muse answers nutrition question', async () => { const t = await p.locator('[aria-label="Messages"]').innerText(); return { ok: /protein/i.test(t.slice(-800)), d: t.slice(-300).replace(/\n+/g, ' / ') }; });
  // Offline Muse
  await ctx.setOffline(true); await send('What helps night sweats?');
  await step('Reliability', 'Muse answers while offline (local engine)', async () => { const t = await p.locator('[aria-label="Messages"]').innerText(); return { ok: /night sweat/i.test(t.slice(-600)) && !/error/i.test(t.slice(-300)), d: t.slice(-200).replace(/\n+/g, ' / ') }; });
  await ctx.setOffline(false);
  // Demo mode
  await p.goto(B + '/demo', { waitUntil: 'networkidle' });
  await step('Demo', 'start demo loads synthetic profile in separate namespace', async () => { await p.getByRole('button', { name: 'Start the demo' }).click(); await p.waitForTimeout(1500); await skip(); const k = await p.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith('femora:demo:')).length); return { ok: k > 0, d: k + ' demo keys; url ' + p.url() }; });
  // Site pages
  await p.goto(B + '/gallery', { waitUntil: 'networkidle' });
  await step('Gallery', 'filter chips change list', async () => { const a = await p.getByRole('button', { name: 'Play' }).count(); await p.getByRole('button', { name: 'Safety', exact: true }).click(); const b = await p.getByRole('button', { name: 'Play' }).count(); return { ok: b < a, d: `${a} -> ${b}` }; });
  await p.goto(B + '/pricing', { waitUntil: 'networkidle' });
  await step('Pricing', 'no live payments; trial described honestly', async () => { const t = await body(); return { ok: /No payments/i.test(t) || /not.*charg/i.test(t), d: (t.match(/[^\n]*(No payments|charged)[^\n]*/i) || [''])[0] }; });
  await p.goto(B + '/trust', { waitUntil: 'networkidle' }); await step('Trust/FAQ', 'FAQ answers render', async () => /Plain answers/.test(await body()));
  await p.goto(B + '/about', { waitUntil: 'networkidle' }); await step('About', '/about route', async () => ({ ok: false, d: 'redirects to ' + new URL(p.url()).pathname + ' (no About page)' }));
  // dead links scan on all pages
  const routes = ['/', '/features', '/club', '/how-it-works', '/gallery', '/pricing', '/trust', '/privacy', '/app', '/app/help'];
  const bad = new Set(); for (const r of routes) { await p.goto(B + r, { waitUntil: 'networkidle' }); const hrefs = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((h) => h.startsWith('/'))); for (const h of new Set(hrefs)) { const q = await ctx.newPage(); await q.goto(B + h, { waitUntil: 'domcontentloaded' }); await q.waitForTimeout(300); const path = new URL(q.url()).pathname; if (path === '/' && h.split('#')[0] !== '/' ) bad.add(r + ' -> ' + h); await q.close(); } }
  rec('Links', 'internal links resolve (no redirect to /)', bad.size === 0, [...bad].join(', '));
  rec('Console', 'page errors', errs.length === 0, errs.join(' | '));
  fs.writeFileSync('more.json', JSON.stringify(res, null, 1)); for (const r of res) console.log(`${r.result}\t${r.area}\t${r.test}\t${r.detail}`);
  await br.close();
})();
