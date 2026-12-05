import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('drive-oauth-panel.js', 'utf8');
const base = 'https://example.supabase.co';
function setup(role = 'admin', superadmin = true) {
  const context = {
    currentRole: role,
    matosIsSuperAdmin: superadmin,
    session: { user: { id: 'test-user' }, access_token: 'test-token' },
    SUPA_URL: base,
    authHeaders: (token) => ({ Authorization: 'Bearer ' + token }),
    fetch: vi.fn(async () => ({
      ok: true,
      json: async () => ({ authorized: false, root_verified: false, sync_enabled: false }),
    })),
    URL,
    setTimeout,
    clearTimeout,
    page: 'Google Drive',
  };
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  context.E = () => container;
  context.window = context;
  vm.runInNewContext(source, context);
  return { context, api: context.MatosDrivePanel, container };
}
const snapshot = { id: 'test-user', token: 'test-token', role: 'admin', superadmin: true };
function authorizationURL() {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: 'demo.apps.googleusercontent.com',
    redirect_uri: base + '/functions/v1/drive-oauth/callback',
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive.file',
    access_type: 'offline',
    state: 'a'.repeat(43),
    code_challenge: 'b'.repeat(43),
    code_challenge_method: 'S256',
    include_granted_scopes: 'false',
  }).toString();
  return url.href;
}
describe('Google Drive: segurança do painel de homologação', () => {
  it.each(['admin', 'proprietario', 'proprietario_consulta', 'inquilino', 'visitante'])(
    'nega %s sem superadmin sem efetuar requisição',
    async (role) => {
      const { context, api, container } = setup(role, false);
      await api.mount(container);
      expect(container.textContent).toBe('Área indisponível.');
      await expect(api.call('start', snapshot)).rejects.toThrow();
      expect(context.fetch).not.toHaveBeenCalled();
    },
  );
  it('usa GET para status, sem cache e sem cookies', async () => {
    const { context, api, container } = setup();
    await api.mount(container);
    expect(context.fetch).toHaveBeenCalledWith(
      base + '/functions/v1/drive-oauth/status',
      expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error' }),
    );
    expect(container.textContent).toContain('Sincronização desativada.');
    expect(container.querySelectorAll('button')).toHaveLength(3);
    expect(container.querySelector('a').hasAttribute('href')).toBe(false);
  });
  it('valida URL do Google, callback, escopo e PKCE', () => {
    const { api } = setup();
    const good = authorizationURL();
    expect(api.safeAuthorization(good)).toBe(good);
    for (const bad of [
      good.replace('accounts.google.com', 'evil.invalid'),
      good.replace('drive.file', 'drive'),
      good.replace('example.supabase.co', 'evil.invalid'),
      good + '&state=abc',
      good.replace('S256', 'plain'),
      good.replace('https://', 'https://user@'),
    ]) {
      expect(api.safeAuthorization(bad)).toBeNull();
    }
  });
  it('nega operações não previstas e alterações na sessão', async () => {
    const { context, api } = setup();
    await expect(api.call('delete', snapshot)).rejects.toThrow();
    context.session.access_token = 'different';
    await expect(api.call('start', snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
  it('rejeita resposta que habilite a sincronização', async () => {
    const { context, api } = setup();
    context.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ sync_enabled: true }) });
    await expect(api.call('verify', snapshot)).rejects.toThrow();
  });
  it('respeita a negativa do servidor mesmo com perfil local de superadmin', async () => {
    const { context, api } = setup();
    context.fetch.mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(api.call('start', snapshot)).rejects.toThrow();
  });
  it('ignora resposta após troca da sessão durante o pedido', async () => {
    const { context, api } = setup();
    context.fetch.mockImplementationOnce(async () => {
      context.session = null;
      return { ok: true, json: async () => ({ sync_enabled: false }) };
    });
    await expect(api.call('status', snapshot)).rejects.toThrow();
  });
});
