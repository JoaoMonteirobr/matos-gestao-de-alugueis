(function () {
  'use strict';

  // Busca somente em tabelas com RLS usando o JWT da sessão atual.
  // Nenhum dado é persistido no navegador, enviado à telemetria ou exposto sem login.
  var SOURCES = [
    { table: 'imoveis', fields: 'id,nome,tipo,endereco,numero,complemento,bairro,cidade,status,inquilino_id,created_at' },
    { table: 'inquilinos', fields: 'id,nome,cpf_cnpj,telefone,email,status,created_at' },
    { table: 'cobrancas', fields: 'id,contrato_id,imovel_id,inquilino_id,competencia,vencimento,aluguel,outros_encargos,valor_pago,data_pagamento,status,created_at' },
    { table: 'contratos', fields: 'id,imovel_id,inquilino_id,data_inicio,data_fim,aluguel_atual,status,created_at' },
    { table: 'manutencoes', fields: 'id,imovel_id,inquilino_id,categoria,descricao,prioridade,status,data_abertura,created_at' },
  ];
  var TYPES = [
    { kind: 'todos', label: 'Todos' },
    { kind: 'imoveis', label: 'Imóveis' },
    { kind: 'inquilinos', label: 'Inquilinos' },
    { kind: 'cobrancas', label: 'Pagamentos' },
    { kind: 'contratos', label: 'Contratos' },
    { kind: 'manutencoes', label: 'Chamados' },
  ];
  var TTL_MS = 120000;
  var indexState = null;
  var overlay = null;
  var filtered = [];
  var detailItem = null;
  var currentQuery = '';
  var selectedType = 'todos';
  var searchTimer = null;
  var keyboardBound = false;
  var stopReveal = null;
  var LIST_SELECTOR = {
    Cadastros: '.matos-portfolio-properties',
    Inquilinos: '.matos-portfolio-tenants',
    Pagamentos: '#paymentMonth',
    Contratos: '.matos-portfolio-contracts',
    Chamados: '[data-matos-search-list="manutencoes"]',
    Relatórios: '#simpleReportMonth',
  };

  function safe(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function normalize(value) {
    return window.MatosSearchCore.normalize(value);
  }
  function shortText(value, max) {
    var str = String(value || '').trim();
    return str.length > max ? str.slice(0, max - 1) + '…' : str;
  }
  function brDate(value) {
    var text = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '—';
    return text.slice(8, 10) + '/' + text.slice(5, 7) + '/' + text.slice(0, 4);
  }
  function brMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function monthLabel(date) {
    var parts = String(date || '').slice(0, 7).split('-');
    var months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    var month = Number(parts[1]);
    return /^\d{4}$/.test(parts[0]) && month >= 1 && month <= 12
      ? months[month - 1] + '/' + parts[0] : 'Sem competência';
  }
  function propertyLabel(row) {
    if (!row) return 'Imóvel não identificado';
    return row.nome || [row.endereco, row.numero, row.complemento].filter(Boolean).join(', ') || 'Imóvel';
  }
  function textFor(kind, pieces) {
    return normalize([kind].concat(pieces).filter(Boolean).join(' '));
  }
  function entry(kind, row, title, subtitle, status, fields, terms) {
    return {
      key: kind + ':' + row.id,
      kind: kind,
      id: row.id,
      title: title,
      subtitle: subtitle,
      status: status || '',
      details: fields,
      searchText: textFor(kind, [title, subtitle, status, row.id].concat(terms || [])),
      period: String(row.competencia || row.vencimento || '').slice(0, 7),
    };
  }
  function buildIndex(data) {
    var properties = data.imoveis || [];
    var tenants = data.inquilinos || [];
    var contracts = data.contratos || [];
    // Índices tipados e associações em tempo linear; sem consultas extras ao banco.
    var linkedRecords = window.MatosSearchCore.linkCatalog(data);
    var cById = linkedRecords.contractsById;
    var byProperty = function (id) { return linkedRecords.propertiesById.get(id); };
    var byTenant = function (id) { return linkedRecords.tenantsById.get(id); };
    var result = [];

    properties.forEach(function (p) {
      var label = propertyLabel(p);
      var address = [p.endereco, p.numero, p.complemento, p.bairro].filter(Boolean).join(', ');
      var resident = byTenant(p.inquilino_id);
      result.push(entry('imoveis', p, label, address || p.tipo || 'Imóvel', p.status, [
        ['Endereço', address || 'Não informado'], ['Tipo', p.tipo || '—'],
        ['Inquilino', resident && resident.nome || '—'], ['Situação', p.status || '—'],
      ], [p.tipo, p.cidade, resident && resident.nome]));
    });
    tenants.forEach(function (t) {
      var home = linkedRecords.homeForTenant(t.id);
      var property = home && propertyLabel(home) || 'Sem imóvel vinculado';
      result.push(entry('inquilinos', t, t.nome || 'Inquilino', property, t.status, [
        ['Nome', t.nome || '—'], ['Imóvel', property], ['Situação', t.status || '—'],
      ], [t.telefone, t.email, t.cpf_cnpj, property, home && [home.endereco, home.numero, home.bairro].join(' ')]));
    });
    contracts.forEach(function (c) {
      var p = byProperty(c.imovel_id), t = byTenant(c.inquilino_id);
      var place = propertyLabel(p);
      var person = t && t.nome || 'Inquilino não identificado';
      var period = brDate(c.data_inicio) + ' a ' + brDate(c.data_fim);
      result.push(entry('contratos', c, 'Contrato · ' + place, person + ' · ' + period, c.status, [
        ['Imóvel', place], ['Inquilino', person], ['Início', brDate(c.data_inicio)],
        ['Término', brDate(c.data_fim)], ['Aluguel atual', brMoney(c.aluguel_atual)],
        ['Situação', c.status || '—'],
      ], [place, person, c.data_inicio, c.data_fim, brMoney(c.aluguel_atual), 'locação', p && [p.endereco, p.numero, p.bairro].join(' ')]));
    });
    (data.cobrancas || []).forEach(function (pay) {
      var ct = cById.get(pay.contrato_id);
      var p = byProperty(pay.imovel_id || ct && ct.imovel_id);
      var t = byTenant(pay.inquilino_id || ct && ct.inquilino_id);
      var place = propertyLabel(p);
      var person = t && t.nome || 'Inquilino não identificado';
      var period = monthLabel(pay.competencia || pay.vencimento);
      var paid = Number(pay.valor_pago || 0);
      var rent = Number(pay.aluguel || 0);
      var extras = Number(pay.outros_encargos || 0);
      var total = rent + extras;
      var situation = pay.status || (paid >= total && total > 0 ? 'pago' : 'pendente');
      var title = 'Pagamento · ' + period;
      result.push(entry('cobrancas', pay, title, person + ' · ' + place, situation, [
        ['Mês de referência', period], ['Inquilino', person], ['Imóvel', place],
        ['Vencimento', brDate(pay.vencimento)], ['Data do pagamento', brDate(pay.data_pagamento)],
        ['Aluguel', brMoney(rent)], ['Outros encargos registrados', brMoney(extras)],
        ['Previsto', brMoney(total)], ['Recebido', brMoney(paid)], ['Situação', situation],
      ], [person, place, pay.competencia, pay.vencimento, brDate(pay.vencimento), pay.data_pagamento,
        brMoney(total), brMoney(paid), String(total), String(paid), 'aluguel', 'recebimento', p && [p.endereco, p.numero, p.bairro].join(' ')]));
    });
    (data.manutencoes || []).forEach(function (call) {
      var p = byProperty(call.imovel_id), t = byTenant(call.inquilino_id);
      var place = propertyLabel(p);
      var person = t && t.nome || '—';
      var category = call.categoria || 'Manutenção';
      result.push(entry('manutencoes', call, 'Chamado · ' + category,
        shortText(call.descricao, 110) + ' · ' + place, call.status, [
          ['Categoria', category], ['Descrição', call.descricao || '—'],
          ['Imóvel', place], ['Inquilino', person], ['Abertura', brDate(call.data_abertura)],
          ['Prioridade', call.prioridade || '—'], ['Situação', call.status || '—'],
        ], [call.descricao, call.prioridade, call.data_abertura, place, person, 'solicitação', 'reparo', p && [p.endereco, p.numero, p.bairro].join(' ')]));
    });
    return result;
  }
  // A regra de ordenação e filtros é compilada do TypeScript.
  function searchIndex(items, query, kind, limit) {
    return window.MatosSearchCore.searchIndex(items, query, kind, limit);
  }
  function canSearch() {
    return !!(session && session.user && session.access_token &&
      ['admin', 'proprietario', 'proprietario_consulta'].includes(currentRole));
  }
  function identity() {
    return canSearch() ? {
      id: session.user.id,
      token: session.access_token,
      key: session.user.id + '|' + currentRole + '|' + session.access_token,
    } : null;
  }
  function clearIndex() {
    indexState = null;
    if (stopReveal) stopReveal();
    close();
  }
  async function fetchCategory(source, token) {
    var rows = [];
    for (var offset = 0; offset < 5000; offset += 500) {
      var url = '/rest/v1/' + source.table + '?select=' + source.fields +
        '&order=created_at.desc,id.desc&limit=500&offset=' + offset;
      var batch = await request(url, { headers: authHeaders(token) });
      if (!Array.isArray(batch)) throw new Error('Resposta inesperada ao consultar ' + source.table);
      rows.push.apply(rows, batch);
      if (batch.length < 500) break;
    }
    return rows;
  }
  function isCurrent(state) {
    var who = identity();
    return indexState === state && who && who.key === state.key;
  }
  function refreshResults(state) {
    var input = document.getElementById('matos_search_input');
    if (!isCurrent(state) || !input || input.value.trim().slice(0, 100) !== currentQuery ||
        normalize(currentQuery).length < 2) return;
    if (detailItem) {
      var updated = state.records.find(function (item) { return item.key === detailItem.key; });
      if (updated) renderDetail(updated, true);
    } else {
      renderResults();
    }
  }
  function ensureIndex(who, retry) {
    var state = indexState;
    if (state && state.key === who.key && (state.pending.size || Date.now() - state.at < TTL_MS) && !retry) return;
    if (retry && (!state || state.key !== who.key || state.pending.size || !state.failed.size)) return;
    if (!retry) {
      state = { key: who.key, data: {}, records: [], pending: new Set(), failed: new Set(), at: 0 };
      indexState = state;
    }
    var sources = SOURCES.filter(function (source) { return !retry || state.failed.has(source.table); });
    sources.forEach(function (source) {
      state.pending.add(source.table);
      state.failed.delete(source.table);
    });
    sources.forEach(function (source) {
      function settle(rows) {
        if (!isCurrent(state)) return;
        state.pending.delete(source.table);
        if (rows) {
          state.data[source.table] = rows;
          state.records = buildIndex(state.data);
        } else {
          state.failed.add(source.table);
        }
        if (!state.pending.size) state.at = Date.now();
        refreshResults(state);
      }
      fetchCategory(source, who.token).then(settle, function () { settle(null); });
    });
  }
  function label(kind) {
    var choice = TYPES.find(function (x) { return x.kind === kind; });
    return choice ? choice.label : 'Registro';
  }
  function permittedSection(item) {
    var candidates = {
      imoveis: ['Cadastros', 'Imóveis'],
      inquilinos: ['Inquilinos'],
      cobrancas: ['Pagamentos', 'Cobranças'],
      contratos: ['Contratos'],
      manutencoes: ['Chamados', 'Manutenção'],
    }[item.kind] || [];
    var visible = Array.prototype.map.call(document.querySelectorAll('.side [data-page]'), function (button) {
      return button.getAttribute('data-page');
    });
    return candidates.concat(['Relatórios', 'Dashboard']).find(function (x) { return visible.includes(x); }) || null;
  }
  function root() { return document.getElementById('matos_global_search'); }
  function close() {
    clearTimeout(searchTimer);
    var existing = root();
    if (existing) existing.remove();
    overlay = null;
    filtered = [];
    detailItem = null;
    var header = document.getElementById('matos_global_header');
    if (header) header.value = '';
    document.body.classList.remove('matos-search-open');
  }
  function showHint(message) {
    var panel = document.getElementById('matos_search_content');
    if (panel) panel.innerHTML = '<div class="matos-search-state" role="status">' + safe(message) + '</div>';
  }
  function renderResults() {
    var panel = document.getElementById('matos_search_content');
    var filterBar = document.getElementById('matos_search_filters');
    if (!panel || !filterBar) return;
    filterBar.querySelectorAll('[data-search-type]').forEach(function (button) {
      var active = button.getAttribute('data-search-type') === selectedType;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    var activeResult = document.activeElement && document.activeElement.getAttribute('data-search-key');
    var canRestore = activeResult || panel.contains(document.activeElement);
    detailItem = null;
    var state = indexState && isCurrent(indexState) ? indexState : null;
    var pending = state && state.pending.size;
    var failed = state && state.failed.size;
    var note = pending ? 'Ainda buscando em outras categorias…' : failed ? 'Não foi possível consultar todas as categorias.' : '';
    var retry = !pending && failed ? ' <button type="button" class="matos-search-back" data-search-retry="1">Tentar novamente</button>' : '';
    filtered = searchIndex(state ? state.records : [], currentQuery, selectedType, 30);
    if (!filtered.length) {
      var empty = pending ? 'Buscando registros do seu acesso…' : failed ? note : 'Nenhum registro encontrado. Confira o nome, endereço, competência ou situação.';
      panel.innerHTML = '<div class="matos-search-state" role="status">' + safe(empty) + retry + '</div>';
      if (canRestore) document.getElementById('matos_search_input').focus();
      return;
    }
    panel.innerHTML = '<p class="matos-search-count" role="status">' + filtered.length +
      (filtered.length === 30 ? ' primeiros resultados' : ' resultado(s)') +
      (note ? ' · ' + safe(note) : ' · selecione um registro para ver os detalhes') + retry +
      '</p><div class="matos-search-results">' +
      filtered.map(function (item, i) {
        return '<button type="button" class="matos-search-result" data-search-position="' + i +
          '" data-search-key="' + safe(item.key) + '"><span class="matos-search-kind">' + safe(label(item.kind)) +
          '</span><strong>' + safe(item.title) + '</strong><small>' + safe(item.subtitle) +
          '</small>' + (item.status ? '<span class="matos-search-status">' + safe(item.status) + '</span>' : '') +
          '</button>';
      }).join('') + '</div>';
    if (canRestore) {
      var replacement = Array.prototype.find.call(panel.querySelectorAll('[data-search-key]'), function (button) {
        return activeResult && button.getAttribute('data-search-key') === activeResult;
      });
      (replacement || document.getElementById('matos_search_input')).focus({ preventScroll: true });
    }
  }
  function renderDetail(item, refresh) {
    detailItem = item;
    var panel = document.getElementById('matos_search_content');
    if (!panel) return;
    var target = permittedSection(item);
    var previousFocus = document.activeElement;
    var focusSelector = previousFocus && previousFocus.hasAttribute('data-search-go') ? '[data-search-go]' : '[data-search-back]';
    var shouldFocus = !refresh || panel.contains(previousFocus);
    var state = indexState && isCurrent(indexState) ? indexState : null;
    var note = state && state.pending.size ? '<p class="muted">Ainda carregando vínculos…</p>' :
      state && state.failed.size ? '<p class="muted">Alguns vínculos podem estar indisponíveis.</p>' : '';
    panel.innerHTML = '<div class="matos-search-detail"><button class="matos-search-back" type="button" data-search-back="1">← Resultados</button>' +
      '<span class="matos-search-kind">' + safe(label(item.kind)) + '</span><h3>' + safe(item.title) + '</h3>' +
      '<p>' + safe(item.subtitle) + '</p>' + note + '<dl>' + item.details.map(function (pair) {
        return '<div><dt>' + safe(pair[0]) + '</dt><dd>' + safe(pair[1]) + '</dd></div>';
      }).join('') + '</dl>' + (target ? '<button type="button" class="matos-search-go" data-search-go="' +
      safe(target) + '">' + (canReveal(item, target) ? 'Localizar em ' : 'Abrir ') + safe(target) + '</button>' : '') + '</div>';
    var focusTarget = panel.querySelector(focusSelector) || panel.querySelector('[data-search-back]');
    if (shouldFocus && focusTarget) focusTarget.focus({ preventScroll: !!refresh });
  }
  function canReveal(item, section) {
    return ({ imoveis: ['Cadastros'], inquilinos: ['Inquilinos'], cobrancas: ['Pagamentos', 'Relatórios'],
      contratos: ['Contratos'], manutencoes: ['Chamados'] }[item.kind] || []).includes(section) && !!item.id;
  }
  function followResult(section, item, context) {
    var content = document.getElementById('content');
    if (!content || page !== section) return;
    var observer;
    var timer;
    function stop() {
      if (observer) observer.disconnect();
      clearTimeout(timer);
      if (stopReveal === stop) stopReveal = null;
    }
    stopReveal = stop;
    function stillCurrent() {
      var who = identity();
      return !!who && who.key === context.who && page === section && content === document.getElementById('content');
    }
    function renderNotice(row) {
      if (!stillCurrent()) return;
      var note = document.createElement('div');
      note.className = 'matos-search-position';
      var message = document.createElement('span');
      message.setAttribute('role', 'status');
      message.textContent = row ? 'Registro encontrado pela busca' :
        'Este registro não aparece nesta lista. Os detalhes continuam disponíveis na busca.';
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'matos-search-return';
      back.textContent = 'Voltar aos resultados';
      back.addEventListener('click', function () {
        if (stillCurrent()) open(context.query, context.kind);
      });
      note.append(message, back);
      if (!row) {
        content.prepend(note);
        back.focus();
        return;
      }
      row.dataset.matosSearchFocused = 'true';
      row.tabIndex = -1;
      row.firstElementChild.prepend(note);
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    function match(timedOut) {
      if (!stillCurrent() || root()) return stop();
      var row = Array.prototype.find.call(content.querySelectorAll('tr[data-matos-record-id]'), function (candidate) {
        return candidate.dataset.matosRecordKind === item.kind && candidate.dataset.matosRecordId === String(item.id);
      });
      if (row || timedOut || content.querySelector(LIST_SELECTOR[section])) {
        stop();
        renderNotice(row);
      }
    }
    observer = new MutationObserver(function () { match(false); });
    observer.observe(content, { childList: true, subtree: true });
    timer = setTimeout(function () { match(true); }, 10000);
    match(false);
  }
  function navigate(section) {
    var who = identity();
    if (!who) return close();
    var item = detailItem;
    if (!item || permittedSection(item) !== section) return;
    var context = { who: who.key, query: currentQuery, kind: selectedType };
    var shouldReveal = canReveal(item, section);
    if (item.kind === 'cobrancas' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(item.period)) {
      if (section === 'Pagamentos') window._simpleMonth = item.period;
      if (section === 'Relatórios') window._simpleReportMonth = item.period;
    }
    close();
    goQuick(section);
    if (shouldReveal) followResult(section, item, context);
  }
  function executeSearch(retry) {
    var modal = root();
    if (!modal) return;
    var input = document.getElementById('matos_search_input');
    currentQuery = input ? input.value.trim().slice(0, 100) : '';
    detailItem = null;
    if (normalize(currentQuery).length < 2) {
      filtered = [];
      showHint('Digite pelo menos 2 caracteres. Pesquise por nome, endereço, contrato, mês ou valor.');
      return;
    }
    var who = identity();
    if (!who) return close();
    ensureIndex(who, retry === true);
    renderResults();
  }
  function scheduleSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(executeSearch, 180);
  }
  function open(value, kind) {
    if (!canSearch()) return;
    if (root()) {
      var existingInput = document.getElementById('matos_search_input');
      if (existingInput && typeof value === 'string') {
        existingInput.value = value;
        executeSearch();
      }
      if (existingInput) existingInput.focus();
      return;
    }
    overlay = document.createElement('div');
    overlay.id = 'matos_global_search';
    overlay.className = 'matos-search-overlay';
    overlay.innerHTML = '<div class="matos-search-dialog" role="dialog" aria-modal="true" aria-labelledby="matos_search_title">' +
      '<div class="matos-search-head"><div><h2 id="matos_search_title">Busca global</h2><p>Imóveis, inquilinos, pagamentos, contratos e chamados</p></div>' +
      '<button type="button" class="matos-search-close" data-search-close="1" aria-label="Fechar busca">×</button></div>' +
      '<div class="matos-search-input-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg>' +
      '<input id="matos_search_input" type="search" aria-label="Pesquisar registros" autocomplete="off" maxlength="100" ' +
      'placeholder="Ex.: Coronel Brandão, Maria, 11/2026, hidráulica">' +
      '<kbd>ESC</kbd></div><div id="matos_search_filters" class="matos-search-filters" aria-label="Tipos de registro"></div>' +
      '<div id="matos_search_content" class="matos-search-content" aria-live="polite"></div>' +
      '<div class="matos-search-foot"><span>Use ↑ ↓ para navegar e Enter para selecionar</span><span>Somente registros autorizados</span></div>' +
      '</div>';
    document.body.appendChild(overlay);
    document.body.classList.add('matos-search-open');
    var input = document.getElementById('matos_search_input');
    selectedType = TYPES.some(function (type) { return type.kind === kind; }) ? kind : 'todos';
    currentQuery = '';
    input.value = String(value || '').slice(0, 100);
    input.addEventListener('input', scheduleSearch);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        var first = overlay.querySelector('.matos-search-result');
        if (first) { e.preventDefault(); first.focus(); }
      }
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) return close();
      if (!e.target || typeof e.target.closest !== 'function') return;
      if (e.target.closest('[data-search-close]')) return close();
      if (e.target.closest('[data-search-retry]')) return executeSearch(true);
      var filter = e.target.closest('[data-search-type]');
      if (filter) { selectedType = filter.getAttribute('data-search-type'); return executeSearch(); }
      var result = e.target.closest('[data-search-position]');
      if (result) {
        var found = filtered[Number(result.getAttribute('data-search-position'))];
        if (found) renderDetail(found);
        return;
      }
      if (e.target.closest('[data-search-back]')) return renderResults();
      var go = e.target.closest('[data-search-go]');
      if (go) return navigate(go.getAttribute('data-search-go'));
    });
    overlay.addEventListener('keydown', function (e) {
      var buttons = Array.prototype.slice.call(overlay.querySelectorAll('.matos-search-result'));
      var index = buttons.indexOf(document.activeElement);
      if (index >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
      }
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    var filters = document.getElementById('matos_search_filters');
    filters.innerHTML = TYPES.map(function (x) {
      return '<button type="button" class="matos-search-filter' + (x.kind === selectedType ? ' active' : '') +
        '" data-search-type="' + x.kind + '" aria-pressed="' + (x.kind === selectedType) + '">' + safe(x.label) + '</button>';
    }).join('');
    input.focus();
    if (input.value.trim()) executeSearch();
    else showHint('Digite pelo menos 2 caracteres. Pesquise por nome, endereço, contrato, mês ou valor.');
  }
  function bindHeader() {
    if (!canSearch()) return;
    var bar = document.querySelector('.appbar');
    if (!bar) return;
    var desktop = bar.querySelector('.app-search input');
    if (desktop && desktop.id !== 'matos_global_header') {
      desktop.id = 'matos_global_header';
      desktop.type = 'search';
      desktop.setAttribute('aria-label', 'Abrir busca global');
      desktop.setAttribute('autocomplete', 'off');
      desktop.placeholder = 'Buscar imóvel, inquilino, pagamento, contrato ou chamado…';
      desktop.addEventListener('focus', function () { open(desktop.value); });
      desktop.addEventListener('input', function () { open(desktop.value); });
      desktop.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); open(desktop.value); }
      });
    }
    if (!document.getElementById('matos_global_mobile')) {
      var button = document.createElement('button');
      button.id = 'matos_global_mobile';
      button.className = 'matos-search-mobile';
      button.type = 'button';
      button.setAttribute('aria-label', 'Abrir busca global');
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg>';
      button.addEventListener('click', function () { open(''); });
      var tools = bar.querySelector('.appbar-tools') || bar.querySelector('.user');
      bar.insertBefore(button, tools || null);
    }
    if (!keyboardBound) {
      document.addEventListener('keydown', function (e) {
        // Synthetic events and some input methods do not supply a keyboard key.
        if (typeof e.key !== 'string' || e.isComposing) return;
        if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey && canSearch() && !document.getElementById('matos_session_warning')) {
          e.preventDefault();
          open('');
        } else if (e.key === 'Escape' && root()) {
          e.preventDefault();
          close();
        }
      });
      keyboardBound = true;
    }
  }
  var previousShell = window.shell || shell;
  shell = function () {
    if (stopReveal) stopReveal();
    close();
    var outcome = previousShell.apply(this, arguments);
    bindHeader();
    return outcome;
  };
  window.shell = shell;
  var previousSave = window.saveSession || saveSession;
  saveSession = function (nextSession) {
    var oldIdentity = identity();
    var result = previousSave.apply(this, arguments);
    var newIdentity = identity();
    if (!nextSession || !oldIdentity || !newIdentity || oldIdentity.key !== newIdentity.key) clearIndex();
    return result;
  };
  window.saveSession = saveSession;
  window.MatosGlobalSearch = {
    normalize: normalize,
    buildIndex: buildIndex,
    searchIndex: searchIndex,
    clearIndex: clearIndex,
    open: open,
    close: close,
  };
  setTimeout(bindHeader, 0);
})();