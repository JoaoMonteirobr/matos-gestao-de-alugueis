import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const context = { module: { exports: {} }, Date, Intl };
runInNewContext(readFileSync('monteiro-supervisor.js', 'utf8'), context);
const { summarize, validDate, dayDiff } = context.module.exports;
const day = '2026-12-21';
const empty = () => ({ financial: [], contracts: [], documents: [], maintenance: [] });

describe('Supervisor Central', () => {
  it('valida datas reais e diferenças sem horário de verão', () => {
    expect(validDate('2026-02-30')).toBe(false);
    expect(dayDiff('2026-12-22', day)).toBe(1);
    expect(dayDiff(null, day)).toBe(null);
  });
  it('prioriza pendências vencidas e urgências sem considerar comprovante prova bancária', () => {
    const result = summarize({
      financial: [
        { status: 'pendente', vencimento: '2026-12-20' },
        { status: 'pago', competencia: '2026-12-01', valor_pago: 900.25, tem_anexo: false },
      ],
      contracts: [{ status: 'ativo', data_fim: '2027-01-10', arquivo_url: 'arquivo' }],
      documents: [],
      maintenance: [{ status: 'aberto', prioridade: 'urgente' }],
    }, day);
    expect(result.level).toBe('urgent');
    expect(result.paidCents).toBe(90025);
    expect(result.paidCount).toBe(1);
    expect(result.actions.filter(a => a.level === 'urgent').length).toBe(2);
    expect(result.actions.some(a => a.title.includes('comprovante'))).toBe(true);
  });
  it('sinaliza fontes indisponíveis e valores ausentes', () => {
    const result = summarize({ ...empty(), documents: null, financial: [
      { status: 'pago', competencia: '2026-12-01', valor_pago: null, tem_anexo: true },
    ] }, day);
    expect(result.level).toBe('attention');
    expect(result.paidCents).toBe(null);
    expect(result.cards.find(c => c.area === 'Documentos').detail).toBe('Fonte indisponível');
  });
  it('mantém dados regulares e não classifica datas inválidas como vencidas', () => {
    expect(summarize(empty(), day).level).toBe('regular');
    const result = summarize({ ...empty(), contracts: [{ status: 'ativo', data_fim: '2026-02-30' }] }, day);
    expect(result.level).toBe('attention');
    expect(result.actions.some(a => a.title.includes('vigências encerradas'))).toBe(false);
  });
});
