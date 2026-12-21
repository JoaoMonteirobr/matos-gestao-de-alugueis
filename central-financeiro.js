(() => {
  "use strict";
  function cents(value) {
    const amount = Number(value ?? 0);
    const rounded = Math.round(amount * 100);
    if (!Number.isFinite(amount) || !Number.isSafeInteger(rounded)) throw new Error("Valor monetário inválido.");
    return rounded;
  }

  function analyze(rows, month) {
    const paid = rows.filter(row => row.status === "pago");
    const prior = paid.filter(row => row.data_pagamento && row.data_pagamento.slice(0, 7) < month);
    const total = list => list.reduce((sum, row) => sum + cents(row.valor_pago), 0);
    return { count: rows.length, paid: paid.length, cents: total(paid), prior: prior.length,
      priorCents: total(prior), missing: paid.filter(row => !row.tem_anexo).length,
      pending: rows.filter(row => ["pendente", "atrasado"].includes(row.status)).length };
  }
  function snapshot(rows, asOf) {
    return {as_of:asOf, payments:rows.map(row => ({
      id:row.id, due:row.vencimento, reference_date:row.competencia, payment_date:row.data_pagamento,
      amount_cents:cents(row.aluguel) + cents(row.outros_encargos), paid_cents:cents(row.valor_pago),
      status:row.status === "pago" ? "confirmed" : ["pendente","atrasado"].includes(row.status) ? "pending" : "unknown",
      proof:row.tem_anexo
    }))};
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { analyze, snapshot };
  if (typeof document === "undefined") return;

  const money = cents => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const allowed = () => typeof session !== "undefined" && session?.access_token &&
    currentRole === "admin" && matosIsSuperAdmin === true && ["Pagamentos", "Cobranças", "Dashboard"].includes(page);

  async function readMonth(token, month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Selecione uma competência válida.");
    const [year, m] = month.split("-").map(Number);
    const next = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    const headers = authHeaders(token);
    if (await request("/rest/v1/rpc/matos_is_superadmin", {method:"POST", headers, body:"{}"}) !== true)
      throw new Error("A consulta exige acesso de superadministrador.");
    const params = new URLSearchParams({select:"id,competencia,vencimento,data_pagamento,status,aluguel,outros_encargos,valor_pago,comprovante_path",order:"id.asc",limit:"200"});
    params.append("competencia","gte." + month + "-01");
    params.append("competencia","lt." + next);
    const rows = [];
    for (;;) {
      if (!allowed() || session.access_token !== token) throw new Error("Sessão alterada.");
      const batch = await request("/rest/v1/cobrancas?" + params, {headers});
      if (!Array.isArray(batch)) throw new Error("Resposta inválida.");
      if (!batch.length) return rows;
      if (rows.length + batch.length > 5000) throw new Error("Limite de 5.000 registros excedido.");
      rows.push(...batch.map(({comprovante_path, ...row}) => ({...row, tem_anexo: Boolean(comprovante_path?.trim())})));
      params.set("id","gt." + batch[batch.length-1].id);
    }
  }

  function mount() {
    const existing = document.getElementById("central-financeiro");
    if (!allowed()) { existing?.remove(); return; }
    const content = document.getElementById("content");
    if (!content || existing) return;
    const panel = document.createElement("details");
    panel.id = "central-financeiro";
    panel.className = "panel monteiro-central";
    panel.innerHTML = '<summary><span class="mc-icon" aria-hidden="true">R$</span><span><strong>Conferência financeira</strong><small>Central Monteiro · Cobranças por competência</small></span></summary><form><label>Competência <input type="month" required></label> <button class="btn primary">Conferir</button></form><div aria-live="polite"></div>';
    panel.querySelector("input").value = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Rio_Branco"}).format(new Date()).slice(0,7);
    content.before(panel);
    const form = panel.querySelector("form"), output = panel.querySelector("[aria-live]");
    form.onsubmit = async event => {
      event.preventDefault();
      const month = form.querySelector("input").value;
      const token = session?.access_token;
      if (!allowed()) return;
      const button = form.querySelector("button");
      button.disabled = true;
      output.textContent = "Conferindo cobranças…";
      try {
        const rows = await readMonth(token, month);
        if (!panel.isConnected || !allowed() || session.access_token !== token) return;
        const report = analyze(rows, month);
        output.replaceChildren();
        const lines = [
          month.split("-").reverse().join("/") + " · " + report.count + " cobrança(s)",
          report.paid + " paga(s) · " + money(report.cents) + " registrados no MATOS",
          report.missing + " paga(s) sem comprovante anexado",
          report.prior + " paga(s) em mês anterior · " + money(report.priorCents),
          report.pending + " com situação pendente ou atrasada no cadastro"
        ];
        for (const line of lines) { const p = document.createElement("p"); p.textContent = line; output.append(p); }
        const save = document.createElement("button");
        save.type = "button"; save.className = "btn secondary"; save.textContent = "Exportar para a Central local";
        save.onclick = () => {
          if (!allowed() || session.access_token !== token) return;
          const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Rio_Branco"}).format(new Date());
          const blob = new Blob([JSON.stringify(snapshot(rows,today))],{type:"application/json"});
          const link = document.createElement("a"); link.href = URL.createObjectURL(blob);
          link.download = "matos-cobrancas-" + month + ".json"; link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1500);
        };
        output.append(save);
      } catch (error) { output.textContent = "Falha na conferência. " + error.message; }
      finally { button.disabled = false; }
    };
  }
  new MutationObserver(mount).observe(document.body, {childList:true, subtree:true});
  mount();
})();
