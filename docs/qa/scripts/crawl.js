const { chromium } = require('playwright');
const B = 'http://localhost:4173';
const routes = ['/', '/features', '/demo', '/club', '/how-it-works', '/gallery', '/pricing', '/trust', '/privacy', '/architecture', '/architecture/wearables',
  '/app', '/app/copilot', '/app/food', '/app/joy', '/app/journey', '/app/body', '/app/guardian', '/app/sisterhood', '/app/help', '/app/free-care', '/app/reminders', '/app/medscan', '/app/connections', '/app/settings', '/app/records', '/app/care', '/nonexistent'];
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({ viewport: { width: 1400, height: 900 } });
  for (const r of routes) {
    const p = await ctx.newPage(); const errs = [];
    p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
    p.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 160)));
    await p.goto(B + r, { waitUntil: 'networkidle' }).catch((e) => errs.push('NAV ' + e.message));
    await p.waitForTimeout(600);
    const info = await p.evaluate(() => ({
      url: location.pathname, h1: document.querySelector('h1')?.innerText?.slice(0, 60),
      inputs: [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]),textarea,select')].filter(e=>e.offsetParent).map((e) => (e.getAttribute('aria-label') || e.placeholder || e.name || e.tagName).slice(0, 40)),
      buttons: [...document.querySelectorAll('button')].filter(e=>e.offsetParent).map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 30)).filter(Boolean).slice(0, 25),
    }));
    console.log(JSON.stringify({ r, ...info, errs }));
    await p.close();
  }
  await br.close();
})();
