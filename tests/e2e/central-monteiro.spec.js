import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('Central restrita e consulta financeira em telas responsivas', async ({ page }) => {
  await page.setContent('<main id="content"><div id="matos-supervisor-financeiro"></div><div id="matos-supervisor-especialistas"></div></main>');
  await page.addStyleTag({ content: readFileSync('central-agentes.css', 'utf8') });
  await page.evaluate(() => {
    Object.assign(window, {
      session: { access_token: 'test' }, currentRole: 'admin', matosIsSuperAdmin: true, page: 'Supervisor Matos',
      authHeaders: () => ({}),
      request: async (path) => {
        if (path.includes('/rpc/')) return true;
        if (path.includes('id=gt.')) return [];
        return [{ id: 'a', competencia: '2026-11-01', vencimento: '2026-11-05', data_pagamento: '2026-11-04', status: 'pago', aluguel: 900, outros_encargos: 0, valor_pago: 900, comprovante_path: null }];
      },
    });
  });
  await page.addScriptTag({ path: 'central-financeiro.js' });
  await page.addScriptTag({ path: 'central-especialistas.js' });
  await expect(page.getByText('Agentes especializados')).toBeVisible();
  await page.getByText('Conferência financeira').click();
  await page.locator('#central-financeiro input').fill('2026-11');
  await page.getByRole('button', { name: 'Conferir' }).click();
  await expect(page.getByText(/1 paga\(s\) ·/)).toBeVisible();
  await page.evaluate(() => { window.matosIsSuperAdmin = false; document.body.append(document.createElement('span')); });
  await expect(page.locator('.matos-agent-panel')).toHaveCount(0);
});
