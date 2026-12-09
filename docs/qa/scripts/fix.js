const { chromium } = require('playwright');
const B = 'http://localhost:4173'; let p; const out = {};
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
const go = async (r) => { await p.goto(B + r, { waitUntil: 'networkidle' }); await skip(); };
const main = () => p.evaluate(() => (document.querySelector('main') ?? document.body).innerText);
const T = async (k, f) => { try { out[k] = await f(); } catch (e) { out[k] = 'ERROR ' + e.message.split('\n')[0]; } };
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext(); p = await ctx.newPage(); p.on('dialog', (d) => d.accept());
  await go('/app/joy'); await p.getByPlaceholder('What happened?').fill('QA joy A'); await p.getByRole('button', { name: 'Save to my Joy Map' }).click();
  await go('/app/settings');
  const sel = p.locator('label', { hasText: 'Example configuration' }).locator('select');
  const vals = await sel.locator('option').evaluateAll((o) => o.map((x) => x.value + ':' + x.textContent));
  out.profiles = vals;
  await sel.selectOption(vals[1].split(':')[0]); await go('/app/joy');
  await T('profileB_seesA', async () => (await main()).includes('QA joy A'));
  await T('profileB_name', async () => (await p.evaluate(() => document.body.innerText)).match(/Good \w+, [^.]+/)?.[0]);
  await go('/app/settings'); await p.locator('label', { hasText: 'Example configuration' }).locator('select').selectOption(vals[0].split(':')[0]);
  await go('/app/joy'); await T('profileA_seesA', async () => (await main()).includes('QA joy A'));
  // memory toggle
  await go('/app/settings');
  await T('memory', async () => { const cb = p.getByLabel('Allow Muse to remember approved facts'); const a = await cb.isChecked(); await cb.click(); const b = await cb.isChecked(); await p.reload(); await skip(); const c = await p.getByLabel('Allow Muse to remember approved facts').isChecked(); return { a, b, afterReload: c }; });
  // MedScan
  await go('/app/medscan');
  await T('medscanLabels', async () => p.locator('form', { has: p.getByRole('button', { name: 'Add result' }) }).locator('label').allInnerTexts());
  await T('medscan', async () => { const f = p.locator('form', { has: p.getByRole('button', { name: 'Add result' }) });
    const test = f.getByLabel('Test', { exact: true }); if (await test.evaluate((e) => e.tagName) === 'SELECT') await test.selectOption({ index: 1 }); else await test.fill('Ferritin');
    await f.getByLabel('Your value').fill('9'); await f.getByLabel('Range low (from report)').fill('15'); await f.getByLabel('Range high (from report)').fill('150');
    await f.getByRole('button', { name: 'Add result' }).click(); await p.waitForTimeout(400); const t = await main(); const i = t.indexOf('9'); return (t.match(/[^\n]*(below|lower|outside|under)[^\n]*/i) || ['no flag text'])[0]; });
  await T('medscanReload', async () => { await p.reload(); await skip(); return (await main()).match(/[^\n]*(below|lower|outside|under)[^\n]*/i)?.[0] ?? 'gone'; });
  // Discover with date
  await go('/app/free-care');
  await T('discoverNoDate', async () => { const f = p.locator('form', { has: p.getByPlaceholder('e.g. Free cervical screening day') }); await f.getByLabel('Title').fill('QA no date'); await f.getByRole('button', { name: 'Save', exact: true }).click(); const t = await main(); return { saved: t.includes('QA no date') && false, feedback: (await f.innerText()).match(/required|date/i)?.[0] ?? 'no feedback', disabled: await f.getByRole('button', { name: 'Save', exact: true }).isDisabled() }; });
  await T('discoverWithDate', async () => { const f = p.locator('form', { has: p.getByPlaceholder('e.g. Free cervical screening day') }); await f.getByLabel('Title').fill('QA screening day'); await f.getByLabel('Date & time').fill('2027-01-20T10:00'); await f.getByRole('button', { name: 'Save', exact: true }).click(); await p.waitForTimeout(300); const a = (await main()).includes('QA screening day'); await p.reload(); await skip(); return { saved: a, afterReload: (await main()).includes('QA screening day') }; });
  // Muse storage key
  await go('/app/copilot'); await p.getByPlaceholder('Write as much as you like…').fill('QA storage probe'); await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
  await T('museKeys', async () => p.evaluate(() => Object.keys(localStorage).filter((k) => (localStorage.getItem(k) || '').includes('QA storage probe'))));
  await T('museIDB', async () => p.evaluate(async () => (await indexedDB.databases?.())?.map((d) => d.name) ?? []));
  // Guardian + delete all
  await go('/app/guardian'); const f = p.locator('form', { has: p.getByRole('button', { name: 'Add trusted contact' }) }); await f.getByLabel('Name').fill('QA Contact'); await f.getByLabel('Mobile (with country code)').fill('+15550100000'); await f.getByRole('button', { name: 'Add trusted contact' }).click();
  await go('/app/settings'); await p.getByRole('button', { name: /Delete/ }).filter({ hasText: /all|everything|data/i }).first().click(); await p.waitForTimeout(2000);
  await T('afterDeleteAll', async () => p.evaluate(() => Object.keys(localStorage).filter((k) => /QA/.test(localStorage.getItem(k) || '')).map((k) => k)));
  await T('afterDeleteSession', async () => p.evaluate(() => Object.keys(sessionStorage)));
  console.log(JSON.stringify(out, null, 1)); await br.close();
})();
