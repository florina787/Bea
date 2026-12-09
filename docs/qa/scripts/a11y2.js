const { chromium } = require('playwright'); const fs = require('fs');
const axe = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const B = 'http://localhost:4173'; let p;
const routes = ['/', '/features', '/demo', '/club', '/how-it-works', '/gallery', '/pricing', '/trust', '/privacy', '/app', '/app/copilot', '/app/food', '/app/joy', '/app/journey', '/app/body', '/app/guardian', '/app/sisterhood', '/app/help', '/app/free-care', '/app/reminders', '/app/medscan', '/app/records', '/app/connections', '/app/settings', '/app/care'];
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({ viewport: { width: 1280, height: 900 } }); p = await ctx.newPage(); p.on('dialog', (d) => d.accept());
  const rows = [];
  for (const r of routes) {
    await p.addInitScript(() => { window.__lcp = 0; window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await p.goto(B + r, { waitUntil: 'networkidle' }); await skip(); await p.waitForTimeout(800);
    await p.addScriptTag({ content: axe });
    const a = await p.evaluate(async () => { const x = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }); return x.violations.map((v) => v.id + ' ' + v.nodes.map((n) => n.html.slice(0,200)).join(' || ')); });
    const perf = await p.evaluate(() => ({ lcp: Math.round(window.__lcp), cls: Number(window.__cls.toFixed(3)) }));
    rows.push({ r, ...perf, axe: a });
  }
  // keyboard: Muse composer reachable by Tab and submit with Enter
  await p.goto(B + '/app/copilot', { waitUntil: 'networkidle' }); await skip();
  let reached = false; for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab'); if (await p.evaluate(() => document.activeElement?.tagName === 'TEXTAREA')) { reached = true; break; } }
  const t0 = Date.now(); if (reached) { await p.keyboard.type('What is perimenopause?'); await p.keyboard.press('Enter'); await p.waitForFunction(() => document.body.innerText.includes('transition before menopause'), null, { timeout: 15000 }); }
  rows.push({ keyboardReachesComposer: reached, museReplyMs: Date.now() - t0 });
  // verify delete-all fix
  await p.goto(B + '/app/settings', { waitUntil: 'networkidle' }); await skip();
  await p.getByRole('button', { name: /Delete/ }).filter({ hasText: /all|everything|data/i }).first().click(); await p.waitForTimeout(1500);
  await p.goto(B + '/app/copilot', { waitUntil: 'networkidle' }); await skip();
  rows.push({ museHistoryGoneAfterDeleteAll: !(await p.evaluate(() => document.body.innerText)).includes('What is perimenopause?') });
  fs.writeFileSync('a11y.json', JSON.stringify(rows, null, 1));
  for (const x of rows) console.log(JSON.stringify(x));
  await br.close();
})();
