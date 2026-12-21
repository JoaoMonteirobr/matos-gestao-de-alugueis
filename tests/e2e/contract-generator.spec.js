import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('Gerador comercial abre renovação e exporta somente após revisão', async ({ page }) => {
  await page.setContent('<main class="matos-portfolio-contracts"><div class="simple-toolbar"></div><div><button data-contract-edit="ct">Editar</button></div></main>');
  await page.evaluate(() => {
    Object.assign(window, {
      session: { access_token: 'test' }, currentRole: 'admin', matosIsSuperAdmin: true, page: 'Contratos',
      authHeaders: () => ({}), request: async (path, opts) => {
        if (path.includes('matos_reserve_contract_number')) return '01/' + JSON.parse(opts.body).p_ano;
        if (path.includes('matos_contract_number_history')) return [{ ano: 2027, sequencia: 1, modalidade: 'comercial', imovel_id: 'im', inquilino_id: 't', reservado_em: '2026-12-21T12:00:00Z' }];
        return true;
      }, dbGet: async () => [],
      cache: {
        contratos: [{ id: 'ct', imovel_id: 'im', inquilino_id: 't', data_fim: '2026-12-31', aluguel_atual: 900 }],
        imoveis: [{ id: 'im', nome: 'Loja fictícia', tipo: 'Loja', endereco: 'Rua teste', cidade: 'Rio Branco' }],
        inquilinos: [{ id: 't', nome: 'Inquilino fictício', cpf_cnpj: '52998224725', email: 'teste@example.com', telefone: '123' }],
      },
    });
  });
  await page.addStyleTag({ content: readFileSync('contract-generator.css', 'utf8') });
  await page.addScriptTag({ path: 'contract-generator.js' });
  await expect(page.getByRole('button', { name: 'Gerar contrato' })).toBeVisible();
  await page.getByRole('button', { name: 'Renovar' }).click();
  await expect(page.getByRole('heading', { name: 'Renovar contrato' })).toBeVisible();
  await expect(page.locator('[name="start"]')).toHaveValue('2027-01-01');
  await expect(page.locator('[name="rent"]')).toHaveValue('900');
  await expect(page.locator('[name="property"]')).toBeDisabled();
  await expect(page.getByText('Término calculado: 31/12/2027')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar Word' })).toHaveCount(0);
  const fields = {
    tenantAddress: 'Endereço fictício', registry: '123', registryOffice: 'Cartório fictício',
    activity: 'Comércio', ownerName: 'Locador fictício', ownerDoc: '12345678909', ownerQualification: 'Qualificação fictícia',
    ownerPhone: '123', payee: 'Favorecido', bank: 'Banco', agency: '123', account: '456', pix: 'chave fictícia',
    witness1: 'Testemunha A', witnessDoc1: '11144477735', witness2: 'Testemunha B', witnessDoc2: '39053344705',
  };
  for (const [key, value] of Object.entries(fields)) await page.locator('[name="' + key + '"]').fill(value);
  await page.locator('.matos-ct-confirm input').check();
  await page.getByRole('button', { name: 'Pré-visualizar minuta' }).click();
  await expect(page.locator('.matos-ct-status')).toContainText('Confira a minuta');
  await expect(page.locator('.matos-ct-paper')).toContainText('CLÁUSULA 18ª');
  await expect(page.getByRole('button', { name: 'Baixar Word' })).toBeDisabled();
  const year = await page.locator('[name="numberYear"]').inputValue();
  await page.getByRole('button', { name: 'Reservar número e liberar arquivos' }).click();
  await expect(page.getByText('Número reservado: 01/' + year)).toBeVisible();
  const wordPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar Word' }).click();
  const word = await wordPromise;
  expect(word.suggestedFilename()).toBe('MINUTA_MATOS_01-' + year + '.docx');
  expect(readFileSync(await word.path()).subarray(0, 4).toString('hex')).toBe('504b0304');
  await page.addScriptTag({ path: 'vendor/jspdf.umd.min.js' });
  await page.evaluate(() => { window.ensurePdfLibraries = async () => {}; });
  const pdfPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar PDF' }).click();
  const pdf = await pdfPromise;
  expect(readFileSync(await pdf.path()).subarray(0, 5).toString()).toBe('%PDF-');
  await page.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Histórico de numeração' }).click();
  await expect(page.getByText('01/2027', { exact: true })).toBeVisible();
  await page.evaluate(() => { window.matosIsSuperAdmin = false; document.body.append(document.createElement('span')); });
  await expect(page.locator('#matos-contract-generator')).toHaveCount(0);
});
