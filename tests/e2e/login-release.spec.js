import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('formulário de login recusa senha inválida e restaura uma sessão válida simulada', async ({ page }) => {
  test.skip(process.env.MATOS_E2E_EXTERNAL === '1', 'Autenticação usa somente respostas e conta sintéticas.');
  const user = { id: '00000000-0000-4000-8000-000000000711', email: 'homologacao@example.invalid' };
  const syntheticPassword = 'Somente-fixture-31!';
  let attempts = 0;
  let restored = 0;

  await page.route('https://behmmbgbrsesxthsczdl.supabase.co/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const respond = (json, status = 200) => route.fulfill({
      json, status, headers: { 'access-control-allow-origin': '*' },
    });

    if (pathname === '/functions/v1/secure-login') {
      expect(request.method()).toBe('POST');
      attempts++;
      const data = request.postDataJSON();
      expect(data.login).toBe(user.email);
      if (data.password !== syntheticPassword) return respond({ error: 'Telefone/e-mail ou senha inválidos.' }, 401);
      return respond({ user, session: { access_token: 'sessao-ficticia-apenas-para-o-teste' } });
    }
    if (pathname === '/auth/v1/user') {
      expect(request.headers().authorization).toBe('Bearer sessao-ficticia-apenas-para-o-teste');
      restored++;
      return respond(user);
    }
    if (pathname === '/rest/v1/perfis') return respond([{ user_id: user.id, nome: 'Conta de homologação', role: 'admin' }]);
    if (pathname.endsWith('/matos_is_superadmin')) return respond(false);
    if (pathname.endsWith('/matos_notificacoes_inbox')) return respond({ total: 0, items: [] });
    return respond([]);
  });

  await page.goto('/');
  await page.locator('[data-led-open]').click();
  await page.locator('#email').fill(user.email);
  await page.locator('#senha').fill('senha-incorreta-fixture');
  await page.locator('#signin').click();
  await expect(page.locator('#msg')).toContainText('senha inválidos');
  expect(await page.evaluate(() => localStorage.getItem('matos_session'))).toBeNull();
  await page.locator('#senha').fill(syntheticPassword);
  await page.locator('#signin').click();
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
  await expect(page.locator('[data-page="Configurações"]')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
  expect(attempts).toBe(2);
  expect(restored).toBeGreaterThan(0);
});
