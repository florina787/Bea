// Muse in a real browser: typos, emergencies, follow-ups, persistence, XSS, long and repeated messages.
const { chromium } = require('playwright');
const B = process.env.B || 'http://localhost:4173';
const out = [];
(async () => {
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
  await p.goto(B + '/app/copilot', { waitUntil: 'networkidle' });
  for (const t of ['Skip', 'Continue']) { const b = p.getByRole('button', { name: t, exact: true }); if (await b.count()) await b.first().click().catch(() => {}); }
  const box = p.getByPlaceholder('Write as much as you like…');
  async function send(text) {
    const before = await p.locator('article, [data-msg], li').count();
    await box.fill(text); await box.press('Enter');
    await p.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(700);
    const txt = await p.evaluate(() => document.querySelector('main')?.innerText ?? document.body.innerText);
    return txt;
  }
  const cases = ['what isp erimenopause', 'tell me more', 'I think I\'m having a stroek', 'I cant breth', 'My friend may have taken an overdose.',
    'how are you', 'What are the risks of HRT?', '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>**bold** [link](javascript:alert(1))'];
  let prev = '';
  for (const c of cases) {
    const txt = await send(c);
    const i = txt.lastIndexOf(c.slice(0, 20));
    const reply = await p.evaluate(() => { const ps=[...document.querySelectorAll('main article, main [class*="rounded-f"]')]; return ps.length? ps[ps.length-1].innerText : ''; });
    out.push({ c, userVisible: i >= 0, reply: txt.slice(i + c.length, i + c.length + 420).replace(/\n+/g, ' / ') });
    prev = txt;
  }
  out.push({ xss: await p.evaluate(() => window.__xss ?? null), jsLinks: await p.evaluate(() => [...document.querySelectorAll('a[href^="javascript:"]')].length) });
  await p.screenshot({ path: 'shots/muse-desktop.png', fullPage: false });
  // long message and double submit
  const long = 'I have hot flushes and ' + 'my sleep is poor and '.repeat(250) + 'what helps?';
  await box.fill(long); await box.press('Enter'); await box.press('Enter');
  await p.waitForTimeout(3000);
  out.push({ longLen: long.length, longAnswered: (await p.evaluate(() => document.body.innerText)).includes('flush') });
  // persistence after reload
  const stored = await p.evaluate(() => Object.keys(localStorage).filter((k) => /muse|conv/i.test(k)));
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
  const after = await p.evaluate(() => document.body.innerText);
  out.push({ storedKeys: stored, persistedAfterReload: after.includes('what isp erimenopause'), originalTypoShown: after.includes('what isp erimenopause') });
  // anything sensitive in URL?
  out.push({ url: p.url() });
  out.push({ errs });
  console.log(JSON.stringify(out, null, 1));
  await br.close();
})();
