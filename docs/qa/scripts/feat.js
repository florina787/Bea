// Reminders, Food and Journey: valid, empty, invalid and reload, run in the America/Toronto timezone.
const { chromium } = require('playwright');
const B = 'http://localhost:4173'; const R = {};
(async () => {
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Toronto', locale: 'en-CA' });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
  const skip = async () => {
    for (let i = 0; i < 6; i++) {
      await p.waitForTimeout(300);
      const d = p.locator('[aria-labelledby="loc-title"]');
      if (await d.count()) { await d.getByLabel('Region').selectOption('North America'); await d.getByLabel('City').fill('Toronto'); await d.getByRole('button', { name: 'Continue' }).click(); continue; }
      const sk = p.getByRole('button', { name: 'Skip', exact: true });
      if (await sk.count()) { await sk.first().click().catch(() => {}); continue; }
      break;
    } };
  // Reminders
  await p.goto(B + '/app/reminders', { waitUntil: 'networkidle' }); await skip();
  const add = p.getByRole('button', { name: 'Add', exact: true });
  await p.getByLabel('Name', { exact: true }).fill('Vitamin D QA');
  await p.getByLabel('Reminder times').fill('25:00');
  R.invalidTimeDisabled = await add.isDisabled();
  R.invalidHint = await p.getByText('Use HH:MM').count();
  await p.getByLabel('Reminder times').fill('08:00');
  R.validEnabled = await add.isEnabled();
  await add.click();
  R.medListed = await p.getByText('Vitamin D QA').count();
  await p.getByLabel('Name', { exact: true }).fill('   ');
  R.blankNameDisabled = await add.isDisabled();
  await p.getByLabel('Next appointment').fill('2027-03-15');
  await p.getByRole('button', { name: 'Add check-up' }).click();
  R.checkupText = await p.locator('li', { hasText: 'Next' }).first().innerText().catch(() => '');
  await p.reload({ waitUntil: 'networkidle' }); await skip();
  R.medAfterReload = await p.getByText('Vitamin D QA').count();
  R.checkupAfterReload = await p.locator('li', { hasText: 'Next' }).count();
  await p.getByRole('button', { name: 'Delete Vitamin D QA' }).click();
  R.medAfterDelete = await p.getByText('Vitamin D QA').count();
  await p.screenshot({ path: 'shots/reminders.png' });
  // Food
  await p.goto(B + '/app/food', { waitUntil: 'networkidle' }); await skip();
  const fb = p.getByPlaceholder(/2 idli and sambar/);
  const logB = p.getByRole('button', { name: 'Log', exact: true });
  R.foodEmptyDisabled = await logB.isDisabled().catch(() => 'n/a');
  for (const q of ['2 idli and sambar with chai for breakfast', 'pongal biryani', 'zxqv blorpt']) {
    await fb.fill(q); await logB.click().catch((e) => (R['foodErr_' + q] = e.message.slice(0, 80)));
    await p.waitForTimeout(900);
    R['food_' + q] = (await p.evaluate(() => document.querySelector('main').innerText)).replace(/\n+/g, ' / ').slice(0, 600);
  }
  await p.screenshot({ path: 'shots/food.png', fullPage: true });
  // Journey
  await p.goto(B + '/app/journey', { waitUntil: 'networkidle' }); await skip();
  const before = await p.evaluate(() => document.querySelector('main').innerText.length);
  await p.getByRole('button', { name: 'Moderate' }).first().click().catch(() => {});
  await p.getByRole('button', { name: 'Save symptom' }).click().catch((e) => (R.journeyErr = e.message.slice(0, 120)));
  await p.waitForTimeout(500);
  R.journeyAfterSave = (await p.evaluate(() => document.querySelector('main').innerText)).replace(/\n+/g, ' / ').slice(0, 900);
  await p.reload({ waitUntil: 'networkidle' }); await skip();
  R.journeyLenBeforeAfter = [before, await p.evaluate(() => document.querySelector('main').innerText.length)];
  R.storageKeys = await p.evaluate(() => Object.keys(localStorage));
  R.errs = errs;
  console.log(JSON.stringify(R, null, 1));
  await br.close();
})();
