import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
const context = { module: { exports: {} }, Date, Intl };
runInNewContext(readFileSync('contract-generator.js', 'utf8'), context);
const { endDate, nextDay, documentValid, rentWords, build } = context.module.exports;
function cpf(base) {
  let s = base;
  for (let n = 9; n <= 10; n++) {
    const sum = Array.from(s).reduce((a, b, i) => a + Number(b) * (n + 1 - i), 0);
    const d = (sum * 10) % 11;
    s += String(d === 10 ? 0 : d);
  }
  return s;
}
const fixture = () => ({
  number: '01/2027', ownerName: 'Locador fictício', ownerDoc: cpf('123456789'), ownerQualification: 'qualificação fictícia', ownerPhone: '123',
  tenantName: 'Locatário fictício', tenantDoc: cpf('321654987'), tenantAddress: 'Endereço fictício', tenantPhone: '456', tenantEmail: 'teste@example.com',
  propertyAddress: 'Imóvel fictício', propertyCity: 'Rio Branco/AC', registry: '123', registryOffice: 'Cartório fictício', description: 'Loja fictícia', activity: 'Comércio',
  payee: 'Favorecido fictício', bank: 'Banco', agency: '123', account: '456', pix: 'chave fictícia', witness1: 'Testemunha A', witnessDoc1: cpf('123123123'), witness2: 'Testemunha B', witnessDoc2: cpf('456456456'),
  start: '2027-01-01', months: '12', rent: '900.25',
});
describe('Gerador 2027', () => {
  it('calcula datas e valores', () => {
    expect(endDate('2027-01-01', 12)).toBe('2027-12-31');
    expect(endDate('2027-01-31', 1)).toBe('2027-02-28');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(rentWords(90025)).toBe('novecentos reais e vinte e cinco centavos');
    expect(documentValid('11111111111')).toBe(false);
  });
  it('preenche as 18 cláusulas, assinaturas e condições específicas', () => {
    const result = build({ ...fixture(), extra: 'Condição fictícia.' });
    expect(result.text).toContain('CLÁUSULA 19ª');
    expect(result.text).toContain('CLÁUSULA 18ª');
    expect(result.text).toContain('5º (quinto) dia útil');
    expect(result.text).toContain('900,25');
    expect(result.text).not.toMatch(/\{\{\w+\}\}/);
    expect(result.end).toBe('2027-12-31');
  });
  it('distingue as regras residenciais de prazo e mantém assinaturas digitais', () => {
    const short = build({ ...fixture(), modality: 'residencial', activity: '', months: '12' });
    const long = build({ ...fixture(), modality: 'residencial', activity: '', months: '30', number: '01/2026' });
    expect(short.text).toContain('DE IMÓVEL RESIDENCIAL');
    expect(short.text).toContain('art. 47');
    expect(short.text).not.toContain('arts. 56 e 57');
    expect(long.text).toContain('art. 46');
    expect(long.text).toContain('ASSINATURAS DIGITAIS');
    expect(long.text).not.toContain('atividade comercial');
  });
  it('bloqueia dados incompletos e sobreposição em renovação', () => {
    expect(() => build({ ...fixture(), tenantDoc: '' })).toThrow();
    expect(() => build({ ...fixture(), previousEnd: '2027-01-01' })).toThrow();
    expect(build({ ...fixture(), previousEnd: '2026-12-31' }).text).toContain('31/12/2026');
    expect(() => build({ ...fixture(), rent: '0' })).toThrow();
  });
});
