const { chromium } = require('playwright'); const B = 'http://localhost:4173'; let p;
async function skip() { for (let i = 0; i < 6; i++) { await p.waitForTimeout(300);
  const d = p.locator('[aria-labelledby="loc-title"]');
  if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
  const sk = p.getByRole('button', { name: 'Skip', exact: true }); if (await sk.count()) { await sk.first().click().catch(() => {}); continue; } break; } }
(async () => { const br = await chromium.launch(); const ctx = await br.newContext(); p = await ctx.newPage(); const o = {};
  await p.goto(B + '/app/food', { waitUntil: 'networkidle' }); await skip();
  await p.getByPlaceholder(/Search dishes/).fill('dal'); await p.waitForTimeout(500); o.regionDefault = await p.getByLabel('Region').inputValue(); o.hitsDefault = await p.locator('main ul li', { hasText: /Dal/ }).count(); await p.getByLabel('Region').selectOption('All'); await p.waitForTimeout(300);
  o.hitsAll = await p.locator('main ul li', { hasText: /Dal/ }).allInnerTexts();
  await p.getByRole('button', { name: 'Scan food with camera' }).click(); await p.waitForTimeout(800);
  o.scanDialog = (await p.evaluate(() => (document.querySelector('[role=dialog]') || {}).innerText || 'no dialog')).slice(0, 300).replace(/\n+/g, ' / ');
  o.fileInputs = await p.locator('input[type=file]').count();
  o.cameraNote = 'headless: no camera device';
  console.log(JSON.stringify(o, null, 1)); await br.close(); })();
