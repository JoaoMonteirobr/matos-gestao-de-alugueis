import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

function loadAgent(file) {
  const context = { module: { exports: {} }, Date, Intl };
  runInNewContext(readFileSync(file, 'utf8'), context);
  return context.module.exports;
}

describe('Central Monteiro', () => {
  it('soma pagamentos em centavos e separa antecipações e anexos', () => {
    const { analyze, snapshot } = loadAgent('central-financeiro.js');
    const rows = [
      { id: 'a', status: 'pago', valor_pago: 900.25, aluguel: 900, outros_encargos: 0.25, data_pagamento: '2026-10-31', tem_anexo: false },
      { id: 'b', status: 'pendente', valor_pago: null, aluguel: 800, tem_anexo: false },
    ];
    expect(analyze(rows, '2026-11')).toEqual({ count: 2, paid: 1, cents: 90025, prior: 1, priorCents: 90025, missing: 1, pending: 1 });
    expect(snapshot(rows, '2026-11-05').payments[0].amount_cents).toBe(90025);
    expect(() => analyze([{ status: 'pago', valor_pago: 'inválido' }], '2026-11')).toThrow();
  });

  it('distingue vigência, arquivos, vínculos e chamados', () => {
    const { contracts, documents, maintenance } = loadAgent('central-especialistas.js');
    expect(Array.from(contracts([{ status: 'ativo', data_fim: '2026-12-31' }], '2026-12-20'))).toContain('Vencem em até 30 dias · 1');
    expect(Array.from(documents([{ validade: '2026-12-01' }], '2026-12-20'))).toContain('Validade passada · 1');
    expect(Array.from(maintenance([{ status: 'concluido' }, { status: 'aberto', prioridade: 'alta' }]))).toContain('Prioridade alta ou urgente nesse grupo · 1');
  });
});
