import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('Supervisor apresenta prioridades, recarga e navegação autorizada', async ({ page }) => {
  await page.setContent('<main id="content"></main>');
  await page.addStyleTag({ content: readFileSync('monteiro-supervisor.css', 'utf8') });
  await page.evaluate(() => {
    Object.assign(window, {
      session: { access_token: 'test' }, currentRole: 'admin', matosIsSuperAdmin: true, page: 'Dashboard',
      authHeaders: () => ({}),
      goQuick: route => { window.lastRoute = route; },
      request: async path => {
        if (path.includes('/rpc/')) return true;
        if (path.includes('id=gt.')) return [];
        if (path.includes('/manutencoes?')) return [{ id: '1', status: 'aberto', prioridade: 'urgente' }];
        if (path.includes('/documentos?')) throw new Error('indisponível');
        return [];
      },
    });
  });
  await page.addScriptTag({ path: 'monteiro-supervisor.js' });
  await expect(page.getByText('Supervisor Central')).toBeVisible();
  await expect(page.locator('.ms-status')).toHaveText('Urgente');
  await expect(page.getByText('Fonte indisponível')).toBeVisible();
  await page.getByRole('button', { name: 'Atualizar' }).click();
  await expect(page.locator('.ms-status')).toHaveText('Urgente');
  await page.getByRole('button', { name: 'Abrir Chamados' }).first().click();
  expect(await page.evaluate(() => window.lastRoute)).toBe('Chamados');
  await page.evaluate(() => { window.matosIsSuperAdmin = false; document.body.append(document.createElement('span')); });
  await expect(page.locator('#monteiro-supervisor')).toHaveCount(0);
});

test('Supervisor permanece oculto sem permissão', async ({ page }) => {
  await page.setContent('<main id="content"></main>');
  await page.evaluate(() => {
    Object.assign(window, { session: { access_token: 'test' }, currentRole: 'admin', matosIsSuperAdmin: false, page: 'Dashboard' });
  });
  await page.addScriptTag({ path: 'monteiro-supervisor.js' });
  await expect(page.locator('#monteiro-supervisor')).toHaveCount(0);
});
