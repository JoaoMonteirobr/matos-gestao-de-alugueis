import { expect, test } from '@playwright/test';

// These tests intercept application requests from the page itself; a registered
// service worker can serve them without passing through Playwright's page routes.
test.use({ serviceWorkers: 'block' });

const USER_ID = '00000000-0000-4000-8000-000000000919';
const OWNER_ID = '00000000-0000-4000-8000-000000000930';
const DB = {
  imoveis: [{
    id: '00000000-0000-4000-8000-000000000921', nome: 'Galeria Matos',
    tipo: 'loja', endereco: 'Coronel Alexandrino', numero: '646',
    bairro: 'Bosque', cidade: 'Rio Branco', status: 'ocupado',
    inquilino_id: '00000000-0000-4000-8000-000000000922',
  }],
  inquilinos: [{
    id: '00000000-0000-4000-8000-000000000922',
    nome: 'José da Silva', telefone: '68999999999', cpf_cnpj: '12345678901', status: 'ativo',
  }],
  contratos: [{
    id: '00000000-0000-4000-8000-000000000923',
    imovel_id: '00000000-0000-4000-8000-000000000921',
    inquilino_id: '00000000-0000-4000-8000-000000000922',
    data_inicio: '2026-01-01', data_fim: '2027-01-01', status: 'ativo', aluguel_atual: 3800,
  }],
  cobrancas: [{
    id: '00000000-0000-4000-8000-000000000924',
    contrato_id: '00000000-0000-4000-8000-000000000923',
    imovel_id: '00000000-0000-4000-8000-000000000921',
    inquilino_id: '00000000-0000-4000-8000-000000000922',
    competencia: '2026-11-01', vencimento: '2026-11-05',
    aluguel: 3800, valor_pago: 3800, outros_encargos: 75, data_pagamento: '2026-11-06', status: 'pago',
  }],
  manutencoes: [{
    id: '00000000-0000-4000-8000-000000000925',
    imovel_id: '00000000-0000-4000-8000-000000000921',
    inquilino_id: '00000000-0000-4000-8000-000000000922',
    categoria: 'Hidráulica', descricao: 'Infiltração na calha',
    prioridade: 'alta', status: 'aberto', data_abertura: '2026-11-19',
  }],
};

async function openAccount(page, role, superadmin = false, onSearchRequest, overrides = {}) {
  test.skip(process.env.MATOS_E2E_EXTERNAL === '1', 'O teste usa somente identidades e registros sintéticos.');
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('matos_test_account_seeded')) return;
    sessionStorage.setItem('matos_test_account_seeded', '1');
    localStorage.setItem('matos_session', JSON.stringify({
      access_token: 'synthetic-search-token',
      user: { id, email: 'busca@example.invalid' },
    }));
  }, USER_ID);

  const requests = [];
  const fixtures = { ...DB, ...overrides };
  let properties = fixtures.imoveis.map((item) => ({ ...item }));
  await page.route('https://behmmbgbrsesxthsczdl.supabase.co/**', async (route) => {
    const uri = new URL(route.request().url());
    const respond = (data, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(data),
    });
    if (uri.pathname === '/auth/v1/user') return respond({ id: USER_ID, email: 'busca@example.invalid' });
    if (uri.pathname === '/rest/v1/perfis') return respond([{ user_id: USER_ID, nome: 'Teste de busca', role }]);
    if (uri.pathname === '/rest/v1/rpc/matos_is_superadmin') return respond(superadmin);
    if (uri.pathname === '/rest/v1/rpc/matos_notificacoes_inbox') return respond({ total: 0, items: [] });
    if (uri.pathname === '/rest/v1/rpc/gerar_alertas_operacionais') return respond(0);
    const entity = uri.pathname.replace('/rest/v1/', '');
    if (entity === 'proprietarios') return respond([{ id: OWNER_ID, nome: 'Proprietário de teste' }]);
    if (entity === 'imoveis' && route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      properties = properties.map((item) => ({ ...item, ...patch }));
      requests.push({ entity, method: 'PATCH', patch });
      return respond(properties);
    }
    if (entity === 'imoveis' && route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      const item = { ...payload, id: '00000000-0000-4000-8000-000000000931' };
      properties.push(item);
      requests.push({ entity, method: 'POST', payload });
      return respond([item]);
    }
    if (Object.hasOwn(DB, entity)) {
      if (uri.searchParams.has('limit')) {
        requests.push({ entity, auth: route.request().headers().authorization, order: uri.searchParams.get('order') });
        if (onSearchRequest && !await onSearchRequest(entity)) return respond({ message: 'Falha simulada' }, 503);
      }
      const offset = Number(uri.searchParams.get('offset') || 0);
      return respond(offset === 0 ? (entity === 'imoveis' ? properties : fixtures[entity]) : []);
    }
    return respond([]);
  });
  await page.goto('/');
  await expect(page.locator('#notify_bell')).toBeVisible();
  return requests;
}

async function launchSearch(page) {
  if (test.info().project.name.includes('mobile')) {
    await page.locator('#matos_global_mobile').click();
  } else {
    await page.keyboard.press('Control+k');
  }
  await expect(page.locator('#matos_search_input')).toBeVisible();
}

test('administrador encontra registros de todas as categorias sem expor token', async ({ page }) => {
  const requests = await openAccount(page, 'admin');
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose');
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
  expect(requests.map((x) => x.entity).sort()).toEqual(Object.keys(DB).sort());
  expect(requests.every((r) => r.auth === 'Bearer synthetic-search-token')).toBe(true);
  expect(requests.every((r) => r.order === 'created_at.desc,id.desc')).toBe(true);

  await page.locator('[data-search-type="cobrancas"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(1);
  await page.locator('.matos-search-result').click();
  await expect(page.locator('.matos-search-detail')).toContainText('R$');
  await expect(page.locator('[data-search-go="Pagamentos"]')).toBeVisible();
  await page.locator('[data-search-go="Pagamentos"]').click();
  await expect(page.locator('.pagehead h1')).toHaveText('Pagamentos');
  expect(await page.evaluate(() => window._simpleMonth)).toBe('2026-11');
  const row = page.locator('tbody tr').filter({ hasText: 'José da Silva' });
  await expect(row).toContainText('Data do pagamento: 06/11/2026');
  await expect(row).toContainText('Outros encargos registrados:');
  await expect(row).toContainText('Sem comprovante anexado');
  await expect(row).toContainText(/pago/i);
});

test('consulta por endereço, mês e chamado com filtro e teclas', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await launchSearch(page);
  const input = page.locator('#matos_search_input');

  await input.fill('coronel alexandrino');
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
  await page.locator('[data-search-type="imoveis"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(1);
  await page.locator('.matos-search-result').click();
  await expect(page.locator('.matos-search-detail')).toContainText('Galeria Matos');
  await expect(page.locator('[data-search-go="Cadastros"]')).toBeVisible();
  await page.locator('[data-search-back]').click();

  await input.fill('infiltracao');
  await page.locator('[data-search-type="manutencoes"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(1);
  await input.press('Escape');
  await expect(page.locator('#matos_global_search')).toHaveCount(0);

  await launchSearch(page);
  await page.locator('#matos_search_input').fill('11/2026');
  await page.locator('[data-search-type="cobrancas"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#matos_global_search')).toHaveCount(0);
});

test('proprietário consulta detalhes sem acessar módulos proibidos', async ({ page }) => {
  await openAccount(page, 'proprietario_consulta');
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('infiltracao');
  await page.locator('[data-search-type="manutencoes"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(1);
  await page.locator('.matos-search-result').click();
  await expect(page.locator('.matos-search-detail')).toContainText('Infiltração na calha');
  await expect(page.locator('[data-search-go="Relatórios"]')).toBeVisible();
  await expect(page.locator('[data-search-go="Chamados"]')).toHaveCount(0);
  await page.locator('[data-search-go="Relatórios"]').click();
  await expect(page.locator('.pagehead h1')).toHaveText('Relatórios');
  await expect(page.locator('.side [data-page="Chamados"]')).toHaveCount(0);
});

test('busca encerra ao sair, não persiste resultados ou dados entre sessões', async ({ page }) => {
  await openAccount(page, 'admin');
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose');
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
  await page.evaluate(() => document.getElementById('logout').click());
  await expect(page.locator('#matos_global_search')).toHaveCount(0);
  await expect(page.locator('#matos_global_mobile')).toHaveCount(0);
  await expect(page.locator('#signin')).toBeVisible();
  await expect(page.locator('.shell')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('matos_session'))).toBeNull();
});

test('carteira de imóveis mostra indicadores e filtra endereços sem alterar cadastros', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await expect(page.locator('.matos-portfolio-properties')).toBeVisible();
  await expect(page.locator('.matos-portfolio-properties .portfolio-stat')).toHaveCount(4);
  await expect(page.locator('.property-address-group')).toHaveCount(1);
  const filter = page.locator('#portfolio_properties_filter');
  await filter.fill('coronel alexandrino');
  await expect(page.locator('.property-address-group:visible')).toHaveCount(1);
  await expect(page.locator('#portfolio_properties_filter_count')).toContainText('1 de 1 imóveis');
  await filter.fill('endereço inexistente');
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeVisible();
  await filter.fill('');
  await expect(page.locator('#newProperty')).toBeVisible();
  await page.locator('#newProperty').click();
  await expect(page.locator('#modal.matos-portfolio-dialog')).toBeVisible();
  await page.locator('#cancelmodal').click();
  await expect(page.locator('#modal')).toHaveCount(0);
});

test('inquilinos mantém busca e formulário com o novo layout', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Inquilinos'));
  await expect(page.locator('.matos-portfolio-tenants')).toBeVisible();
  await expect(page.locator('.matos-portfolio-tenants .portfolio-stat')).toHaveCount(4);
  await page.locator('#search').fill('desconhecido');
  await expect(page.locator('#portfolio_tenants_count')).toContainText('0 de 1');
  await page.locator('#search').fill('jose');
  await expect(page.locator('#portfolio_tenants_count')).toContainText('1 de 1');
  await expect(page.locator('#newrec')).toBeVisible();
  await page.locator('#newrec').click();
  await expect(page.locator('#modal.matos-portfolio-dialog')).toBeVisible();
  await page.locator('#cancelmodal').click();
});

test('contratos mostram prazos e o filtro preserva controles de PDF', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Contratos'));
  await expect(page.locator('.matos-portfolio-contracts')).toBeVisible();
  await expect(page.locator('.matos-portfolio-contracts .portfolio-stat')).toHaveCount(4);
  await expect(page.locator('[data-contract-attach]')).toBeVisible();
  const filter = page.locator('#portfolio_contracts_filter');
  await filter.fill('galeria matos');
  await expect(page.locator('#portfolio_contracts_filter_count')).toContainText('1 de 1');
  await expect(page.locator('[data-contract-attach]')).toBeVisible();
  await filter.fill('sem correspondência');
  await expect(page.locator('#portfolio_contracts_filter_empty')).toBeVisible();
  await filter.fill('');
  await expect(page.locator('[data-contract-attach]')).toBeVisible();
});

test('ilha React renderiza os cartões de imóveis e preserva navegação e filtros', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Cadastros'));
  const island = page.locator('.matos-portfolio-properties .portfolio-stats[data-react-portfolio="mounted"]');
  await expect(island).toBeVisible();
  await expect(island.locator('.portfolio-stat')).toHaveCount(4);
  await expect(island).toContainText('Imóveis cadastrados');
  await expect(island).toContainText('Ocupados');
  await expect(island).toContainText('Endereços');
  const filterIsland = page.locator('.matos-portfolio-properties .portfolio-filterbar[data-react-filter="mounted"]');
  await expect(filterIsland).toBeVisible();
  const search = filterIsland.locator('#portfolio_properties_filter');
  await search.fill('coronel alexandrino');
  await expect(page.locator('#portfolio_properties_filter_count')).toContainText('1 de 1 imóveis');
  await search.fill('JOSE');
  await expect(page.locator('#portfolio_properties_filter_count')).toContainText('1 de 1 imóveis');
  await search.fill('sem resultado');
  await expect(page.locator('#portfolio_properties_filter_count')).toContainText('0 de 1 imóveis');
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeVisible();
  await search.fill('');
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeHidden();
  await page.locator('#newProperty').click();
  await expect(page.locator('#modal.matos-portfolio-dialog')).toBeVisible();
  await page.locator('#cancelmodal').click();
  await page.evaluate(() => window.goQuick('Contratos'));
  await expect(page.locator('.matos-portfolio-contracts')).toBeVisible();
  await expect(page.locator('[data-react-portfolio]')).toHaveCount(0);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await expect(page.locator('.matos-portfolio-properties .portfolio-stats[data-react-portfolio="mounted"]')).toBeVisible();
  await expect(page.locator('.matos-portfolio-properties .portfolio-filterbar[data-react-filter="mounted"]')).toBeVisible();
  await expect(page.locator('.matos-portfolio-properties .portfolio-stat')).toHaveCount(4);
});

test('falha opcional no bundle React preserva cartões HTML e ações', async ({ page }) => {
  const attempted = Promise.withResolvers();
  await page.route((url) => url.pathname === '/portfolio-react.js', async (route) => {
    await route.abort();
    attempted.resolve();
  });
  await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await attempted.promise;
  const fallback = page.locator('.matos-portfolio-properties .portfolio-stats');
  await expect(fallback).toBeVisible();
  await expect(fallback.locator('.portfolio-stat')).toHaveCount(4);
  await expect(fallback).not.toHaveAttribute('data-react-portfolio', 'mounted');
  await expect(page.locator('.matos-portfolio-properties .portfolio-filterbar')).not.toHaveAttribute('data-react-filter', 'mounted');
  const legacyFilter = page.locator('#portfolio_properties_filter');
  await legacyFilter.fill('coronel');
  await expect(page.locator('#portfolio_properties_filter_count')).toContainText('1 de 1 imóveis');
  await legacyFilter.fill('inexistente');
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeVisible();
  await legacyFilter.fill('');
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeHidden();
  await page.locator('#newProperty').click();
  await expect(page.locator('#modal.matos-portfolio-dialog')).toBeVisible();
  await page.locator('#cancelmodal').click();
});


test('sessão ativa reinicia a contagem e permite continuar após o aviso', async ({ page }) => {
  await page.clock.install();
  await openAccount(page, 'admin', true);
  await page.clock.fastForward(29 * 60 * 1000);
  await expect(page.locator('#matos_session_warning')).toHaveCount(0);
  await page.keyboard.press('Shift');
  await page.clock.fastForward(29 * 60 * 1000);
  await expect(page.locator('#matos_session_warning')).toHaveCount(0);
  await page.clock.fastForward(60 * 1000);
  await expect(page.locator('#matos_session_warning')).toBeVisible();
  await expect(page.locator('#matos_session_warning_clock')).toHaveText(/^(01:00|00:59)$/);
  await page.locator('#matos_session_continue').click();
  await expect(page.locator('#matos_session_warning')).toHaveCount(0);
  await expect(page.locator('#notify_bell')).toBeVisible();
  await page.clock.fastForward(29 * 60 * 1000);
  await expect(page.locator('#matos_session_warning')).toHaveCount(0);
});

test('sessão encerra quando não há confirmação dentro de um minuto', async ({ page }) => {
  await page.clock.install();
  await openAccount(page, 'admin');
  await page.clock.fastForward(30 * 60 * 1000);
  await expect(page.locator('#matos_session_warning')).toBeVisible();
  await page.clock.fastForward(60 * 1000);
  await expect(page.locator('#signin')).toBeVisible();
  await expect(page.locator('#msg')).toContainText('inatividade');
  expect(await page.evaluate(() => localStorage.getItem('matos_session'))).toBeNull();
});


test('encerrar pelo aviso abre formulário de login e não deixa o painel acessível', async ({ page }) => {
  await page.clock.install();
  await openAccount(page, 'proprietario_consulta');
  await page.clock.fastForward(30 * 60 * 1000);
  await expect(page.locator('#matos_session_warning')).toBeVisible();
  await page.locator('#matos_session_exit').click();
  await expect(page.locator('#signin')).toBeVisible();
  await expect(page.locator('.shell')).toHaveCount(0);
  await expect(page.locator('#matos_session_warning')).toHaveCount(0);
  await expect(page.locator('.bootbox')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('matos_session'))).toBeNull();
});


test('busca ignora eventos de teclado sem key e mantém o painel e o login funcionais', async ({ page }) => {
  await openAccount(page, 'admin', true);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    document.dispatchEvent(new Event('keydown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, isComposing: true, bubbles: true }));
  });
  await expect(page.locator('.shell')).toBeVisible();
  await expect(page.locator('#matos_global_search')).toHaveCount(0);
  await expect(page.locator('.bootbox')).toHaveCount(0);
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose');
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.getElementById('logout').click());
  await expect(page.locator('#signin')).toBeVisible();
  expect(errors).toEqual([]);
});


test('editar imóvel vincula proprietário sem modificar os outros campos', async ({ page }) => {
  const requests = await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await page.locator('[data-property-edit]').click();
  await expect(page.locator('#edit_property_nome')).toHaveValue('Galeria Matos');
  await page.locator('#edit_property_proprietario_id').selectOption(OWNER_ID);
  await page.locator('#savePropertyEdit').click();
  await expect(page.locator('.property-owner-label')).toContainText('Proprietário de teste');
  expect(requests.find((item) => item.method === 'PATCH').patch).toEqual({ proprietario_id: OWNER_ID });
  await page.locator('[data-property-edit]').click();
  await expect(page.locator('#edit_property_proprietario_id')).toHaveValue(OWNER_ID);
  await page.locator('#cancelmodal').click();
});

test('novo imóvel aceita proprietário cadastrado', async ({ page }) => {
  const requests = await openAccount(page, 'admin', true);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await page.locator('#newProperty').click();
  await page.locator('#reg_property_type').selectOption('loja');
  await page.locator('#reg_address').fill('Rua de teste');
  await page.locator('#reg_rent').fill('1250');
  await page.locator('#reg_property_owner').selectOption(OWNER_ID);
  await page.locator('#saveProperty').click();
  await expect(page.locator('[data-property-edit]')).toHaveCount(2);
  expect(requests.find((item) => item.method === 'POST').payload.proprietario_id).toBe(OWNER_ID);
});

test('perfil de consulta não pode acessar Cadastros por menu ou atalho', async ({ page }) => {
  const requests = await openAccount(page, 'proprietario_consulta');
  await expect(page.locator('.side [data-page="Cadastros"]')).toHaveCount(0);
  await page.evaluate(() => window.goQuick('Cadastros'));
  await expect(page.locator('.pagehead h1')).not.toHaveText('Cadastros');
  await expect(page.locator('.property-address-group')).toHaveCount(0);
  await expect(page.locator('[data-property-edit]')).toHaveCount(0);
  await expect(page.locator('#newProperty')).toHaveCount(0);
  expect(requests.some((request) => ['PATCH', 'POST'].includes(request.method))).toBe(false);
});


test('contador amarelo aparece para administrador e superadministrador', async ({ page }) => {
  await openAccount(page, 'admin');
  await expect(page.locator('#session_timer')).toHaveClass(/session-timer-admin/);
  await expect(page.locator('#session_timer')).toHaveCSS('background-color', 'rgb(252, 227, 139)');
});
test('contador amarelo aparece para superadministrador', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await expect(page.locator('#session_timer')).toHaveClass(/session-timer-admin/);
});
test('perfil de consulta mantém o estilo de sessão original', async ({ page }) => {
  await openAccount(page, 'proprietario_consulta');
  await expect(page.locator('#session_timer')).not.toHaveClass(/session-timer-admin/);
});


test('seletor de competência mantém mês e ano completos e calendário em todas as telas principais', async ({ page }) => {
  await openAccount(page, 'admin', true);
  for (const [screen, id] of [['Dashboard', 'dashMonth'], ['Pagamentos', 'paymentMonth'], ['Relatórios', 'simpleReportMonth']]) {
    await page.evaluate(([name, picker]) => {
      window._simpleMonth = '2026-09';
      window._simpleReportMonth = '2026-09';
      window.goQuick(name);
    }, [screen, id]);
    const input = page.locator('#' + id);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('2026-09');
    await expect(input).toHaveAttribute('type', 'month');
    const size = await input.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      client: document.documentElement.clientWidth,
      right: el.getBoundingClientRect().right,
      font: parseFloat(getComputedStyle(el).fontSize),
    }));
    expect(size.width).toBeGreaterThanOrEqual(220);
    expect(size.right).toBeLessThanOrEqual(size.client + 1);
    expect(size.font).toBeGreaterThanOrEqual(15);
  }
  await page.locator('#simpleReportMonth').fill('2026-11');
  await expect(page.locator('#simpleReportMonth')).toHaveValue('2026-11');
});


test('repasse à gestão calcula 5% pela data do pagamento', async ({ page }) => {
  await openAccount(page, 'proprietario_consulta');
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  await page.locator('#managementFeeMonth').fill('2026-11');
  await expect(page.locator('#managementFeeReceived')).toContainText('3.800,00');
  await expect(page.locator('#managementFeeDue')).toContainText('190,00');
});
test('repasse à gestão fica disponível ao superadministrador', async ({ page }) => {
  await openAccount(page, 'admin', true);
  await expect(page.locator('[data-page="Repasse à gestão"]')).toBeAttached();
});
test('administrador operacional consulta repasse à gestão', async ({ page }) => {
  await openAccount(page, 'admin');
  await expect(page.locator('[data-page="Repasse à gestão"]')).toBeAttached();
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  await page.locator('#managementFeeMonth').fill('2026-11');
  await expect(page.locator('#managementFeeReceived')).toContainText('3.800,00');
  await expect(page.locator('#managementFeeDue')).toContainText('190,00');
});


test('menu final inclui repasse uma única vez após relatórios para todos os perfis autorizados', async ({ page }) => {
  await openAccount(page, 'admin', true);
  const result = await page.evaluate(() => {
    const menu = document.querySelector('.side');
    const links = Array.from(menu.querySelectorAll('[data-page]')).map(el => el.dataset.page);
    return { links, operator: matosMenuForRole('admin', false), owner: matosMenuForRole('proprietario', false), consultation: matosMenuForRole('proprietario_consulta', false), tenant: matosMenuForRole('inquilino', false) };
  });
  expect(result.operator).toEqual(['Dashboard','Cadastros','Inquilinos','Contratos','Pagamentos','IPTU','Financeiro','Gastos','Relatórios','Alertas','Repasse à gestão']);
  for (const links of [result.links, result.owner, result.consultation]) {
    expect(links.filter(x => x === 'Repasse à gestão')).toHaveLength(1);
    expect(links.indexOf('Repasse à gestão')).toBe(links.indexOf('Relatórios') + 1);
  }
  expect(result.tenant).not.toContain('Repasse à gestão');
});


test('busca mostra resultados antes da categoria mais lenta e mantém o detalhe aberto', async ({ page }) => {
  const delayed = Promise.withResolvers();
  await openAccount(page, 'admin', false, async (entity) => {
    if (entity === 'manutencoes') await delayed.promise;
    return true;
  });
  await launchSearch(page);
  try {
    await page.locator('#matos_search_input').fill('jose');
    await expect(page.locator('.matos-search-result')).toHaveCount(4);
    await expect(page.locator('.matos-search-count')).toContainText('Ainda buscando');
    await page.locator('.matos-search-result').filter({ hasText: 'Pagamento' }).click();
    await expect(page.locator('.matos-search-detail')).toContainText('Ainda carregando vínculos');
  } finally {
    delayed.resolve();
  }
  await expect(page.locator('.matos-search-detail')).not.toContainText('Ainda carregando vínculos');
  await expect(page.locator('[data-search-back]')).toBeFocused();
  await page.locator('[data-search-back]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
});

test('falha de uma categoria não apaga resultados e repete apenas a categoria com erro', async ({ page }) => {
  let failures = 0;
  const requests = await openAccount(page, 'admin', false, (entity) => entity !== 'manutencoes' || ++failures > 1);
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose');
  await expect(page.locator('.matos-search-result')).toHaveCount(4);
  await expect(page.locator('.matos-search-count')).toContainText('Não foi possível consultar todas');
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.locator('.matos-search-result')).toHaveCount(5);
  expect(requests.filter((request) => request.entity === 'manutencoes')).toHaveLength(2);
  expect(requests.filter((request) => request.entity === 'imoveis')).toHaveLength(1);
});

test('React só é baixado em Cadastros e não substitui o filtro enquanto o usuário digita', async ({ page }) => {
  const delayed = Promise.withResolvers();
  let requested = 0;
  await page.route((url) => url.pathname === '/portfolio-react.js', async (route) => {
    requested++;
    await delayed.promise;
    await route.continue();
  });
  await openAccount(page, 'admin', true);
  expect(requested).toBe(0);
  await page.evaluate(() => window.goQuick('Cadastros'));
  const filter = page.locator('#portfolio_properties_filter');
  try {
    await filter.fill('endereço inexistente');
    await expect(page.locator('#portfolio_properties_filter_empty')).toBeVisible();
    await expect.poll(() => requested).toBe(1);
  } finally {
    delayed.resolve();
  }
  await expect(page.locator('[data-react-portfolio="mounted"]')).toBeVisible();
  await expect(filter).toHaveValue('endereço inexistente');
  await expect(filter).toBeFocused();
  await expect(page.locator('#portfolio_properties_filter_empty')).toBeVisible();
});


test('respostas que chegam após o fim da sessão não recolocam dados na tela', async ({ page }) => {
  const delayed = Promise.withResolvers();
  await openAccount(page, 'admin', false, async (entity) => {
    if (entity === 'manutencoes') await delayed.promise;
    return true;
  });
  await launchSearch(page);
  try {
    await page.locator('#matos_search_input').fill('jose');
    await expect(page.locator('.matos-search-result')).toHaveCount(4);
    await page.evaluate(() => document.getElementById('logout').click());
    await expect(page.locator('#signin')).toBeVisible();
  } finally {
    delayed.resolve();
  }
  await expect(page.locator('#matos_global_search')).toHaveCount(0);
  await expect(page.getByText('José da Silva')).toHaveCount(0);
});

test('atalhos destacam imóveis, inquilinos, contratos e chamados pelo ID', async ({ page }) => {
  await openAccount(page, 'admin', true);
  const records = [
    { kind: 'imoveis', query: 'galeria matos', section: 'Cadastros', id: DB.imoveis[0].id },
    { kind: 'inquilinos', query: 'jose da silva', section: 'Inquilinos', id: DB.inquilinos[0].id },
    { kind: 'contratos', query: 'galeria matos', section: 'Contratos', id: DB.contratos[0].id },
    { kind: 'manutencoes', query: 'infiltracao', section: 'Chamados', id: DB.manutencoes[0].id },
  ];
  for (const { kind, query, section, id } of records) {
    await launchSearch(page);
    await page.locator('#matos_search_input').fill(query);
    await page.locator(`[data-search-type="${kind}"]`).click();
    await page.locator('.matos-search-result').click();
    await page.locator(`[data-search-go="${section}"]`).click();
    const selected = page.locator('tr[data-matos-search-focused="true"]');
    await expect(selected).toHaveAttribute('data-matos-record-id', id);
    await expect(selected).toHaveAttribute('data-matos-record-kind', kind);
    await expect(selected).toBeInViewport({ ratio: 0.3 });
    await expect(page.locator('#modal')).toHaveCount(0);
    await selected.getByRole('button', { name: 'Voltar aos resultados' }).click();
    await expect(page.locator('#matos_search_input')).toHaveValue(query);
    await expect(page.locator(`[data-search-type="${kind}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.matos-search-result')).toHaveCount(1);
    await page.getByRole('button', { name: 'Fechar busca' }).click();
  }
});

test('pagamento antecipado destaca apenas a linha certa no mês de referência', async ({ page }) => {
  const otherPropertyId = '00000000-0000-4000-8000-000000000942';
  const otherContractId = '00000000-0000-4000-8000-000000000943';
  const otherPaymentId = '00000000-0000-4000-8000-000000000944';
  const chosen = { ...DB.cobrancas[0], data_pagamento: '2026-10-29' };
  const overrides = {
    imoveis: [...DB.imoveis, { ...DB.imoveis[0], id: otherPropertyId, nome: 'Galeria Matos', complemento: 'Loja B' }],
    contratos: [...DB.contratos, { ...DB.contratos[0], id: otherContractId, imovel_id: otherPropertyId }],
    cobrancas: [chosen, { ...chosen, id: otherPaymentId, contrato_id: otherContractId,
      imovel_id: otherPropertyId, data_pagamento: '2026-10-30' }],
  };
  await openAccount(page, 'admin', false, undefined, overrides);
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose da silva');
  await page.locator('[data-search-type="cobrancas"]').click();
  await expect(page.locator('.matos-search-result')).toHaveCount(2);
  await page.locator(`[data-search-key="cobrancas:${chosen.id}"]`).click();
  await page.getByRole('button', { name: 'Localizar em Pagamentos' }).click();
  await expect(page.locator('#paymentMonth')).toHaveValue('2026-11');
  const selected = page.locator('tr[data-matos-search-focused="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute('data-matos-record-id', chosen.id);
  await expect(selected).toContainText('29/10/2026');
  await expect(page.locator(`tr[data-matos-record-id="${otherPaymentId}"]`)).toBeVisible();
  await expect(page.locator(`tr[data-matos-record-id="${otherPaymentId}"]`)).not.toHaveAttribute('data-matos-search-focused','true');
});

test('se a lista agrupa o lançamento, não destaca outro pagamento', async ({ page }) => {
  const secondId = '00000000-0000-4000-8000-000000000954';
  const overrides = { cobrancas: [DB.cobrancas[0], { ...DB.cobrancas[0], id: secondId }] };
  await openAccount(page, 'admin', false, undefined, overrides);
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose da silva');
  await page.locator('[data-search-type="cobrancas"]').click();
  await page.locator(`[data-search-key="cobrancas:${secondId}"]`).click();
  await page.getByRole('button', { name: 'Localizar em Pagamentos' }).click();
  await expect(page.locator('#content')).toContainText('Este registro não aparece nesta lista.');
  await expect(page.locator('[data-matos-search-focused]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Voltar aos resultados' }).click();
  await expect(page.locator(`[data-search-key="cobrancas:${secondId}"]`)).toBeVisible();
});

test('proprietário localiza pagamento no relatório autorizado, sem acessar a tela operacional', async ({ page }) => {
  await openAccount(page, 'proprietario_consulta');
  await launchSearch(page);
  await page.locator('#matos_search_input').fill('jose da silva');
  await page.locator('[data-search-type="cobrancas"]').click();
  await page.locator('.matos-search-result').click();
  await expect(page.locator('[data-search-go="Pagamentos"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Localizar em Relatórios' }).click();
  await expect(page.locator('#simpleReportMonth')).toHaveValue('2026-11');
  await expect(page.locator('tr[data-matos-search-focused="true"]')).toHaveAttribute('data-matos-record-id', DB.cobrancas[0].id);
  await expect(page.locator('#quickPayment')).toHaveCount(0);
});

test('repasse separa referência, recebimento, antecipação e valores sem data', async ({ page }) => {
  const item = DB.cobrancas[0];
  const late = { ...item, valor_pago: 900, data_pagamento: '2026-12-25' };
  const charges = [
    late, late,
    { ...item, id: 'current', competencia: '2026-12-01', valor_pago: 900, data_pagamento: '2026-12-05' },
    { ...item, id: 'advance', competencia: '2027-01-01', valor_pago: 300, data_pagamento: '2026-12-31' },
    { ...item, id: 'unknown', competencia: '2026-12-01', data_pagamento: null },
    { ...item, id: 'reversed', valor_pago: 0, data_pagamento: '2026-12-15' },
  ];
  await openAccount(page, 'proprietario_consulta', false, null, { cobrancas: charges });
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  const month = page.locator('#managementFeeMonth');
  await month.fill('2026-11');
  await expect(page.locator('#managementFeeDue')).toHaveText(/R\$\s*0,00/);
  await month.fill('2026-12');
  await expect(page.locator('#managementFeeDue')).toContainText('105,00');
  await expect(page.locator('.fee-row')).toHaveCount(3);
  const prior = page.locator('.fee-group').filter({ hasText: 'Meses anteriores' });
  await expect(prior).toContainText('novembro de 2026');
  await expect(prior).toContainText('25/12/2026');
  await expect(prior).toContainText('45,00');
  await expect(page.locator('.management-fee summary')).toContainText('fora do cálculo');
  await expect(page.locator('[data-fee-action]')).toHaveCount(0);
  expect(await page.locator('.management-fee').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('confirmação de repasse preserva lançamentos novos até a próxima conferência', async ({ page }) => {
  const item = { ...DB.cobrancas[0], competencia: '2024-11-01', data_pagamento: '2024-12-25', valor_pago: 900 };
  const cobrancas = [item];
  await openAccount(page, 'admin', false, null, { cobrancas });
  let ledger = [];
  await page.route('**/rest/v1/repasse_gestao_itens*', async route => {
    const req = route.request();
    if (req.method() === 'POST') ledger = req.postDataJSON().map(x => ({ ...x, registro: 'version' }));
    if (req.method() === 'DELETE') ledger = [];
    return route.fulfill({ json: ledger, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  await page.locator('#managementFeeMonth').fill('2024-12');
  await expect(page.locator('#managementFeePending')).toContainText('45,00');
  await page.locator('.fee-bar button').click();
  cobrancas.push({ ...item, id: 'second', valor_pago: 500, data_pagamento: '2024-12-27' });
  await page.locator('.fee-dialog input').fill('2024-12-26');
  await page.locator('.fee-dialog [type=submit]').click();
  await expect(page.locator('.fee-paid')).toContainText('26/12/2024');
  await expect(page.locator('#managementFeePending')).toContainText('25,00');
  await expect(page.locator('#managementFeeDue')).toContainText('70,00');
  await page.getByRole('button', { name: 'Desfazer confirmação' }).click();
  await page.locator('.fee-dialog [type=submit]').click();
  await expect(page.locator('#managementFeePending')).toContainText('70,00');
});


test('repasse de janeiro busca os aluguéis recebidos em dezembro e inclui dinheiro em atraso', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-05T23:00:00-05:00'));
  const item = { ...DB.cobrancas[0], valor_pago: 2400, data_pagamento: '2026-12-11', forma_pagamento: 'dinheiro' };
  await openAccount(page, 'proprietario_consulta', false, null, { cobrancas: [item] });
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  const received = page.locator('#managementFeeMonth');
  const payout = page.locator('#managementFeePayoutMonth');
  await expect(received).toHaveValue('2026-12');
  await expect(payout).toHaveValue('2027-01');
  await expect(page.locator('#feeScheduleStatus')).toContainText('Dentro do prazo');
  await expect(page.locator('.management-fee-cards')).toContainText('1º a 5 de janeiro de 2027');
  await expect(page.locator('.fee-row')).toContainText('11/12/2026 · Dinheiro');
  await expect(page.locator('#managementFeeDue')).toContainText('120,00');
  await payout.fill('2026-12');
  await expect(received).toHaveValue('2026-11');
  await expect(page.locator('#managementFeeDue')).toHaveText(/R\$\s*0,00/);
  await received.fill('2026-12');
  await expect(payout).toHaveValue('2027-01');
  await expect(page.locator('#managementFeePending')).toContainText('120,00');
});

test('início da comissão separa valores anteriores e protege a confirmação em lote', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-02-03T12:00:00-05:00'));
  const item = { ...DB.cobrancas[0], competencia: '2026-12-01', valor_pago: 1000 };
  const cobrancas = [
    { ...item, id: 'before', data_pagamento: '2027-01-20' },
    { ...item, id: 'start', inquilino_id: null, data_pagamento: '2027-01-21' },
    { ...item, id: 'other', inquilino_id: 'other', valor_pago: 400, data_pagamento: '2027-01-07' },
  ];
  await openAccount(page, 'admin', false, null, { cobrancas });
  const headers = { 'access-control-allow-origin': '*' };
  await page.route('**/rest/v1/repasse_gestao_inicio*', route =>
    route.fulfill({ headers, json: [{ id: item.inquilino_id, inicio: '2027-01-21' }] }));
  let saved = [];
  await page.route('**/rest/v1/repasse_gestao_itens*', route => {
    if (route.request().method() === 'POST') saved = route.request().postDataJSON();
    return route.fulfill({ headers, json: saved });
  });
  await page.evaluate(() => window.goQuick('Repasse à gestão'));
  await expect(page.locator('#managementFeePayoutMonth')).toHaveValue('2027-02');
  await expect(page.locator('#managementFeeReceived')).toContainText('1.400,00');
  await expect(page.locator('#managementFeeDue')).toHaveText(/R\$\s*70,00/);
  const excluded = page.locator('.management-fee-excluded');
  await excluded.locator('summary').click();
  await expect(excluded).toContainText('1.000,00 em 20/01/2027');
  await expect(excluded).toContainText('a partir de 21/01/2027');
  await expect(excluded.locator('button')).toHaveCount(0);
  await page.locator('.fee-bar button').click();
  await page.locator('.fee-dialog [type=submit]').click();
  await expect(page.locator('#managementFeePending')).toHaveText(/R\$\s*0,00/);
  expect(saved.map(x => x.id).sort()).toEqual(['other', 'start']);
});

test('carteiras separam painel, relatório, anexos e exportação na competência escolhida', async ({ page }) => {
  const im = { ...DB.imoveis[0], proprietario_id: OWNER_ID };
  const other = { ...im, id: 'other-unit', nome: 'Loja da praça', proprietario_id: 'second-owner',
    inquilino_id: 'second-tenant', aluguel_base: 890 };
  const payment = { ...DB.cobrancas[0], comprovante_path: 'private-a.pdf' };
  await openAccount(page, 'admin', true, null, {
    imoveis: [im, other],
    inquilinos: [...DB.inquilinos, { id: 'second-tenant', nome: 'Locatário B', status: 'ativo' }],
    cobrancas: [payment, { ...payment, id: 'payment-b', contrato_id: null, imovel_id: other.id,
      inquilino_id: 'second-tenant', valor_pago: 200, status: 'pendente', comprovante_path: 'private-b.pdf' }],
  });
  await page.route('**/rest/v1/proprietarios*', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: [{ id: OWNER_ID, nome: 'Carteira Alfa' }, { id: 'second-owner', nome: 'Carteira Beta' }],
  }));
  const year = await page.evaluate(() => new Date().getFullYear());
  await page.route('**/rest/v1/iptu*', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: [
      { imovel_id: im.id, ano: year, situacao: 'pago', valor_total: 600 },
      { imovel_id: other.id, ano: year, situacao: 'pago', valor_total: 350 },
    ],
  }));
  await page.evaluate(() => { window._simpleMonth = '2026-11'; window.goQuick('Dashboard'); });
  await page.locator('[data-portfolio-owner="second-owner"]').filter({ hasText: 'Carteira Beta' }).click();
  await expect(page.locator('.owner-current')).toContainText('Carteira Beta · 1 imóvel');
  await expect(page.locator('.simple-cards')).toContainText('690,00');
  await expect(page.locator('.simple-cards')).not.toContainText('3.800,00');
  await expect(page.locator('#dashIptuReceivedCard .iptu-received-primary')).toContainText('350,00');
  await expect(page.locator('.simple-cards .positive')).toContainText('200,00');
  await page.locator('[data-owner-report]').filter({ hasText: 'Relatório mensal' }).click();
  await expect(page.locator('#simpleReportMonth')).toHaveValue('2026-11');
  await expect(page.locator('.owner-current')).toContainText('Carteira Beta');
  await expect(page.locator('.report-table tbody')).toHaveCount(2);
  await expect(page.locator('.report-section').filter({ hasText: 'José da Silva' })).toHaveCount(0);
  await expect(page.locator('.proof-gallery-card')).toHaveCount(1);
  await expect(page.locator('.proof-gallery-card')).toContainText('Locatário B');
  await page.evaluate(() => {
    window.MatosMonthlyReport.export = async (month, rows, progress, options) => {
      window.ownerExport = [month, options.owner, rows.map(r => r.charge.comprovante_path)];
      return { paginas: 1, anexos: 1 };
    };
  });
  await page.locator('#simplePrintCompact').click();
  expect(await page.evaluate(() => window.ownerExport)).toEqual(['2026-11', 'Carteira Beta', ['private-b.pdf']]);
  await page.locator('[data-portfolio-owner="all"]').click();
  await expect(page.locator('.owner-current')).toContainText('Todos os proprietários · 2 imóveis');
  await expect(page.locator('.proof-gallery-card')).toHaveCount(2);
  await expect(page.locator('.report-table .portfolio-owner-tag')).toHaveCount(2);
  expect(await page.locator('.owner-scope').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('administrador operacional abre as consultas e não recebe ações do titular', async ({ page }) => {
  await openAccount(page, 'admin');
  for (const section of ['Contratos', 'IPTU', 'Financeiro', 'Gastos']) {
    await page.evaluate(name => window.goQuick(name), section);
    await expect(page.locator('.pagehead h1')).toHaveText(section);
    await expect(page.locator('#content')).not.toContainText('Carregando');
    await expect(page.locator('#content .notice.err')).toHaveCount(0);
    await expect(page.locator('#newContract, #newrec, #gxNew, #gxEmptyNew, [data-contract-edit], [data-contract-delete]')).toHaveCount(0);
  }
  await page.evaluate(() => window.goQuick('Acessos'));
  await expect(page.locator('.pagehead h1')).toHaveText('Dashboard');
  await expect(page.locator('#accessList')).toHaveCount(0);
});
