import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

async function openApplication(page) {
  test.skip(process.env.MATOS_E2E_EXTERNAL === '1', 'Dados isolados para testar a gravação do aluguel.');
  const user = { id: '00000000-0000-4000-8000-000000000111', email: 'teste@example.invalid' };
  const units = [
    'Apartamento',
    'apartamento',
    'loja',
    'Apartamento',
    'galpao',
    'Sala comercial',
    'casa',
    'outro',
  ].map((tipo, index) => ({
    id: `i${index}`,
    nome: `Unidade ${index}`,
    tipo,
    status: 'ocupado',
    aluguel_base: 900,
    inquilino_id: `p${index}`,
    endereco: 'Rua de teste',
    numero: '42',
    created_at: '2026-01-01T10:00:00Z',
  }));
  const data = {
    perfis: [{ user_id: user.id, role: 'admin', nome: 'Admin de teste' }],
    imoveis: units,
    inquilinos: units.map((i) => ({ id: i.inquilino_id, nome: `Pessoa ${i.id}`, status: 'ativo' })),
    contratos: [
      {
        id: 'c1',
        imovel_id: 'i1',
        inquilino_id: 'p1',
        status: 'ativo',
        dia_vencimento: 10,
        aluguel_atual: 900,
        data_inicio: '2026-10-01',
        data_fim: '2027-09-30',
      },
    ],
    cobrancas: [
      {
        id: 'cb3',
        imovel_id: 'i3',
        inquilino_id: 'p3',
        status: 'pago',
        valor_pago: 900,
        aluguel: 900,
        competencia: '2026-12-01',
        vencimento: '2026-12-10',
        data_pagamento: '2026-12-03',
      },
    ],
  };
  await page.clock.setFixedTime(new Date('2026-12-06T05:00:00Z'));
  await page.addInitScript((u) => {
    localStorage.setItem('matos_session', JSON.stringify({ access_token: 'simulado', user: u }));
  }, user);
  await page.route('https://*.supabase.co/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
    if (path === '/auth/v1/user') return reply(user);
    if (path.endsWith('/matos_is_superadmin')) return reply(true);
    if (path.endsWith('/matos_notificacoes_inbox')) return reply({ total: 0, items: [] });
    if (path === '/rest/v1/cobrancas' && request.method() === 'POST') {
      const row = { ...request.postDataJSON(), id: `cb${data.cobrancas.length}` };
      data.cobrancas.push(row);
      return reply([row]);
    }
    return reply(data[path.split('/').pop()] || []);
  });
  await page.goto('/');
  await expect(page.locator('#notify_bell')).toBeVisible();
  return data;
}

test('dia 5 no pagamento mensal, manual e rápido, preservando a quitação anterior', async ({ page }) => {
  const data = await openApplication(page);
  await page.evaluate(() => window.goQuick('Pagamentos'));
  const row = (id) => page.locator('tr').filter({ hasText: `Unidade ${id}` });
  await expect(row(0)).toContainText('05/12/2026');
  await expect(row(0)).toContainText('atrasado');
  await expect(row(1)).toContainText('05/12/2026');
  await expect(row(1)).toContainText('atrasado');
  for (const i of [2, 4, 5, 6, 7]) {
    await expect(row(i)).toContainText('05/12/2026');
    await expect(row(i)).toContainText('atrasado');
  }
  await expect(row(3)).toContainText('10/12/2026');
  await expect(row(3)).toContainText('pago');
  await page.locator('#manualPayment').click();
  await page.locator('#mp_property').selectOption('i0');
  const due = page.locator('#mp_due');
  await expect(due).toHaveValue('2026-12-05');
  await expect(due).not.toBeEditable();
  await page.locator('#mp_property').selectOption('i2');
  await expect(due).not.toBeEditable();
  await expect(due).toHaveValue('2026-12-05');
  await expect(page.locator('#mp_tenant')).toHaveValue('p2');
  await page.locator('#mp_tenant').selectOption('p0');
  await expect(page.locator('#mp_property')).toHaveValue('i0');
  await page.locator('#mp_value').fill('300');
  await page.locator('#saveManualPayment').click();
  await expect(page.locator('#modal')).toHaveCount(0);
  expect(data.cobrancas.at(-1)).toMatchObject({ vencimento: '2026-12-05', status: 'pendente', aluguel: 900 });
  await expect(row(0)).toContainText('atrasado');
  await page.locator('#quickPayment').click();
  await page.locator('#qp_property').selectOption('i1');
  await page.locator('#saveQuickPayment').click();
  await expect(row(1)).toContainText('pago');
  expect(data.cobrancas.at(-1)).toMatchObject({
    vencimento: '2026-12-05',
    status: 'pago',
    contrato_id: 'c1',
  });
});

test('dia 5 fixo na criação e edição do contrato, inclusive ao trocar para loja', async ({ page }) => {
  await openApplication(page);
  await page.evaluate(() => window.goQuick('Contratos'));
  await page.locator('#newContract').click();
  await page.locator('#ct_property').selectOption('i0');
  await expect(page.locator('#ct_due')).toHaveValue('5');
  await expect(page.locator('#ct_due')).not.toBeEditable();
  await page.locator('#ct_property').selectOption('i2');
  await expect(page.locator('#ct_due')).toHaveValue('5');
  await expect(page.locator('#ct_due')).not.toBeEditable();
  await page.locator('#cancelmodal').click();
  await page.locator('[data-contract-edit="c1"]').click();
  await expect(page.locator('#f_dia_vencimento')).toHaveValue('5');
  await expect(page.locator('#f_dia_vencimento')).not.toBeEditable();
});

test('dia 5 ainda está no prazo em Rio Branco após a virada em UTC', async ({ page }) => {
  await openApplication(page);
  await page.clock.setFixedTime(new Date('2026-12-06T04:59:59Z'));
  await page.evaluate(() => window.goQuick('Pagamentos'));
  const row = page.locator('tr').filter({ hasText: 'Unidade 0' });
  await expect(row).toContainText('05/12/2026');
  await expect(row).toContainText('pendente');
  await row.locator('[data-pay]').click();
  await expect(page.locator('#pay_date')).toHaveValue('2026-12-05');
  await page.locator('#savepay').click();
  await expect(row).toContainText('pago');
});

test('sala comercial e galpão sem contrato usam o valor da unidade e o dia 5', async ({ page }) => {
  const data = await openApplication(page);
  await page.evaluate(() => window.goQuick('Pagamentos'));
  await page.locator('#manualPayment').click();
  await page.locator('#mp_tenant').selectOption('p5');
  await expect(page.locator('#mp_property')).toHaveValue('i5');
  await expect(page.locator('#mp_due')).toHaveValue('2026-12-05');
  await page.locator('#mp_value').fill('200');
  await page.locator('#saveManualPayment').click();
  await expect(page.locator('#modal')).toHaveCount(0);
  expect(data.cobrancas.at(-1)).toMatchObject({
    imovel_id: 'i5',
    status: 'pendente',
    vencimento: '2026-12-05',
    aluguel: 900,
    contrato_id: null,
  });
  await page.locator('#quickPayment').click();
  await page.locator('#qp_property').selectOption('i4');
  await page.locator('#saveQuickPayment').click();
  await expect(page.locator('tr').filter({ hasText: 'Unidade 4' })).toContainText('pago');
  expect(data.cobrancas.at(-1)).toMatchObject({
    imovel_id: 'i4',
    status: 'pago',
    vencimento: '2026-12-05',
    contrato_id: null,
  });
});
