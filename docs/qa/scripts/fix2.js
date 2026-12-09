const { chromium } = require('playwright');
const B = 'http://localhost:4173'; let p; const out = {};
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
const go = async (r) => { await p.goto(B + r, { waitUntil: 'networkidle' }); await skip(); };
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext(); p = await ctx.newPage(); p.on('dialog', (d) => d.accept());
  await go('/app/copilot'); await p.getByPlaceholder('Write as much as you like…').fill('QA storage probe'); await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
  await go('/app/settings'); await p.getByRole('button', { name: /Delete/ }).filter({ hasText: /all|everything|data/i }).first().click(); await p.waitForTimeout(2000);
  out.sessionAfterDelete = await p.evaluate(() => Object.keys(sessionStorage).filter((k) => (sessionStorage.getItem(k) || '').includes('QA storage probe')));
  await go('/app/copilot'); out.museShowsAfterDelete = (await p.evaluate(() => document.body.innerText)).includes('QA storage probe');
  await go('/app/medscan'); const f = p.locator('form', { has: p.getByRole('button', { name: 'Add result' }) });
  const test = f.getByLabel('Test', { exact: true }); out.testTag = await test.evaluate((e) => e.tagName);
  if (out.testTag === 'SELECT') { out.testOpts = (await test.locator('option').allTextContents()).slice(0, 6); await test.selectOption({ index: 1 }); } else await test.fill('Ferritin');
  await f.getByLabel('Your value').fill('9'); await f.getByLabel('Range low (from report)').fill('15'); await f.getByLabel('Range high (from report)').fill('150');
  await f.getByRole('button', { name: 'Add result' }).click(); await p.waitForTimeout(500);
  const t = await p.evaluate(() => document.querySelector('main').innerText); const i = t.search(/Ferritin|Your results|Results/);
  out.medscanText = t.slice(i, i + 500).replace(/\n+/g, ' / ');
  await p.reload(); await skip(); out.medscanAfterReload = (await p.evaluate(() => document.querySelector('main').innerText)).includes('150');
  await p.screenshot({ path: 'shots/medscan.png', fullPage: true });
  console.log(JSON.stringify(out, null, 1)); await br.close();
})();
