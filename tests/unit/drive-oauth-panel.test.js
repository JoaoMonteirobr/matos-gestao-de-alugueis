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
    expect(container.querySelectorAll('button')).toHaveLength(10);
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
  it('omite o conteúdo de erros externos e recusa diagnósticos fora do modo seguro',async()=>{
    const {api,context}=setup();
    for(const failure of [{error:'conteúdo privado',sync_enabled:false},{error:'drive_reconnect_required',sync_enabled:true}]){
      context.fetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>failure});
      await expect(api.call('archive-review',snapshot,{})).rejects.toThrow('Não foi possível consultar a integração.');
    }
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

describe('Google Picker: seleção limitada à pasta configurada', () => {
  const root = 'example_root_folder_123';
  const folder = 'application/vnd.google-apps.folder';
  const config = {
    authorized: true, root_id: root, app_id: '123456789012',
    developer_key: 'AIza' + 'A'.repeat(35), access_token: 'mock-token',
    expires_in: 3600, sync_enabled: false,
  };
  it('só aceita seleção única da pasta esperada', () => {
    const { api } = setup();
    expect(api.matchesRoot([{ id: root, mimeType: folder }], root)).toBe(true);
    expect(api.matchesRoot([{ id: 'wrong-folder', mimeType: folder }], root)).toBe(false);
    expect(api.matchesRoot([{ id: root, mimeType: 'application/pdf' }], root)).toBe(false);
    expect(api.matchesRoot([], root)).toBe(false);
    expect(api.matchesRoot([{ id: root, mimeType: folder }, { id: 'other', mimeType: folder }], root)).toBe(false);
  });
  it('valida configuração temporária e rejeita sincronização ativa', () => {
    const { api } = setup();
    expect(api.validPickerConfig(config)).toBe(true);
    for (const patch of [
      { authorized: false }, { sync_enabled: true }, { root_id: '../invalid' },
      { app_id: 'invalid' }, { developer_key: '' }, { access_token: '' },
      { expires_in: 0 }, { expires_in: 999999 },
    ]) expect(api.validPickerConfig({ ...config, ...patch })).toBe(false);
  });
  it('não solicita token Google para operador ou proprietário', async () => {
    for (const role of ['admin', 'proprietario', 'inquilino']) {
      const { context, api } = setup(role, false);
      await expect(api.call('picker', snapshot)).rejects.toThrow();
      expect(context.fetch).not.toHaveBeenCalled();
    }
  });
  it('solicita a autorização temporária somente por POST sem cache', async () => {
    const { context, api } = setup();
    context.fetch.mockResolvedValueOnce({ ok: true, json: async () => config });
    await expect(api.call('picker', snapshot)).resolves.toEqual(config);
    expect(context.fetch).toHaveBeenCalledWith(base + '/functions/v1/drive-oauth/picker',
      expect.objectContaining({ method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error' }));
  });
});

describe('Auditoria de pastas vinculadas', () => {
  it('nega auditoria ao administrador operacional sem requisição', async () => {
    const {context, api} = setup('admin', false);
    await expect(api.call('audit-folders', snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
  it('envia somente POST autenticado, sem IDs arbitrários no corpo', async () => {
    const {context, api} = setup();
    context.fetch.mockResolvedValueOnce({ok:true,json:async()=>({folders:[{code:'TEST-01',status:'sem_acesso'}],sync_enabled:false})});
    await expect(api.call('audit-folders', snapshot)).resolves.toMatchObject({sync_enabled:false});
    expect(context.fetch).toHaveBeenCalledWith(base+'/functions/v1/drive-oauth/audit-folders',expect.objectContaining({method:'POST',cache:'no-store',credentials:'omit'}));
    expect(context.fetch.mock.calls[0][1].body).toBeUndefined();
  });
});

describe('Autorização em lote Matos', () => {
  const ids=['folder_allowed_01','folder_allowed_02'];
  const mimeType='application/vnd.google-apps.folder';
  it('rejeita IDs inválidos, repetidos e a raiz na seleção de subpastas',()=>{
    const {api}=setup();
    expect(api.validFolderIds(ids,'root_folder_001')).toBe(true);
    expect(api.validFolderIds([...ids,ids[0]],'root_folder_001')).toBe(false);
    expect(api.validFolderIds([...ids,'root_folder_001'],'root_folder_001')).toBe(false);
    expect(api.validFolderIds(['../invalid'],'root_folder_001')).toBe(false);
  });
  it('aceita apenas pastas previstas pelo servidor e rejeita seleção duplicada ou externa',()=>{
    const {api}=setup();
    expect(api.matchesFolders(ids.map(id=>({id,mimeType})),ids)).toBe(true);
    expect(api.matchesFolders([{id:ids[0],mimeType}],ids)).toBe(true);
    expect(api.matchesFolders([{id:'external_folder',mimeType}],ids)).toBe(false);
    expect(api.matchesFolders([{id:ids[0],mimeType},{id:ids[0],mimeType}],ids)).toBe(false);
    expect(api.matchesFolders([{id:ids[0],mimeType:'application/pdf'}],ids)).toBe(false);
    expect(api.matchesFolders([],ids)).toBe(false);
  });
  it('bloqueia autorização em lote para operador',async()=>{
    const {api,context}=setup('admin',false);
    await expect(api.call('picker-folders',snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
});

describe('Simulação de comprovantes', () => {
  it('bloqueia o administrador operacional antes de consultar a fila',async()=>{
    const {api,context}=setup('admin',false);
    await expect(api.call('receipt-preview',snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
  it('solicita somente uma simulação POST, sem IDs nem ações de upload',async()=>{
    const {api,context}=setup();
    context.fetch.mockResolvedValueOnce({ok:true,json:async()=>({mode:'simulation',total:0,items:[],sync_enabled:false})});
    await expect(api.call('receipt-preview',snapshot)).resolves.toMatchObject({mode:'simulation',sync_enabled:false});
    expect(context.fetch).toHaveBeenCalledWith(base+'/functions/v1/drive-oauth/receipt-preview',expect.objectContaining({method:'POST',cache:'no-store',credentials:'omit'}));
    expect(context.fetch.mock.calls[0][1].body).toBeUndefined();
    await expect(api.call('upload',snapshot)).rejects.toThrow();
  });
});

describe('Autorização e conferência financeira',()=>{
  const folders=['folder_finance_001','folder_month_0001'];
  const files=['receipt_file_0001'];
  it('aceita somente os IDs e tipos financeiros previstos pelo servidor',()=>{
    const {api}=setup();
    const folder={id:folders[0],mimeType:'application/vnd.google-apps.folder'};
    const file={id:files[0],mimeType:'application/pdf'};
    expect(api.matchesReceiptSelection([folder,file],folders,files)).toBe(true);
    expect(api.matchesReceiptSelection([file,file],folders,files)).toBe(false);
    expect(api.matchesReceiptSelection([{id:'other_file_0001',mimeType:'application/pdf'}],folders,files)).toBe(false);
    expect(api.matchesReceiptSelection([{id:folders[0],mimeType:'application/pdf'}],folders,files)).toBe(false);
    expect(api.matchesReceiptSelection([{id:files[0],mimeType:'application/vnd.google-apps.folder'}],folders,files)).toBe(false);
  });
  it('bloqueia verificação e autorização financeira para operador',async()=>{
    const {api,context}=setup('admin',false);
    for(const action of ['receipt-check','picker-receipts']) await expect(api.call(action,snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
  it('solicita somente conferência autenticada sem dados arbitrários',async()=>{
    const {api,context}=setup();
    context.fetch.mockResolvedValueOnce({ok:true,json:async()=>({mode:'receipt-verification',items:[],sync_enabled:false})});
    await expect(api.call('receipt-check',snapshot)).resolves.toMatchObject({mode:'receipt-verification',sync_enabled:false});
    expect(context.fetch).toHaveBeenCalledWith(base+'/functions/v1/drive-oauth/receipt-check',expect.objectContaining({method:'POST',cache:'no-store',credentials:'omit'}));
    expect(context.fetch.mock.calls[0][1].body).toBeUndefined();
  });
});

describe('Plano e histórico de arquivamento',()=>{
  it('impede consulta do plano pelo operador',async()=>{
    const {api,context}=setup('admin',false);
    await expect(api.call('archive-plan',snapshot)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
  it('permite apenas planejamento autenticado, não execução',async()=>{
    const {api,context}=setup();
    context.fetch.mockResolvedValueOnce({ok:true,json:async()=>({mode:'archive-plan',items:[],history:[],sync_enabled:false})});
    await expect(api.call('archive-plan',snapshot)).resolves.toMatchObject({mode:'archive-plan',sync_enabled:false});
    expect(context.fetch).toHaveBeenCalledWith(base+'/functions/v1/drive-oauth/archive-plan',expect.objectContaining({method:'POST',cache:'no-store',credentials:'omit'}));
    expect(context.fetch.mock.calls[0][1].body).toBeUndefined();
    await expect(api.call('archive-execute',snapshot)).rejects.toThrow();
  });
});
