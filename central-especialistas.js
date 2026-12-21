(() => {
  "use strict";
  const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone:"America/Rio_Branco"}).format(new Date());
  const daysUntil = (date, now) => Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(now + "T00:00:00Z")) / 86400000);
  function contracts(rows, now) {
    const active = rows.filter(row => row.status === "ativo");
    return ["Contratos ativos · " + active.length,
      "Vencem em até 30 dias · " + active.filter(row => row.data_fim && daysUntil(row.data_fim, now) >= 0 && daysUntil(row.data_fim, now) <= 30).length,
      "Vigência passada no cadastro · " + active.filter(row => row.data_fim && daysUntil(row.data_fim, now) < 0).length,
      "Ativos sem data final · " + active.filter(row => !row.data_fim).length,
      "Ativos sem arquivo indicado · " + active.filter(row => !row.arquivo_url?.trim()).length,
      "A assinatura exige conferência do documento."];
  }
  function documents(rows, now) {
    return ["Documentos cadastrados · " + rows.length,
      "Sem caminho de arquivo indicado · " + rows.filter(row => !row.arquivo_path?.trim()).length,
      "Sem vínculo com imóvel ou contrato · " + rows.filter(row => !row.imovel_id && !row.contrato_id).length,
      "Validade passada · " + rows.filter(row => row.validade && daysUntil(row.validade, now) < 0).length,
      "Sem validade informada · " + rows.filter(row => !row.validade).length];
  }
  function maintenance(rows) {
    const closed = new Set(["concluido","concluído","fechado","cancelado","resolvido"]);
    const open = rows.filter(row => !closed.has(String(row.status || "").toLowerCase()));
    return ["Chamados cadastrados · " + rows.length,
      "Abertos ou sem encerramento reconhecido · " + open.length,
      "Prioridade alta ou urgente nesse grupo · " + open.filter(row => ["alta","urgente","urgencia","urgência"].includes(String(row.prioridade || "").toLowerCase())).length,
      "Sem situação informada · " + rows.filter(row => !row.status).length];
  }
  if (typeof module !== "undefined" && module.exports) module.exports = {contracts, documents, maintenance};
  if (typeof document === "undefined") return;
  const allowed = () => typeof session !== "undefined" && session?.access_token &&
    currentRole === "admin" && matosIsSuperAdmin === true &&
    ["Dashboard","Pagamentos","Contratos","Documentos","Chamados"].includes(page);
  const agents = [
    {label:"Contratos", table:"contratos", fields:"id,status,data_fim,arquivo_url", analyze:rows => contracts(rows,today())},
    {label:"Documentos", table:"documentos", fields:"id,validade,arquivo_path,imovel_id,contrato_id", analyze:rows => documents(rows,today())},
    {label:"Manutenção", table:"manutencoes", fields:"id,status,prioridade", analyze:maintenance}
  ];
  async function readRows(agent, token) {
    const headers = authHeaders(token);
    const params = new URLSearchParams({select:agent.fields,order:"id.asc",limit:"200"});
    const rows = [];
    for (;;) {
      if (!allowed() || session.access_token !== token) throw new Error("Sessão alterada.");
      const batch = await request("/rest/v1/" + agent.table + "?" + params, {headers});
      if (!Array.isArray(batch)) throw new Error("Resposta inválida.");
      if (!batch.length) return rows;
      if (rows.length + batch.length > 5000) throw new Error("Limite de 5.000 registros excedido.");
      rows.push(...batch);
      params.set("id","gt." + batch[batch.length-1].id);
    }
  }
  function mount() {
    const existing = document.getElementById("central-especialistas");
    if (!allowed()) { existing?.remove(); return; }
    const content = document.getElementById("content");
    if (!content || existing) return;
    const panel = document.createElement("details");
    panel.id = "central-especialistas"; panel.className = "panel monteiro-central";
    panel.innerHTML = "<summary><span class='mc-icon' aria-hidden='true'>M</span><span><strong>Agentes especializados</strong><small>Central Monteiro · Consultas de leitura</small></span></summary><div class='rowactions'></div><div aria-live='polite'></div>";
    content.before(panel);
    const buttons = panel.querySelector(".rowactions"), output = panel.querySelector("[aria-live]");
    for (const agent of agents) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "btn secondary"; button.textContent = agent.label;
      button.onclick = async () => {
        const token = session?.access_token;
        if (!allowed()) return;
        for (const b of buttons.querySelectorAll("button")) b.disabled = true;
        output.textContent = "Consultando " + agent.label + "…";
        try {
          if (await request("/rest/v1/rpc/matos_is_superadmin",{method:"POST",headers:authHeaders(token),body:"{}"}) !== true)
            throw new Error("Acesso restrito ao superadministrador.");
          const rows = await readRows(agent,token);
          if (!panel.isConnected || !allowed() || session.access_token !== token) return;
          output.replaceChildren();
          for (const line of agent.analyze(rows)) {
            const p = document.createElement("p"); p.textContent = line; output.append(p);
          }
        } catch (error) { output.textContent = "Falha na consulta. " + error.message; }
        finally { for (const b of buttons.querySelectorAll("button")) b.disabled = false; }
      };
      buttons.append(button);
    }
  }
  new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});
  mount();
})();
