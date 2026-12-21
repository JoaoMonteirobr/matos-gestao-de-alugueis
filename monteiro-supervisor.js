(() => {
  "use strict";
  const levels = { urgent: 0, attention: 1, regular: 2 };
  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  }
  function dayDiff(value, today) {
    return validDate(value) && validDate(today)
      ? (Date.parse(value + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000 : null;
  }
  function localDay() {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Rio_Branco" }).format(new Date());
  }
  function summarize(sources, today) {
    const actions = [];
    const cards = [];
    const add = (level, area, count, title, route) => {
      if (count) actions.push({ level, area, count, title, route });
    };
    const card = (area, value, detail, level, route) => cards.push({ area, value, detail, level, route });
    const unavailable = (area, route) => {
      card(area, "—", "Fonte indisponível", "attention", route);
      add("attention", area, 1, "Verificar disponibilidade da fonte", route);
    };
    const routes = { financial: "Pagamentos", contracts: "Contratos", documents: "Documentos", maintenance: "Chamados" };
    if (!Array.isArray(sources.financial)) unavailable("Financeiro", routes.financial);
    else {
      const rows = sources.financial;
      const pending = rows.filter(r => ["pendente", "atrasado"].includes(r.status));
      const overdue = pending.filter(r => { const d = dayDiff(r.vencimento, today); return d !== null && d < 0; });
      const due = pending.filter(r => r.vencimento === today);
      const paid = rows.filter(r => r.status === "pago" && typeof r.competencia === "string" && r.competencia.slice(0, 7) === today.slice(0, 7));
      const missing = paid.filter(r => !r.tem_anexo);
      const invalid = pending.filter(r => !validDate(r.vencimento)).length;
      const unknown = rows.filter(r => !["pago", "pendente", "atrasado"].includes(r.status)).length;
      const inconsistent = pending.filter(r => r.status === "atrasado" && dayDiff(r.vencimento, today) > 0).length;
      const amounts = paid.map(r => r.valor_pago === null || r.valor_pago === undefined || r.valor_pago === "" ? NaN : Number(r.valor_pago));
      const validAmounts = amounts.every(n => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 100)));
      const cents = validAmounts ? amounts.reduce((sum, n) => sum + Math.round(n * 100), 0) : null;
      card("Financeiro", overdue.length, "Pendentes após vencimento", overdue.length ? "urgent" : due.length || missing.length || invalid || unknown || inconsistent || !validAmounts ? "attention" : "regular", routes.financial);
      add("urgent", "Financeiro", overdue.length, "Conciliar pendências após vencimento antes de cobrar", routes.financial);
      add("attention", "Financeiro", due.length, "Conferir vencimentos de hoje", routes.financial);
      add("attention", "Financeiro", missing.length, "Conferir pagamentos sem comprovante indicado", routes.financial);
      add("attention", "Financeiro", invalid, "Revisar cobranças sem vencimento válido", routes.financial);
      add("attention", "Financeiro", unknown + inconsistent, "Revisar situações de cobrança inconsistentes", routes.financial);
      if (!validAmounts || (cents !== null && !Number.isSafeInteger(cents)))
        add("attention", "Financeiro", 1, "Revisar valores pagos informados", routes.financial);
      sources = { ...sources, paidCount: paid.length, paidCents: validAmounts && Number.isSafeInteger(cents) ? cents : null };
    }
    if (!Array.isArray(sources.contracts)) unavailable("Contratos", routes.contracts);
    else {
      const active = sources.contracts.filter(r => r.status === "ativo");
      const expired = active.filter(r => { const d = dayDiff(r.data_fim, today); return d !== null && d < 0; }).length;
      const soon = active.filter(r => { const d = dayDiff(r.data_fim, today); return d !== null && d >= 0 && d <= 30; }).length;
      const incomplete = active.filter(r => !validDate(r.data_fim) || !String(r.arquivo_url || "").trim()).length;
      card("Contratos", soon, "Vencem em até 30 dias", expired || soon || incomplete ? "attention" : "regular", routes.contracts);
      add("attention", "Contratos", expired, "Verificar vigências encerradas no cadastro", routes.contracts);
      add("attention", "Contratos", soon, "Planejar revisão das renovações próximas", routes.contracts);
      add("attention", "Contratos", incomplete, "Conferir datas e arquivos dos contratos ativos", routes.contracts);
    }
    if (!Array.isArray(sources.documents)) unavailable("Documentos", routes.documents);
    else {
      const expired = sources.documents.filter(r => { const d = dayDiff(r.validade, today); return d !== null && d < 0; }).length;
      const missing = sources.documents.filter(r => !String(r.arquivo_path || "").trim()).length;
      const invalid = sources.documents.filter(r => r.validade && !validDate(r.validade)).length;
      const unlinked = sources.documents.filter(r => !r.imovel_id && !r.contrato_id).length;
      card("Documentos", sources.documents.length, "Documentos cadastrados", expired || missing || unlinked || invalid ? "attention" : "regular", routes.documents);
      add("attention", "Documentos", invalid, "Revisar datas de validade inválidas", routes.documents);
      add("attention", "Documentos", expired, "Revisar documentos com validade passada", routes.documents);
      add("attention", "Documentos", missing, "Conferir arquivos não indicados", routes.documents);
      add("attention", "Documentos", unlinked, "Revisar vínculos de documentos", routes.documents);
    }
    if (!Array.isArray(sources.maintenance)) unavailable("Manutenção", routes.maintenance);
    else {
      const closed = new Set(["concluido", "concluído", "fechado", "cancelado", "resolvido"]);
      const open = sources.maintenance.filter(r => !closed.has(String(r.status || "").toLowerCase()));
      const urgent = open.filter(r => ["urgente", "urgencia", "urgência"].includes(String(r.prioridade || "").toLowerCase())).length;
      const high = open.filter(r => String(r.prioridade || "").toLowerCase() === "alta").length;
      card("Manutenção", open.length, "Chamados abertos ou sem encerramento", urgent ? "urgent" : open.length ? "attention" : "regular", routes.maintenance);
      add("urgent", "Manutenção", urgent, "Revisar chamados de prioridade urgente", routes.maintenance);
      add("attention", "Manutenção", high, "Encaminhar chamados de prioridade alta", routes.maintenance);
      add("attention", "Manutenção", open.filter(r => !["alta", "urgente", "urgencia", "urgência"].includes(String(r.prioridade || "").toLowerCase())).length, "Revisar chamados em aberto", routes.maintenance);
    }
    actions.sort((a, b) => levels[a.level] - levels[b.level] || b.count - a.count);
    const level = actions.some(a => a.level === "urgent") ? "urgent" : actions.length ? "attention" : "regular";
    return { level, cards, actions, paidCount: sources.paidCount ?? null, paidCents: sources.paidCents ?? null };
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { summarize, validDate, dayDiff };
  if (typeof document === "undefined") return;
  const permitted = () => typeof session !== "undefined" && session?.access_token &&
    currentRole === "admin" && matosIsSuperAdmin === true && page === "Dashboard";
  const definitions = {
    financial: ["cobrancas", "id,status,competencia,vencimento,valor_pago,comprovante_path"],
    contracts: ["contratos", "id,status,data_fim,arquivo_url"],
    documents: ["documentos", "id,validade,arquivo_path,imovel_id,contrato_id"],
    maintenance: ["manutencoes", "id,status,prioridade"]
  };
  let cache = null, generation = 0, busy = false, activeToken = null;
  async function readSource(table, fields, token) {
    const params = new URLSearchParams({ select: fields, order: "id.asc", limit: "200" });
    const rows = [];
    for (;;) {
      if (!permitted() || session.access_token !== token) throw new Error("Sessão alterada.");
      const batch = await request("/rest/v1/" + table + "?" + params, { headers: authHeaders(token) });
      if (!Array.isArray(batch)) throw new Error("Resposta inválida.");
      if (!batch.length) break;
      const last = batch[batch.length - 1].id;
      if (!last || params.get("id") === "gt." + last || rows.length + batch.length > 5000) throw new Error("Consulta incompleta.");
      rows.push(...batch);
      params.set("id", "gt." + last);
    }
    return table === "cobrancas" ? rows.map(({ comprovante_path, ...r }) => ({ ...r, tem_anexo: Boolean(comprovante_path?.trim()) })) : rows;
  }
  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  const labels = { urgent: "Urgente", attention: "Atenção", regular: "Regular" };
  function routeButton(route) {
    const b = element("button", "ms-link", "Abrir " + route);
    b.type = "button";
    b.onclick = () => { if (permitted() && typeof goQuick === "function") goQuick(route); };
    return b;
  }
  function render(panel, result, day) {
    const body = panel.querySelector(".ms-body");
    body.replaceChildren();
    const status = element("div", "ms-status ms-" + result.level, labels[result.level]);
    const heading = element("div", "ms-overview");
    heading.append(status, element("span", "", "Referência " + day.split("-").reverse().join("/")));
    body.append(heading);
    if (result.paidCount !== null) {
      const amount = result.paidCents === null ? "valor indisponível" :
        (result.paidCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      body.append(element("p", "ms-total", "Competência atual · " + result.paidCount + " paga(s) · " + amount + " registrados"));
    }
    const grid = element("div", "ms-grid");
    for (const c of result.cards) {
      const item = element("article", "ms-card");
      item.append(element("span", "ms-area", c.area), element("strong", "ms-value", String(c.value)),
        element("span", "ms-detail", c.detail), element("span", "ms-tag ms-" + c.level, labels[c.level]), routeButton(c.route));
      grid.append(item);
    }
    body.append(grid, element("h3", "ms-heading", "Ações recomendadas"));
    if (!result.actions.length) body.append(element("p", "ms-empty", "Nenhuma pendência identificada nas fontes consultadas."));
    else {
      const list = element("ul", "ms-actions");
      for (const a of result.actions) {
        const li = element("li", "ms-action");
        li.append(element("span", "ms-tag ms-" + a.level, labels[a.level]), element("span", "ms-action-text", a.title + " · " + a.count), routeButton(a.route));
        list.append(li);
      }
      body.append(list);
    }
    body.append(element("p", "ms-note", "Indicadores cadastrais. Confirme os registros antes de cobrar ou alterar dados."));
  }
  async function refresh(panel, token, day) {
    const seq = ++generation;
    busy = true;
    activeToken = token;
    const button = panel.querySelector(".ms-refresh");
    button.disabled = true;
    panel.querySelector(".ms-body").textContent = "Consultando fontes…";
    const current = () => seq === generation && permitted() && session.access_token === token && panel.isConnected;
    try {
      const admin = await request("/rest/v1/rpc/matos_is_superadmin", { method: "POST", headers: authHeaders(token), body: "{}" });
      if (!current()) return;
      if (admin !== true) throw new Error("Acesso restrito.");
      const entries = await Promise.all(Object.entries(definitions).map(async ([key, [table, fields]]) => {
        try { return [key, await readSource(table, fields, token)]; } catch { return [key, null]; }
      }));
      if (!current()) return;
      const result = summarize(Object.fromEntries(entries), day);
      cache = { token, day, result };
      render(panel, result, day);
    } catch {
      if (current()) panel.querySelector(".ms-body").textContent = "Não foi possível consultar o Supervisor. Verifique o acesso e tente atualizar.";
    } finally {
      if (seq === generation) { busy = false; activeToken = null; button.disabled = false; }
    }
  }
  function mount() {
    let panel = document.getElementById("monteiro-supervisor");
    if (!permitted()) {
      if (panel || cache || busy) { panel?.remove(); cache = null; generation++; busy = false; activeToken = null; }
      return;
    }
    const content = document.getElementById("content");
    if (!content) return;
    const token = session.access_token, day = localDay();
    if (busy && activeToken !== token) { generation++; busy = false; activeToken = null; panel?.remove(); panel = null; }
    if (cache && cache.token !== token) { cache = null; generation++; busy = false; panel?.remove(); panel = null; }
    if (!panel) {
      panel = element("section", "monteiro-supervisor");
      panel.id = "monteiro-supervisor";
      panel.innerHTML = '<header class="ms-header"><div><span class="ms-kicker">Central Monteiro</span><h2>Supervisor Central</h2><p>Resumo diário da carteira</p></div><button type="button" class="ms-refresh">Atualizar</button></header><div class="ms-body" aria-live="polite"></div>';
      (document.getElementById("central-financeiro") || document.getElementById("central-especialistas") || content).before(panel);
      panel.querySelector(".ms-refresh").onclick = () => { if (!busy && permitted()) refresh(panel, session.access_token, localDay()); };
      if (cache && cache.day === day) render(panel, cache.result, day);
      else { if (busy) { generation++; busy = false; } refresh(panel, token, day); }
    } else if (cache && cache.day !== day && !busy) refresh(panel, token, day);
  }
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("focus", mount);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) mount(); });
  setInterval(() => { if (!document.hidden) mount(); }, 60000);
  mount();
})();
