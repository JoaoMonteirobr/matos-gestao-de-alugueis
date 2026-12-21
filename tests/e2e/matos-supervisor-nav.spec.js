import { expect, test } from '@playwright/test';

test('Supervisor Matos fica abaixo do Dashboard e abre em aba própria', async ({ page }) => {
  await page.setContent('<main id="content"></main>');
  await page.evaluate(() => {
    Object.assign(window, {
      session: { access_token: 'test' }, currentRole: 'admin', matosIsSuperAdmin: true, page: 'Dashboard',
      matosMenuForRole: () => ['Dashboard', 'Pagamentos'], navIcon: () => '•',
      load: async () => {}, goQuick: route => { window.page = route; },
    });
  });
  await page.addScriptTag({ path: 'matos-supervisor-nav.js' });
  expect(await page.evaluate(() => window.matosMenuForRole('admin', true))).toEqual(['Dashboard', 'Supervisor Matos', 'Pagamentos']);
  expect(await page.evaluate(() => window.matosMenuForRole('admin', false))).toEqual(['Dashboard', 'Pagamentos']);
  await page.evaluate(async () => { await window.load(); });
  await expect(page.locator('#matos-supervisor-overview')).toHaveCount(0);
  await page.evaluate(async () => { window.page = 'Supervisor Matos'; await window.load(); });
  await expect(page.locator('#matos-supervisor-overview')).toHaveCount(1);
  await expect(page.locator('#matos-supervisor-financeiro')).toHaveCount(1);
  await page.evaluate(async () => { window.matosIsSuperAdmin = false; await window.load(); });
  expect(await page.evaluate(() => window.page)).toBe('Dashboard');
});
