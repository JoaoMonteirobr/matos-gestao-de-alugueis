(function(){
'use strict';

// Define os menus visíveis para cada perfil de usuário.
// Administrador opera cadastros e pagamentos; proprietários consultam painel e relatórios.
// A autorização efetiva permanece no banco e nas funções protegidas.
var adminBaseMenus=['Dashboard','Cadastros','Inquilinos','Contratos','Pagamentos','IPTU','Chamados','Financeiro','Gastos','Relatórios','Alertas'];
// O proprietário consulta somente os painéis e relatórios, sem telas de cadastro.
var consultaMenus=['Dashboard','Relatórios','Alertas'];
if(typeof window!=='undefined')window.consultaMenus=consultaMenus;
var adminMain=adminBaseMenus.concat(['Acessos','Configurações']);
var ownerMain=['Dashboard','Relatórios','Alertas'];
var tenantMain=['Dashboard','Pagamentos','IPTU','Chamados','Alertas'];
adminMenus=adminMain; ownerMenus=ownerMain; tenantMenus=tenantMain;
// Liga cada tela simplificada à tabela correspondente no banco.
tables.Pagamentos='cobrancas'; tables.Chamados='manutencoes'; tables.Cadastros='imoveis';
// Funções auxiliares para competência mensal, vencimentos e contratos ativos.
function rioBrancoDate(instant){
 return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Rio_Branco',year:'numeric',month:'2-digit',day:'2-digit'}).format(instant||new Date())
}
function isoMonth(d){return (d||rioBrancoDate()).slice(0,7)}
function monthStart(k){return k+'-01'}
function monthEnd(k){var p=k.split('-');return new Date(Number(p[0]),Number(p[1]),0).toISOString().slice(0,10)}
function activeInMonth(c,k){var a=monthStart(k),b=monthEnd(k),ini=String(c.data_inicio||'').slice(0,10),fim=String(c.data_fim||'').slice(0,10),status=String(c.status||'').toLowerCase();/* As datas do contrato são a fonte principal para a competência. Um status encerrado não deve apagar meses em que o contrato esteve vigente. */if(ini&&ini>b)return false;if(fim&&fim<a)return false;if(!ini&&!fim&&status==='encerrado')return false;return true}
function dueDate(k,pay){
 return pay&&pay.status==='pago'&&pay.vencimento||k+'-05'
}
function contractForPayment(cts,im,k,tenant){
 if(!im)return null;
 return cts.find(function(c){
  return c.imovel_id===im.id&&(!tenant||c.inquilino_id===tenant)&&activeInMonth(c,k)
 })||null
}
function bindContractDay(day,status){
 if(!day)return;
 var original=day.value;
 function sync(){
  var closed=status&&status.value==='encerrado';
  day.readOnly=true;
  day.value=closed&&original?original:'5';
  day.title=closed?'Dia registrado no contrato encerrado.':'O aluguel vence todo dia 5.'
 }
 if(status)status.addEventListener('change',sync);
 sync()
}
function paymentFor(contractId,k,charges,propertyId){return (charges||[]).find(function(x){var sameMonth=String(x.competencia||x.vencimento||'').slice(0,7)===k;return sameMonth&&((contractId&&x.contrato_id===contractId)||(propertyId&&x.imovel_id===propertyId))})||null}
function expected(c,im){return Number(c&&c.aluguel_atual||im&&im.aluguel_base||0)}
// Monta o resumo mensal: contrato + imóvel + inquilino + pagamento.
function buildLedger(contracts,charges,ims,inqs,k){
 var used={};
 var rows=contracts.filter(function(c){return activeInMonth(c,k)}).map(function(c){
  var im=ims.find(function(x){return x.id===c.imovel_id}),inq=inqs.find(function(x){return x.id===c.inquilino_id}),pay=paymentFor(c.id,k,charges,c.imovel_id),prev=expected(c,im),paid=Number(pay&&pay.valor_pago||0);if(c.imovel_id)used[c.imovel_id]=true;
  return {contract:c,charge:pay,property:im,tenant:inq,expected:prev,paid:paid,pending:Math.max(0,prev-paid),status:paid>=prev&&prev>0?'pago':'pendente',due:dueDate(k,pay)}
 });
 ims.filter(function(im){return !used[im.id]&&Number(im.aluguel_base||0)>0}).forEach(function(im){var pay=paymentFor(null,k,charges,im.id),inq=inqs.find(function(x){return x.id===im.inquilino_id}),prev=Number(im.aluguel_base||0),paid=Number(pay&&pay.valor_pago||0),virtual={id:'property:'+im.id,imovel_id:im.id,inquilino_id:im.inquilino_id||null,aluguel_atual:prev,dia_vencimento:5};rows.push({contract:virtual,charge:pay,property:im,tenant:inq,expected:prev,paid:paid,pending:Math.max(0,prev-paid),status:paid>=prev&&prev>0?'pago':'pendente',due:dueDate(k,pay)})});
 // O relatório continua somando todos os pendentes. A tabela distingue os já vencidos.
 var today=rioBrancoDate();
 rows.forEach(function(r){
  if(!r.property||r.status==='pago'||r.due>=today)return;
  var im=r.property,tenant=r.tenant,ct=r.contract;
  if(r.charge){r.overdue=r.charge.status!=='pago';return}
  if(im.status!=='ocupado'||!tenant||tenant.status!=='ativo'||r.expected<=0)return;
  if(im.inquilino_id&&tenant.id!==im.inquilino_id)return;
  if(ct.data_inicio){r.overdue=ct.data_inicio<=r.due&&(!ct.data_fim||ct.data_fim>=r.due)&&ct.status!=='encerrado';return}
  var start=[im.created_at,tenant.created_at].filter(Boolean).map(function(d){return rioBrancoDate(new Date(d))}).sort().pop();
  r.overdue=(!start||start<=r.due)&&!contracts.some(function(c){
   return c.imovel_id===im.id&&c.inquilino_id===im.inquilino_id&&c.status==='futuro'&&c.data_inicio>r.due
  })
 });
 return rows
}
function monthPicker(id,k){return '<input id="'+id+'" class="inp month-input" type="month" lang="pt-BR" aria-label="Mês e ano de referência" value="'+esc(k)+'">'}
function summaryCards(rows){
 var prev=rows.reduce(function(s,r){return s+r.expected},0),paid=rows.reduce(function(s,r){return s+r.paid},0),pend=rows.reduce(function(s,r){return s+r.pending},0),ok=rows.filter(function(r){return r.status==='pago'}).length;
 return '<div class="simple-cards"><div class="simple-card"><span>Previsto</span><b>'+money(prev)+'</b><small>'+rows.length+' locações ativas</small></div><div class="simple-card positive"><span>Recebido</span><b>'+money(paid)+'</b><small>'+ok+' pagamentos informados</small></div><div class="simple-card danger"><span>Pendente</span><b>'+money(pend)+'</b><small>'+(rows.length-ok)+' aguardando pagamento</small></div><div class="simple-card"><span>Regularidade</span><b>'+(rows.length?Math.round(ok/rows.length*100):0)+'%</b><small>da competência selecionada</small></div></div>'
}
// O histórico é registrado explicitamente na base, sem criar quitações ao abrir o painel.
// Nenhuma cobrança deve ser automaticamente marcada como paga pela navegação.
async function ledgerData(k){
 await Promise.all(['contratos','cobrancas','imoveis','inquilinos'].map(dbGet));
 return buildLedger(cache.contratos||[],cache.cobrancas||[],cache.imoveis||[],cache.inquilinos||[],k)
}
function overview2026(scope){
 var {charges,contracts,ims,tenants:inqs}=scope;
 var previous=charges.filter(function(c){var month=String(c.competencia||'').slice(0,7);return month>='2026-01'&&month<='2026-10'&&c.status==='pago'});
 var received=previous.reduce(function(sum,c){return sum+Number(c.valor_pago||0)},0);
 var november=buildLedger(contracts,charges,ims,inqs,'2026-11');
 var missing=november.filter(function(r){return r.status==='pendente'}),pending=missing.reduce(function(sum,r){return sum+r.pending},0);
 return '<section class="simple-year-overview" aria-label="Histórico financeiro de 2026"><div><span>Janeiro a outubro de 2026</span><b>'+money(received)+'</b><small>'+previous.length+' aluguéis quitados</small></div><div><span>Novembro de 2026</span><b>'+money(pending)+'</b><small>'+missing.length+' aluguéis pendentes</small></div></section>'
}
function groupedPaymentRows(rows,actions){
 var colSpan=actions?7:6;
 return groupedByLocation(rows,function(r){return r.property}).map(function(group){
  var header='<tr class="payment-address-heading"><td colspan="'+colSpan+'">'+esc(group.label)+' <span>('+groupCount(group)+' unidades)</span></td></tr>';
  return header+['apartamentos','comerciais','outros'].map(function(cat){
   if(!group[cat].length)return '';
   return '<tr class="payment-category-heading"><td colspan="'+colSpan+'">'+categoryTitle(cat)+'</td></tr>'+paymentRows(group[cat],actions)
  }).join('')
 }).join('')
}
function paymentRows(rows,actions){
 return rows.map(function(r){
  var charge=r.charge||{},hasProof=Boolean(charge.comprovante_path);
  var canReverse=actions&&charge.id&&(Number(charge.valor_pago||0)>0||charge.data_pagamento);
  var extras=Number(charge.outros_encargos||0);
  var amount=money(r.paid);
  if(r.paid>0)amount+='<div class="muted payment-date-note">Data do pagamento: '+(charge.data_pagamento?dateBR(charge.data_pagamento):'não informada')+'</div>';
  if(hasProof)amount+=' <button type="button" class="pay-clip" data-proof-id="'+esc(charge.id)+'" title="Visualizar comprovante" aria-label="Visualizar comprovante de '+esc(r.tenant&&r.tenant.nome||'pagamento')+'">Ver comprovante</button>';
  else if(r.status==='pago')amount+='<div class="muted payment-proof-note">Sem comprovante anexado</div>';
  return '<tr'+searchRow('cobrancas',charge.id)+'><td><b>'+esc(r.tenant&&r.tenant.nome||'—')+'</b></td><td>'+esc(r.property&&r.property.nome||'—')+'</td><td>'+dateBR(r.due)+'</td><td>'+money(r.expected)+(extras?'<div class="muted payment-extra-note">Outros encargos registrados: '+money(extras)+'</div>':'')+'</td><td>'+amount+'</td><td>'+st(r.overdue?'atrasado':r.status)+'</td>'+(actions?'<td><div class="payment-row-actions"><button type="button" class="row-primary" data-pay="'+esc(r.contract.id)+'">'+(r.status==='pago'?'Editar':'Informar pagamento')+'</button>'+(canReverse?'<button type="button" class="payment-reverse-btn" data-reverse-id="'+esc(charge.id)+'" aria-label="Excluir pagamento de '+esc(r.tenant&&r.tenant.nome||'inquilino')+'">Excluir pagamento</button>':'')+'</div></td>':'')+'</tr>'
 }).join('')
}
// Identifica apenas linhas que já foram carregadas pela tela e autorizadas pelo servidor.
function searchRow(kind,id){return id?' data-matos-record-kind="'+esc(kind)+'" data-matos-record-id="'+esc(id)+'"':''}
// Exibe os aluguéis previstos, pagos e pendentes do mês selecionado.
async function paymentsPage(){
 var k=window._simpleMonth||isoMonth(),rows=await ledgerData(k);window._simpleMonth=k;
 var manual=currentRole==='admin'?'<button id="quickPayment" class="btn primary">⚡ Pagamento rápido</button><button id="manualPayment" class="btn secondary">+ Adicionar pagamento</button>':'';
 E('content').innerHTML='<div class="simple-toolbar"><div><h2>Pagamentos</h2><p>Selecione o mês de referência do aluguel. A data do pagamento aparece separadamente no recebimento.</p></div><div style="display:flex;gap:8px;flex-wrap:wrap">'+monthPicker('paymentMonth',k)+manual+'</div></div>'+summaryCards(rows)+'<div class="panel simple-panel"><div class="panel-title"><h3>Aluguéis da competência</h3><span class="muted">'+rows.length+' imóveis</span></div><div class="tablewrap"><table class="table"><thead><tr><th>Inquilino</th><th>Imóvel</th><th>Vencimento</th><th>Aluguel previsto</th><th>Recebido</th><th>Situação</th>'+(currentRole==='admin'?'<th>Ação</th>':'')+'</tr></thead><tbody>'+(groupedPaymentRows(rows,currentRole==='admin')||'<tr><td colspan="7" class="empty">Nenhum contrato vinculado a esta competência. Use <b>Adicionar pagamento</b> para registrar manualmente.</td></tr>')+'</tbody></table></div></div>';
 E('paymentMonth').onchange=function(){window._simpleMonth=this.value;paymentsPage()};
 if(E('quickPayment'))E('quickPayment').onclick=function(){openQuickPayment(k)};
 if(E('manualPayment'))E('manualPayment').onclick=function(){openManualPayment(k)};
 Array.prototype.forEach.call(document.querySelectorAll('[data-pay]'),function(b){b.onclick=function(){var r=rows.find(function(x){return x.contract.id===b.dataset.pay});openPayment(r,k)}})
 Array.prototype.forEach.call(document.querySelectorAll('[data-proof-id]'),function(b){b.onclick=function(){var r=rows.find(function(x){return x.charge&&x.charge.id===b.dataset.proofId});if(r)openProof(r)}})
 Array.prototype.forEach.call(document.querySelectorAll('[data-reverse-id]'),function(b){b.onclick=function(){if(currentRole!=='admin')return;var r=rows.find(function(x){return x.charge&&x.charge.id===b.dataset.reverseId});if(r)openReversePayment(r,k)}})
}
// Reverte SOMENTE o recebimento: mantém a cobrança e registra o motivo na auditoria.
// O servidor exige perfil administrador e processa tudo em uma transação.
function openReversePayment(row,k){
 if(currentRole!=='admin'||!row||!row.charge||!row.charge.id)return;
 var charge=row.charge;
 if(!(Number(charge.valor_pago||0)>0||charge.data_pagamento))return;
 if(E('reversePaymentModal'))E('reversePaymentModal').remove();
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg payment-reverse-overlay" id="reversePaymentModal"><section class="modal simple-modal payment-reverse-modal" role="dialog" aria-modal="true" aria-labelledby="reverseTitle">'
  +'<div class="modalhead"><div><h2 id="reverseTitle">Excluir pagamento informado</h2><small>Confirme a correção deste lançamento</small></div><button type="button" id="reverseClose" class="close" aria-label="Fechar">×</button></div>'
  +'<div class="modalbody"><div id="reverseMsg" role="status" aria-live="polite"></div>'
  +'<div class="reverse-payment-details"><div><span>Inquilino</span><strong>'+esc(row.tenant&&row.tenant.nome||'Não informado')+'</strong></div>'
  +'<div><span>Imóvel</span><strong>'+esc(row.property&&row.property.nome||'Não informado')+'</strong></div>'
  +'<div><span>Competência</span><strong>'+esc(k)+'</strong></div>'
  +'<div><span>Valor a retirar dos recebimentos</span><strong>'+money(Number(charge.valor_pago||0))+'</strong></div></div>'
  +'<div class="notice reverse-payment-warning"><b>Esta ação desfaz o lançamento no sistema.</b> A cobrança voltará a ficar pendente, os totais serão atualizados e o comprovante deixará de aparecer como quitação. O arquivo original e o registro da alteração serão preservados para auditoria. Não se trata de devolução bancária.</div>'
  +'<div class="field full"><span class="lbl">Motivo da exclusão *</span><textarea id="reverseReason" class="inp" rows="3" maxlength="240" placeholder="Ex.: pagamento lançado no imóvel errado"></textarea><small>Informe de 8 a 240 caracteres. O motivo ficará registrado na cobrança.</small></div>'
  +'<label class="reverse-payment-checkbox"><input type="checkbox" id="reverseConfirm"> Confirmo que este lançamento foi informado incorretamente e deve ser retirado.</label>'
  +'</div><div class="modalfoot"><button id="reverseCancel" type="button" class="btn secondary">Cancelar</button><button id="reverseSave" type="button" class="btn payment-reverse-confirm">Confirmar exclusão</button></div></section></div>');
 var modal=E('reversePaymentModal'),btn=E('reverseSave'),reason=E('reverseReason');
 function close(){if(modal&&modal.isConnected)modal.remove()}
 E('reverseClose').onclick=E('reverseCancel').onclick=close;
 modal.addEventListener('click',function(e){if(e.target===modal)close()});
 btn.onclick=async function(){
  var msg=E('reverseMsg'),why=reason.value.trim();
  if(why.length<8||why.length>240){msg.innerHTML='<div class="notice err">Informe um motivo de 8 a 240 caracteres.</div>';return}
  if(!E('reverseConfirm').checked){msg.innerHTML='<div class="notice err">Marque a confirmação para prosseguir.</div>';return}
  if(currentRole!=='admin'){msg.innerHTML='<div class="notice err">Somente o administrador pode excluir pagamentos.</div>';return}
  btn.disabled=true;E('reverseCancel').disabled=true;E('reverseClose').disabled=true;
  msg.innerHTML='<div class="notice">Excluindo o lançamento e atualizando o financeiro...</div>';
  try{
   var result=await request('/rest/v1/rpc/estornar_pagamento',{
    method:'POST',headers:authHeaders(session.access_token),
    body:JSON.stringify({p_cobranca_id:charge.id,p_motivo:why})
   });
   if(!result||result.ok!==true||result.cobranca_id!==charge.id)throw new Error('O servidor não confirmou a exclusão. Atualize a página antes de tentar novamente.');
   cache.cobrancas=null;cache.financeiro=null;
   close();
   await paymentsPage();
  }catch(err){
   if(modal.isConnected)msg.innerHTML='<div class="notice err">'+esc(err.message||'Não foi possível excluir o pagamento.')+'</div>';
  }finally{
   if(modal.isConnected){btn.disabled=false;E('reverseCancel').disabled=false;E('reverseClose').disabled=false}
  }
 };
 reason.focus();
}
async function openQuickPayment(k){
 if(currentRole!=='admin')return;
 await Promise.all([dbGet('inquilinos'),dbGet('imoveis'),dbGet('contratos'),dbGet('cobrancas')]);
 var inqs=cache.inquilinos||[],ims=cache.imoveis||[],cts=cache.contratos||[],charges=cache.cobrancas||[],today=rioBrancoDate();
 var options=ims.map(function(im){var ct=contractForPayment(cts,im,k),tid=ct&&ct.inquilino_id||im.inquilino_id,t=inqs.find(function(x){return x.id===tid}),rent=Number(ct&&ct.aluguel_atual||im.aluguel_base||0);return '<option value="'+im.id+'" data-tenant="'+esc(tid||'')+'" data-rent="'+rent+'">'+esc(im.nome||im.endereco||'Imóvel')+(t?' — '+esc(t.nome):'')+'</option>'}).join('');
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg" id="modal"><div class="modal simple-modal"><div class="modalhead"><div><h2>Pagamento rápido</h2><small>Escolha o imóvel/inquilino, informe data e valor. O restante é automático.</small></div><button id="closemodal" class="close">×</button></div><div class="modalbody"><div id="formmsg"></div><div class="formgrid"><div class="field full"><span class="lbl">Imóvel / inquilino *</span><select id="qp_property" class="inp"><option value="">Selecione</option>'+options+'</select></div><div class="field"><span class="lbl">Data do pagamento *</span><input id="qp_date" class="inp" type="date" value="'+today+'"></div><div class="field"><span class="lbl">Valor pago *</span><input id="qp_value" class="inp" type="number" min="0.01" step="0.01"></div><div class="field full"><span class="lbl">Comprovante (opcional)</span><input id="qp_proof" class="inp pay-proof-select" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"><small>Foto ou PDF, até 10 MB. Caso não tenha comprovante, deixe vazio.</small></div></div><div class="notice" style="margin-top:12px">Competência: <b>'+esc(k)+'</b>. O valor do aluguel será preenchido automaticamente.</div></div><div class="modalfoot"><button id="cancelmodal" class="btn secondary">Cancelar</button><button id="saveQuickPayment" class="btn primary">Registrar pagamento</button></div></div></div>');
 showPaymentPeriod('qp_date',k,()=>E('qp_property').selectedOptions[0]?.dataset.tenant);
 E('modal').classList.add('matos-portfolio-dialog');
 function close(){E('modal').remove()}E('closemodal').onclick=E('cancelmodal').onclick=close;
 E('qp_property').onchange=function(){var o=this.options[this.selectedIndex];E('qp_value').value=o&&o.dataset.rent||''};
 E('saveQuickPayment').onclick=async function(){var msg=E('formmsg'),property=E('qp_property').value,date=E('qp_date').value,value=Number(E('qp_value').value||0);if(!property||!date||value<=0){msg.innerHTML='<div class="notice err">Selecione o imóvel/inquilino e informe data e valor.</div>';return}var im=ims.find(function(x){return x.id===property}),ct=contractForPayment(cts,im,k),tenant=ct&&ct.inquilino_id||im&&im.inquilino_id||null,rent=Number(ct&&ct.aluguel_atual||im&&im.aluguel_base||value),old=paymentFor(ct&&ct.id,k,charges,property);if(old&&!confirm('Já existe um pagamento lançado para este imóvel nesta competência. Deseja atualizar o lançamento existente?'))return;var obj={inquilino_id:tenant,imovel_id:property,contrato_id:ct?ct.id:null,competencia:k+'-01',vencimento:dueDate(k,old),aluguel:rent,outros_encargos:Number(old&&old.outros_encargos||0),valor_pago:value,data_pagamento:date,forma_pagamento:'pix',status:value>=rent?'pago':'pendente',observacoes:old&&old.observacoes||'Pagamento registrado pelo lançamento rápido.'};try{msg.innerHTML='<div class="notice">Registrando...</div>';await savePaymentWithProof(obj,old,E('qp_proof').files&&E('qp_proof').files[0]);cache.cobrancas=null;close();paymentsPage()}catch(e){msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'}}
}
async function openManualPayment(k){
 if(currentRole!=='admin')return;
 await Promise.all([dbGet('inquilinos'),dbGet('imoveis'),dbGet('contratos'),dbGet('cobrancas')]);
 var inqs=cache.inquilinos||[],ims=cache.imoveis||[],cts=cache.contratos||[],charges=cache.cobrancas||[],today=rioBrancoDate();
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg" id="modal"><div class="modal simple-modal"><div class="modalhead"><div><h2>Adicionar pagamento</h2><small>Registre o recebimento mesmo sem contrato listado na competência</small></div><button id="closemodal" class="close">×</button></div><div class="modalbody"><div id="formmsg"></div><div class="formgrid"><div class="field full"><span class="lbl">Inquilino *</span><select id="mp_tenant" class="inp"><option value="">Selecione</option>'+inqs.map(function(x){return '<option value="'+x.id+'">'+esc(x.nome)+'</option>'}).join('')+'</select></div><div class="field full"><span class="lbl">Imóvel *</span><select id="mp_property" class="inp"><option value="">Selecione</option>'+ims.map(function(x){return '<option value="'+x.id+'">'+esc(x.nome||x.endereco||'Imóvel')+'</option>'}).join('')+'</select></div><div class="field"><span class="lbl">Valor recebido *</span><input id="mp_value" class="inp" type="number" min="0.01" step="0.01"></div><div class="field"><span class="lbl">Data do pagamento *</span><input id="mp_date" class="inp" type="date" value="'+today+'"></div><div class="field"><span class="lbl">Vencimento</span><input id="mp_due" class="inp" type="date" readonly value="'+dueDate(k)+'" title="O aluguel vence todo dia 5."></div><div class="field"><span class="lbl">Forma de pagamento</span><select id="mp_method" class="inp"><option value="pix">PIX</option><option value="transferencia">Transferência</option><option value="dinheiro">Dinheiro</option><option value="boleto">Boleto</option><option value="outro">Outro</option></select></div><div class="field full"><span class="lbl">Comprovante (opcional)</span><input id="mp_proof" class="inp pay-proof-select" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"><small>Foto ou PDF, até 10 MB. Caso não tenha comprovante, deixe vazio.</small></div><div class="field full"><span class="lbl">Observação</span><textarea id="mp_note" class="inp"></textarea></div></div></div><div class="modalfoot"><button id="cancelmodal" class="btn secondary">Cancelar</button><button id="saveManualPayment" class="btn primary">Salvar pagamento</button></div></div></div>');
 showPaymentPeriod('mp_date',k,()=>E('mp_tenant').value);
 function close(){E('modal').remove()}E('closemodal').onclick=E('cancelmodal').onclick=close;
 function syncManualPayment(im,ct){
  var existing=im&&paymentFor(ct&&ct.id,k,charges,im.id);
  E('mp_due').value=dueDate(k,existing);
  E('mp_value').value=ct&&ct.aluguel_atual||im&&im.aluguel_base||''
 }
 E('mp_tenant').onchange=function(){
  var id=this.value,ct=cts.find(function(c){return c.inquilino_id===id&&activeInMonth(c,k)});
  var linked=ims.filter(function(x){return id&&x.inquilino_id===id});
  var selected=ims.find(function(x){return x.id===E('mp_property').value});
  var im=ct?ims.find(function(x){return x.id===ct.imovel_id}):linked.length===1?linked[0]:null;
  if(!im&&selected&&selected.inquilino_id===id)return;
  E('mp_property').value=im&&im.id||'';
  syncManualPayment(im,ct)
 };
 E('mp_property').onchange=function(){
  var id=this.value,im=ims.find(function(x){return x.id===id});
  var ct=contractForPayment(cts,im,k);
  E('mp_tenant').value=ct&&ct.inquilino_id||im&&im.inquilino_id||'';
  syncManualPayment(im,ct)
 };
 E('saveManualPayment').onclick=async function(){var msg=E('formmsg'),tenant=E('mp_tenant').value,property=E('mp_property').value,value=Number(E('mp_value').value||0),date=E('mp_date').value;if(!tenant||!property||value<=0||!date){msg.innerHTML='<div class="notice err">Selecione inquilino e imóvel e informe valor e data do pagamento.</div>';return}var im=ims.find(function(x){return x.id===property});
 var ct=contractForPayment(cts,im,k,tenant);
 var expectedValue=Number(ct&&ct.aluguel_atual||im&&im.aluguel_base||value),obj={inquilino_id:tenant,imovel_id:property,contrato_id:ct?ct.id:null,competencia:k+'-01',vencimento:dueDate(k),aluguel:expectedValue,outros_encargos:0,valor_pago:value,data_pagamento:date,forma_pagamento:E('mp_method').value,status:value>=expectedValue?'pago':'pendente',observacoes:E('mp_note').value||null};var old=paymentFor(ct&&ct.id,k,charges,property);if(old&&!confirm('Já existe um pagamento para este imóvel nesta competência. Deseja atualizar o existente?'))return;var btn=this;btn.disabled=true;try{msg.innerHTML='<div class="notice">Salvando pagamento e comprovante...</div>';await savePaymentWithProof(obj,old,E('mp_proof').files&&E('mp_proof').files[0]);cache.cobrancas=null;close();paymentsPage()}catch(e){btn.disabled=false;msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'}}
}
// Abre o formulário usado pelo administrador para registrar um pagamento.
function openPayment(r,k){
 if(currentRole!=='admin')return;
 var old=r.charge||{},today=rioBrancoDate(),virtual=String(r.contract.id||'').indexOf('property:')===0,method=old.forma_pagamento||'pix';
 var methods=PAY_METHODS.map(function(m){return '<option value="'+m[0]+'"'+(m[0]===method?' selected':'')+'>'+m[1]+'</option>'}).join('');
 var current=old.comprovante_path?'<div class="pay-proof-current"><button type="button" id="pay_proof_open" class="btn secondary">📎 Ver comprovante atual</button><small>'+esc(old.comprovante_nome||'')+'</small></div>':'';
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg" id="modal"><div class="modal simple-modal"><div class="modalhead"><div><h2>Informar pagamento</h2><small>'+esc(r.tenant&&r.tenant.nome||'')+' · '+esc(r.property&&r.property.nome||'')+'</small></div><button id="closemodal" class="close">×</button></div><div class="modalbody"><div id="formmsg"></div><div class="payment-highlight"><span>Valor previsto</span><b>'+money(r.expected)+'</b></div><div class="formgrid"><div class="field"><span class="lbl">Valor recebido *</span><input id="pay_value" class="inp" type="number" step="0.01" value="'+esc(old.valor_pago!=null?old.valor_pago:r.expected)+'"></div><div class="field"><span class="lbl">Data do pagamento *</span><input id="pay_date" class="inp" type="date" value="'+esc(old.data_pagamento||today)+'"></div><div class="field"><span class="lbl">Forma de pagamento</span><select id="pay_method" class="inp">'+methods+'</select></div><div class="field full"><span class="lbl">Comprovante (opcional)</span>'+current+'<div class="pay-proof-btns"><label class="btn secondary">📷 Tirar foto<input id="pay_cam" type="file" accept="image/*" capture="environment" hidden></label><label class="btn secondary">📄 Escolher arquivo<input id="pay_file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden></label></div><small id="pay_proof_name" class="pay-proof-name">'+(old.comprovante_path?'Envie outro arquivo só se quiser trocar o atual.':'PDF ou foto, até 10 MB.')+'</small></div><div class="field full"><span class="lbl">Observação</span><textarea id="pay_note" class="inp">'+esc(old.observacoes||'')+'</textarea></div></div></div><div class="modalfoot"><button id="cancelmodal" class="btn secondary">Cancelar</button><button id="savepay" class="btn primary">Confirmar pagamento</button></div></div></div>');
 showPaymentPeriod('pay_date',k,()=>r.contract.inquilino_id);
 var proof=null,proofInvalid=false;
 E('closemodal').onclick=E('cancelmodal').onclick=function(){E('modal').remove()};
 if(E('pay_proof_open'))E('pay_proof_open').onclick=function(){openProof(old.comprovante_path)};
 ['pay_cam','pay_file'].forEach(function(id){E(id).onchange=function(){var f=this.files&&this.files[0];if(!f)return;var bad=proofProblem(f);if(bad){proof=null;proofInvalid=true;E('pay_proof_name').innerHTML='<span class="pay-proof-err">'+esc(bad)+'</span>';return}proof=f;proofInvalid=false;E('pay_proof_name').textContent='Selecionado: '+f.name}});
 E('savepay').onclick=async function(){var v=Number(E('pay_value').value||0),msg=E('formmsg'),btn=this;if(v<=0){msg.innerHTML='<div class="notice err">Informe um valor recebido válido.</div>';return}if(proofInvalid){msg.innerHTML='<div class="notice err">Selecione um comprovante válido ou limpe a seleção.</div>';return}var obj={inquilino_id:r.contract.inquilino_id||null,imovel_id:r.contract.imovel_id||null,contrato_id:virtual?null:r.contract.id,competencia:k+'-01',vencimento:r.due,aluguel:r.expected,outros_encargos:Number(old.outros_encargos||0),valor_pago:v,data_pagamento:E('pay_date').value,forma_pagamento:E('pay_method').value,status:v>=r.expected?'pago':'pendente',observacoes:E('pay_note').value||null};btn.disabled=true;try{msg.innerHTML='<div class="notice">Salvando pagamento e comprovante...</div>';await savePaymentWithProof(obj,old,proof);cache.cobrancas=null;E('modal').remove();paymentsPage()}catch(e){btn.disabled=false;msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'}}
}
// Comprovante de pagamento: um arquivo por cobrança, no bucket privado "comprovantes".
var PAY_METHODS=[['pix','PIX'],['transferencia','Transferência'],['dinheiro','Dinheiro'],['boleto','Boleto'],['cartao_debito','Cartão de débito'],['cartao_credito','Cartão de crédito'],['outro','Outro']];
var PROOF_TYPES=['image/jpeg','image/png','image/webp','application/pdf'];
function proofProblem(f){if(PROOF_TYPES.indexOf(f.type)<0)return 'Use um PDF ou uma foto (JPG, PNG ou WEBP).';if(f.size>10*1024*1024)return 'O arquivo passa de 10 MB.';return ''}
function proofPath(name,now,rand){var ext=String(name||'').split('.').pop().toLowerCase();if(['jpg','jpeg','png','webp','pdf'].indexOf(ext)<0)ext='pdf';return 'pagamentos/'+now+'-'+String(rand||'arquivo').replace(/[^a-zA-Z0-9-]/g,'')+'.'+ext}
function proofUrl(path){return SUPA_URL+'/storage/v1/object/comprovantes/'+path.split('/').map(encodeURIComponent).join('/')}
async function uploadProof(path,file){var res=await fetch(proofUrl(path),{method:'POST',headers:{apikey:KEY,Authorization:'Bearer '+session.access_token,'Content-Type':file.type,'x-upsert':'false'},body:file});if(!res.ok)throw new Error('Não foi possível enviar o comprovante. Tente de novo.')}
async function deleteUploadedProof(path){
 if(!path)return;
 var res=await fetch(proofUrl(path),{method:'DELETE',headers:{apikey:KEY,Authorization:'Bearer '+session.access_token}});
 if(!res.ok)throw new Error('Não foi possível descartar o arquivo não vinculado.');
}
// Armazena o comprovante em bucket privado e só confirma o recebimento após gravação no banco.
async function savePaymentWithProof(obj,old,file){
 if(!obj.data_pagamento)throw new Error('Informe a data do pagamento.');
 var path=null,previous=old&&old.id?old:null;
 if(previous&&previous.status==='pago'&&obj.status==='pago'&&previous.vencimento&&
    previous.imovel_id===obj.imovel_id&&previous.competencia===obj.competencia)obj.vencimento=previous.vencimento;
 if(file){var invalid=proofProblem(file);if(invalid)throw new Error(invalid)}
 try{
  if(file){
   var seed=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2);
   path=proofPath(file.name,Date.now(),seed);
   await uploadProof(path,file);
   obj.comprovante_path=path;
   obj.comprovante_nome=file.name.slice(0,180);
   obj.comprovante_tipo=file.type;
  }
  var stored=previous?await dbUpdate('cobrancas',previous.id,obj):await dbInsert('cobrancas',obj);
  if(!stored||!stored.length)throw new Error('O banco não confirmou o lançamento. Verifique antes de tentar novamente.');
  if(typeof window.refreshMatosBell==='function')void Promise.resolve().then(window.refreshMatosBell).catch(function(){});
  return stored[0];
 }catch(error){
  if(path){try{await deleteUploadedProof(path)}catch(_){}}
  throw error
 }
}
// Comprovantes privados: pré-visualização no próprio Matos, aberta pelo lançamento
// selecionado. O arquivo jamais é transformado em URL pública permanente.
async function openProof(row){
 var charge=row&&row.charge, path=charge&&charge.comprovante_path;
 if(!path)return;
 var old=E('matosProofModal');if(old)old.remove();
 var overlay=document.createElement('div');
 overlay.className='modalbg proof-overlay';overlay.id='matosProofModal';
 overlay.innerHTML='<section class="proof-dialog" role="dialog" aria-modal="true" aria-labelledby="proofTitle">'
  +'<div class="proof-dialog-head"><div><span class="proof-eyebrow">Matos · Gestão de Aluguéis</span><h2 id="proofTitle">Comprovante de pagamento</h2></div><button type="button" id="proofClose" class="proof-close" aria-label="Fechar visualização">×</button></div>'
  +'<div class="proof-info"><div><small>INQUILINO</small><strong id="proofTenant"></strong></div><div><small>IMÓVEL</small><strong id="proofProperty"></strong></div><div><small>VALOR RECEBIDO</small><strong id="proofAmount"></strong></div><div><small>DATA DO PAGAMENTO</small><strong id="proofDate"></strong></div></div>'
  +'<div class="proof-file-info"><span class="proof-file-badge" id="proofType">ARQUIVO</span><span id="proofFileName"></span></div>'
  +'<div id="proofViewer" class="proof-viewer"><div class="proof-loading">Carregando comprovante privado...</div></div>'
  +'<div id="proofMessage" class="proof-message" role="status" aria-live="polite"></div>'
  +'<footer class="proof-dialog-actions"><a id="proofOpenTab" class="btn secondary" target="_blank" rel="noopener noreferrer" hidden>Abrir em nova aba</a><button type="button" id="proofDownload" class="btn primary" disabled>Baixar comprovante</button><button type="button" id="proofDone" class="btn secondary">Fechar</button></footer></section>';
 document.body.appendChild(overlay);
 function inside(id){return overlay.querySelector('#'+id)}
 function close(){document.removeEventListener('keydown',handleKey);overlay.remove()}
 function handleKey(e){if(e.key==='Escape')close()}
 document.addEventListener('keydown',handleKey);
 overlay.addEventListener('click',function(e){if(e.target===overlay)close()});
 inside('proofClose').onclick=close;inside('proofDone').onclick=close;
 inside('proofTenant').textContent=row.tenant&&row.tenant.nome||'Não informado';
 inside('proofProperty').textContent=row.property&&row.property.nome||'Não informado';
 inside('proofAmount').textContent=money(row.paid);
 inside('proofDate').textContent=charge.data_pagamento?dateBR(charge.data_pagamento):'Não informada no cadastro';
 var ext=String(charge.comprovante_nome||path).split('.').pop().toLowerCase();
 var mime=String(charge.comprovante_tipo||'').toLowerCase(),isPdf=mime==='application/pdf'||(mime.indexOf('image/')!==0&&ext==='pdf');
 inside('proofType').textContent=isPdf?'PDF':'IMAGEM';
 inside('proofFileName').textContent=charge.comprovante_nome||'Arquivo anexado ao pagamento';
 try{
  var res=await request('/storage/v1/object/sign/comprovantes/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:authHeaders(session.access_token),body:JSON.stringify({expiresIn:300})});
  var raw=res&&(res.signedURL||res.signedUrl);if(!raw)throw new Error('Não foi possível autorizar a visualização do arquivo.');
  var signed=raw.indexOf('http')===0?raw:SUPA_URL+'/storage/v1'+(raw.charAt(0)==='/'?raw:'/'+raw);var address=new URL(signed);if(address.origin!==new URL(SUPA_URL).origin)throw new Error('Endereço de comprovante inválido.');
  if(!overlay.isConnected)return;
  var viewer=inside('proofViewer');viewer.replaceChildren();
  var node=document.createElement(isPdf?'iframe':'img');
  node.src=address.href;
  if(isPdf){node.title='Pré-visualização do comprovante em PDF';node.setAttribute('referrerpolicy','no-referrer')}
  else{node.alt='Comprovante de '+(row.tenant&&row.tenant.nome||'pagamento');node.referrerPolicy='no-referrer'}
  viewer.appendChild(node);
  var link=inside('proofOpenTab');link.href=address.href;link.hidden=false;
  inside('proofMessage').textContent='Arquivo privado vinculado a este pagamento. O link de visualização expira em 5 minutos.';
  var down=inside('proofDownload');down.disabled=false;
  down.onclick=async function(){
   down.disabled=true;inside('proofMessage').textContent='Preparando arquivo para download...';
   try{
    var downloadUrl=SUPA_URL+'/storage/v1/object/authenticated/comprovantes/'+path.split('/').map(encodeURIComponent).join('/');
    var response=await fetch(downloadUrl,{headers:{apikey:KEY,Authorization:'Bearer '+session.access_token}});
    if(!response.ok)throw new Error('Não foi possível acessar o arquivo (HTTP '+response.status+').');
    var blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');
    var safeName=String(charge.comprovante_nome||('comprovante.'+(isPdf?'pdf':'jpg'))).replace(/[\\/\x00-\x1f]/g,'_').slice(0,160);
    a.href=url;a.download=safeName||'comprovante.pdf';a.hidden=true;document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(url)},60000);
    inside('proofMessage').textContent='Arquivo enviado para download.';
   }catch(err){inside('proofMessage').textContent='Falha no download: '+err.message}
   finally{if(overlay.isConnected)down.disabled=false}
  }
 }catch(err){if(overlay.isConnected){inside('proofViewer').innerHTML='<div class="proof-loading">Não foi possível exibir este comprovante.</div>';inside('proofMessage').textContent=err.message}}
}
window.MatosPayment={methods:PAY_METHODS,proofProblem:proofProblem,proofPath:proofPath};
// Calcula quantos dias faltam até uma data, usado nos avisos de contrato.
function daysUntil(v){if(!v)return 99999;var t=new Date(String(v).slice(0,10)+'T12:00:00'),n=new Date();n.setHours(12,0,0,0);return Math.ceil((t-n)/86400000)}
// =====================================================
// CADASTRO DE IMÓVEIS E INQUILINOS
// =====================================================
// Lista imóveis e mostra o inquilino vinculado quando o imóvel está ocupado.
// Agrupa unidades sem alterar IDs, contratos ou vínculos financeiros.
function unitCategory(im){
 var tipo=String(im&&im.tipo||'').toLowerCase();
 if(tipo.indexOf('apart')!==-1)return 'apartamentos';
 if(/loja|galp|comercial/.test(tipo))return 'comerciais';
 return 'outros'
}
function locationKey(im){
 var street=String(im&&im.endereco||'Endereço não informado').trim().toLowerCase();
 street=street.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/^(rua|r\.|avenida|av\.)\s+/,'').replace(/\s+/g,' ');
 return street+'|'+String(im&&im.numero||'').trim().toLowerCase()
}
function locationLabel(im){
 var street=String(im&&im.endereco||'Endereço não informado').trim();
 if(/^major salinas$/i.test(street))street='Rua Major Salinas';
 return street+(im&&im.numero?', '+im.numero:'')
}
function groupedByLocation(items,getImovel){
 var groups=[],byKey={};
 (items||[]).forEach(function(item){
  var im=getImovel(item)||{},key=locationKey(im),g=byKey[key];
  if(!g){g={key:key,label:locationLabel(im),apartamentos:[],comerciais:[],outros:[]};byKey[key]=g;groups.push(g)}
  g[unitCategory(im)].push(item)
 });
 groups.sort(function(a,b){return a.label.localeCompare(b.label,'pt-BR',{numeric:true})});
 groups.forEach(function(g){
  ['apartamentos','comerciais','outros'].forEach(function(cat){
   g[cat].sort(function(a,b){var x=getImovel(a)||{},y=getImovel(b)||{};return String(x.complemento||x.nome||'').localeCompare(String(y.complemento||y.nome||''),'pt-BR',{numeric:true})})
  })
 });
 return groups
}
function groupCount(group){return group.apartamentos.length+group.comerciais.length+group.outros.length}
function categoryTitle(cat){return {apartamentos:'Apartamentos',comerciais:'Comerciais',outros:'Outros imóveis'}[cat]}
async function cadastrosPage(){
 var content=E('content'),admin=currentRole==='admin';
 var ui=window.MatosPortfolioUI;
 var enhancements=ui&&typeof ui.loadEnhancements==='function'?ui.loadEnhancements():Promise.resolve(null);
 var data=await Promise.all([dbGet('imoveis'),dbGet('inquilinos'),admin?dbGet('proprietarios').catch(function(){return null}):Promise.resolve([])]);
 if(!content||E('content')!==content||page!=='Cadastros'||!session)return;
 var ims=data[0]||[],inqs=data[1]||[],owners=data[2],groups=groupedByLocation(ims,function(im){return im});
 var summaryItems=[
  {label:'Imóveis cadastrados',value:ims.length},
  {label:'Ocupados',value:ims.filter(function(x){return x.status==='ocupado'}).length},
  {label:'Disponíveis',value:ims.filter(function(x){return x.status==='vago'||x.status==='desocupado'}).length},
  {label:'Endereços',value:groups.length}
 ];
 var summary=ui?ui.statsHTML(summaryItems,'Resumo de imóveis'):'';
 var filter=ui?ui.filterHTML('portfolio_properties_filter',admin?'Filtrar por imóvel, endereço, inquilino ou proprietário':'Filtrar por imóvel, endereço ou inquilino','imóveis'):'';
 var panels=groups.map(function(group){
  var sections=['apartamentos','comerciais','outros'].map(function(cat){
   var items=group[cat];if(!items.length)return '';
   var rows=items.map(function(im){
    var t=inqs.find(function(x){return x.id===im.inquilino_id});
    var owner=(owners||[]).find(function(x){return x.id===im.proprietario_id});
    var ownerInfo=admin?'<div class="property-owner-label">Proprietário: '+esc(owners===null?'Consulta indisponível':owner?owner.nome:im.proprietario_id?'Vínculo não localizado':'Sem proprietário vinculado')+'</div>':'';
    var actions=admin?'<td class="property-edit-cell"><div class="rowactions"><button type="button" data-property-edit="'+esc(im.id)+'" aria-label="Editar imóvel '+esc(im.nome||'')+'">Editar</button></div></td>':'';
    return '<tr'+searchRow('imoveis',im.id)+'><td><b>'+esc(im.nome||im.complemento||'Imóvel')+'</b>'+(im.complemento?'<div class="muted">'+esc(im.complemento)+'</div>':'')+ownerInfo+'</td><td>'+money(im.aluguel_base)+'</td><td>'+st(im.status==='vago'?'desocupado':im.status)+'</td><td>'+esc(t&&t.nome||'—')+'</td>'+actions+'</tr>'
   }).join('');
   return '<div class="property-subgroup"><h4>'+categoryTitle(cat)+' <span class="muted">('+items.length+')</span></h4><div class="tablewrap"><table class="table portfolio-table"><thead><tr><th>Unidade / imóvel</th><th>Aluguel</th><th>Situação</th><th>Inquilino</th>'+(admin?'<th class="property-edit-cell">Ações</th>':'')+'</tr></thead><tbody>'+rows+'</tbody></table></div></div>'
  }).join('');
  return '<section class="panel simple-panel property-address-group"><div class="panel-title"><h3>'+esc(group.label)+'</h3><span class="muted">'+groupCount(group)+' unidades</span></div>'+sections+'</section>'
 }).join('');
 E('content').innerHTML='<div class="matos-portfolio matos-portfolio-properties"><div class="simple-toolbar"><div><span class="portfolio-eyebrow">Gestão da carteira</span><h2>Cadastros</h2><p>Imóveis agrupados por endereço, apartamentos e unidades comerciais.</p></div>'+(currentRole==='admin'?'<button id="newProperty" class="btn primary">+ Cadastrar imóvel</button>':'<span class="notice access-readonly">Somente consulta</span>')+'</div>'+summary+filter+(panels||'<div class="panel simple-panel"><div class="empty">Nenhum imóvel cadastrado.</div></div>')+'</div>';
 // O HTML e seu filtro funcionam antes de baixar o React e continuam se ele falhar.
 var view=content.querySelector('.matos-portfolio-properties');
 var filterOptions={root:content,id:'portfolio_properties_filter',rows:'.portfolio-table tbody tr',sections:'.property-subgroup',groups:'.property-address-group',noun:'imóveis'};
 if(ui)ui.bindFilter(filterOptions);
 enhancements.then(function(react){
  if(!react||!view||!view.isConnected||E('content')!==content||page!=='Cadastros'||!session)return;
  if(typeof react.mountStats==='function')react.mountStats(view.querySelector('.portfolio-stats'),summaryItems,'Resumo de imóveis');
  var input=view.querySelector('#portfolio_properties_filter');
  // Se já houver interação, não substitua o campo nem perca seleção/digitação.
  if(ui&&input&&input!==document.activeElement&&!input.value&&typeof react.mountFilter==='function'){
   react.mountFilter(view.querySelector('.portfolio-filterbar'),ims.length,function(query){return ui.filterRows(filterOptions,query)})
  }
 });
 if(E('newProperty'))E('newProperty').onclick=function(){openPropertyRegistration(inqs).catch(propertyFormError)};
 if(admin)Array.prototype.forEach.call(content.querySelectorAll('[data-property-edit]'),function(button){
  button.onclick=function(){var row=ims.find(function(im){return im.id===button.dataset.propertyEdit});if(row)openPropertyEdit(row).catch(propertyFormError)}
 })
}
function propertyFormError(error){
 var c=E('content');if(!c||!session)return;
 var n=E('property_form_error');if(!n){n=document.createElement('div');n.id='property_form_error';n.className='notice err';c.prepend(n)}
 n.textContent='Não foi possível abrir ou atualizar o cadastro: '+(error.message||'Tente novamente.')
}
function propertyOptions(items,selected,emptyLabel){
 var rows=(items||[]).slice().sort(function(a,b){return String(a.nome||'').localeCompare(String(b.nome||''),'pt-BR')});
 return '<option value="">'+esc(emptyLabel)+'</option>'+
  (selected&&!rows.some(function(x){return x.id===selected})?'<option value="'+esc(selected)+'" selected>Vínculo atual (não listado)</option>':'')+
  rows.map(function(x){return '<option value="'+esc(x.id)+'"'+(x.id===selected?' selected':'')+'>'+esc(x.nome||'Sem nome')+'</option>'}).join('')
}
async function openPropertyEdit(row){
 if(currentRole!=='admin'||!session||E('modal'))return;
 var uid=session.user.id,c=E('content'),lists=await Promise.all([dbGet('proprietarios'),dbGet('inquilinos')]);
 if(!session||session.user.id!==uid||currentRole!=='admin'||E('content')!==c||page!=='Cadastros'||E('modal'))return;
 var owners=lists[0]||[],tenants=lists[1]||[];
 var fields=[['nome','Nome / identificação','text'],['tipo','Tipo de imóvel','type'],['proprietario_id','Proprietário vinculado','owner'],['inquilino_id','Inquilino vinculado','tenant'],['endereco','Endereço','text'],['numero','Número','text'],['complemento','Complemento / unidade','text'],['bairro','Bairro','text'],['cidade','Cidade','text'],['cep','CEP','text'],['aluguel_base','Valor do aluguel','number'],['iptu_mensal','IPTU mensal','number'],['condominio','Condomínio','number'],['status','Situação','status'],['observacoes','Observações','textarea']];
 var types=[['apartamento','Apartamento'],['casa','Casa'],['loja','Loja'],['galpao','Galpão'],['sala_comercial','Sala comercial'],['outro','Outro']];
 var statuses=[['ocupado','Ocupado'],['vago','Desocupado'],['manutencao','Em manutenção'],['inativo','Inativo']];
 function options(values,current){
  var items=values.slice();if(current&&!items.some(function(v){return v[0]===current}))items.unshift([current,current]);
  return '<option value="">Selecione</option>'+items.map(function(v){return '<option value="'+esc(v[0])+'"'+(v[0]===current?' selected':'')+'>'+esc(v[1])+'</option>'}).join('')
 }
 var form=fields.map(function(f){
  var key=f[0],id='edit_property_'+key,type=f[2],v=row[key]==null?'':String(row[key]);
  var control=type==='owner'?'<select id="'+id+'" class="inp">'+propertyOptions(owners,row[key],'Sem proprietário vinculado')+'</select>':
   type==='tenant'?'<select id="'+id+'" class="inp">'+propertyOptions(tenants,row[key],'Sem inquilino vinculado')+'</select>':
   type==='type'||type==='status'?'<select id="'+id+'" class="inp">'+options(type==='type'?types:statuses,v)+'</select>':
   type==='textarea'?'<textarea id="'+id+'" class="inp">'+esc(v)+'</textarea>':
   '<input id="'+id+'" class="inp" type="'+type+'"'+(type==='number'?' min="0" step="0.01"':'')+' value="'+esc(v)+'">';
  return '<div class="field '+(type==='textarea'||key==='endereco'||type==='owner'?'full':'')+'"><label class="lbl" for="'+id+'">'+esc(f[1])+(key==='nome'?' *':'')+'</label>'+control+'</div>'
 }).join('');
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg matos-portfolio-dialog" id="modal"><div class="modal simple-modal" role="dialog" aria-modal="true" aria-labelledby="property_edit_title"><div class="modalhead"><div><h2 id="property_edit_title">Editar imóvel</h2><small>'+esc(row.nome||'')+'</small></div><button type="button" id="closemodal" class="close" aria-label="Fechar">×</button></div><div class="modalbody"><div id="formmsg" role="status" aria-live="polite"></div><p class="muted">O vínculo define a associação do imóvel ao proprietário. Contratos e pagamentos não são alterados por este formulário.</p><div class="formgrid">'+form+'</div></div><div class="modalfoot"><button id="cancelmodal" type="button" class="btn secondary">Cancelar</button><button id="savePropertyEdit" type="button" class="btn primary">Salvar alterações</button></div></div></div>');
 var modal=E('modal'),initial={};fields.forEach(function(f){initial[f[0]]=E('edit_property_'+f[0]).value});
 function close(){modal.remove()}
 E('closemodal').onclick=E('cancelmodal').onclick=close;
 E('savePropertyEdit').onclick=async function(){
  if(!session||session.user.id!==uid||currentRole!=='admin')return;
  var btn=this,msg=E('formmsg'),patch={};
  function problem(message){msg.className='notice err';msg.textContent=message}
  if(!E('edit_property_nome').value.trim()){problem('Informe o nome do imóvel.');return}
  for(var i=0;i<fields.length;i++){
   var f=fields[i],key=f[0],value=E('edit_property_'+key).value;if(value===initial[key])continue;
   if(f[2]==='number'){if(value===''||!Number.isFinite(Number(value))||Number(value)<0){problem('Informe um valor válido para '+f[1]+'.');return}patch[key]=Number(value)}
   else if(f[2]==='status'&&!value){problem('Selecione a situação do imóvel.');return}
   else patch[key]=value.trim()||null
  }
  if(!Object.keys(patch).length){close();return}
  if(patch.proprietario_id&&!owners.some(function(o){return o.id===patch.proprietario_id})){problem('Selecione um proprietário cadastrado.');return}
  if(patch.inquilino_id&&!tenants.some(function(t){return t.id===patch.inquilino_id})){problem('Selecione um inquilino cadastrado.');return}
  btn.disabled=true;E('closemodal').disabled=true;E('cancelmodal').disabled=true;msg.className='notice';msg.textContent='Salvando alterações...';
  try{
   var saved=await dbUpdate('imoveis',row.id,patch);
   if(!Array.isArray(saved)||!saved.some(function(x){return x.id===row.id}))throw new Error('O banco não confirmou a atualização.');
   cache.imoveis=null;close();
   if(session&&page==='Cadastros'){await cadastrosPage();var content=E('content');if(content&&page==='Cadastros'){var done=document.createElement('div');done.className='notice success';done.setAttribute('role','status');done.textContent='Imóvel atualizado com sucesso.';content.prepend(done)}}
  }catch(e){if(modal.isConnected)problem(e.message||'Falha ao salvar imóvel.');else propertyFormError(e)}
  finally{if(modal.isConnected){btn.disabled=false;E('closemodal').disabled=false;E('cancelmodal').disabled=false}}
 }
}
// Abre o cadastro integrado: imóvel e, se ocupado, dados obrigatórios do inquilino.
async function openPropertyRegistration(existingTenants,presetTenantId){
 if(currentRole!=='admin'||!session||E('modal'))return;
 var uid=session.user.id,c=E('content'),owners=await dbGet('proprietarios');
 if(!session||session.user.id!==uid||currentRole!=='admin'||E('content')!==c||E('modal'))return;
 existingTenants=existingTenants||cache.inquilinos||[];
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg" id="modal"><div class="modal simple-modal"><div class="modalhead"><div><h2>Novo imóvel</h2><small>Cadastro essencial do imóvel</small></div><button id="closemodal" class="close">×</button></div><div class="modalbody"><div id="formmsg"></div><div class="formgrid"><div class="field"><span class="lbl">Tipo de imóvel *</span><select id="reg_property_type" class="inp"><option value="apartamento">Apartamento</option><option value="casa">Casa</option><option value="loja">Loja</option><option value="galpao">Galpão</option><option value="sala_comercial">Sala comercial</option><option value="outro">Outro</option></select></div><div class="field" id="reg_apartment_wrap"><span class="lbl">Número do apartamento *</span><input id="reg_apartment" class="inp" placeholder="Ex.: 202"></div><div class="field full"><label class="lbl" for="reg_property_owner">Proprietário vinculado</label><select id="reg_property_owner" class="inp">'+propertyOptions(owners,null,'Selecione um proprietário (opcional)')+'</select></div><div class="field full"><span class="lbl">Endereço *</span><input id="reg_address" class="inp" placeholder="Rua, avenida..."></div><div class="field"><span class="lbl">Número</span><input id="reg_number" class="inp" placeholder="Número do prédio/casa"></div><div class="field"><span class="lbl">Bairro</span><input id="reg_neighborhood" class="inp"></div><div class="field"><span class="lbl">Valor do aluguel *</span><input id="reg_rent" class="inp" type="number" min="0" step="0.01"></div><div class="field"><span class="lbl">Situação *</span><select id="reg_status" class="inp"><option value="vago">Desocupado</option><option value="ocupado">Ocupado</option></select></div></div><div id="tenantBlock" class="tenant-register" style="display:none"><div class="section-label">Dados do inquilino</div><div class="formgrid"><div class="field full"><span class="lbl">Usar cadastro existente?</span><select id="reg_existing_tenant" class="inp"><option value="">Cadastrar novo inquilino</option>'+existingTenants.map(function(t){return '<option value="'+esc(t.id)+'">'+esc(t.nome||'Sem nome')+' — '+esc(t.cpf_cnpj||'sem documento')+'</option>'}).join('')+'</select></div><div id="reg_new_tenant_fields" class="formgrid" style="grid-column:1/-1"><div class="field"><span class="lbl">Tipo de pessoa *</span><select id="reg_person" class="inp"><option value="pf">Pessoa Física</option><option value="pj">Pessoa Jurídica</option></select></div><div class="field"><span class="lbl">Nome / Razão social *</span><input id="reg_tenant_name" class="inp"></div><div class="field"><span id="reg_doc_label" class="lbl">CPF *</span><input id="reg_doc" class="inp" inputmode="numeric"></div><div class="field"><span class="lbl">Telefone para contato *</span><input id="reg_phone" class="inp" type="tel" placeholder="(68) 99999-9999"></div></div></div></div></div><div class="modalfoot"><button id="cancelmodal" class="btn secondary">Cancelar</button><button id="saveProperty" class="btn primary">Salvar cadastro</button></div></div></div>');
 E('modal').classList.add('matos-portfolio-dialog');
 function close(){E('modal').remove()} E('closemodal').onclick=E('cancelmodal').onclick=close;
 function syncPropertyType(){var apt=E('reg_property_type').value==='apartamento';E('reg_apartment_wrap').style.display=apt?'block':'none';E('reg_apartment').required=apt;if(!apt)E('reg_apartment').value=''} E('reg_property_type').onchange=syncPropertyType;syncPropertyType();
 E('reg_status').onchange=function(){E('tenantBlock').style.display=this.value==='ocupado'?'block':'none'};
 E('reg_existing_tenant').onchange=function(){E('reg_new_tenant_fields').style.display=this.value?'none':'grid'};
 if(presetTenantId){E('reg_status').value='ocupado';E('reg_status').disabled=true;E('tenantBlock').style.display='block';E('reg_existing_tenant').value=presetTenantId;E('reg_existing_tenant').disabled=true;E('reg_new_tenant_fields').style.display='none'}
 E('reg_person').onchange=function(){E('reg_doc_label').textContent=this.value==='pj'?'CNPJ *':'CPF *';E('reg_doc').value=''};
 E('reg_phone').oninput=function(){if(window.phoneBR)this.value=phoneBR(this.value)};
 E('reg_doc').oninput=function(){var m=window.MatosTenantIdentity;if(!m)return;this.value=E('reg_person').value==='pj'?m.maskCnpj(this.value):m.maskCpf(this.value)};
 E('saveProperty').onclick=async function(){var msg=E('formmsg'),occupied=E('reg_status').value==='ocupado',address=E('reg_address').value.trim(),rent=Number(E('reg_rent').value||0),ownerId=E('reg_property_owner').value||null;if(ownerId&&!owners.some(function(o){return o.id===ownerId})){msg.innerHTML='<div class="notice err">Selecione um proprietário cadastrado.</div>';return}if(!address||!Number.isFinite(rent)||rent<=0){msg.innerHTML='<div class="notice err">Informe o endereço e um valor de aluguel válido.</div>';return}var tenantId=null;if(occupied){tenantId=E('reg_existing_tenant').value||null;if(!tenantId){var name=E('reg_tenant_name').value.trim(),doc=E('reg_doc').value.trim(),phone=E('reg_phone').value.trim();if(!name||!doc||!phone){msg.innerHTML='<div class="notice err">Para imóvel ocupado, preencha tipo de pessoa, nome, CPF/CNPJ e telefone.</div>';return}var validator=window.MatosTenantIdentity;if(validator){var valid=E('reg_person').value==='pj'?validator.cnpjValid(doc):validator.cpfValid(doc);if(!valid){msg.innerHTML='<div class="notice err">'+(E('reg_person').value==='pj'?'CNPJ':'CPF')+' inválido.</div>';return}}try{msg.innerHTML='<div class="notice">Salvando inquilino e imóvel...</div>';var ti=await dbInsert('inquilinos',{nome:name,cpf_cnpj:doc,telefone:phone,status:'ativo'});tenantId=ti&&ti[0]&&ti[0].id}catch(e){msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>';return}}}try{var number=E('reg_number').value.trim(),neigh=E('reg_neighborhood').value.trim(),propertyType=E('reg_property_type').value,apartment=E('reg_apartment').value.trim();if(propertyType==='apartamento'&&!apartment){msg.innerHTML='<div class="notice err">Informe o número do apartamento.</div>';return}var typeLabel={apartamento:'Apartamento',casa:'Casa',loja:'Loja',galpao:'Galpão',sala_comercial:'Sala comercial',outro:'Outro'}[propertyType]||'Imóvel';var saved=await dbInsert('imoveis',{proprietario_id:ownerId,nome:typeLabel+(propertyType==='apartamento'&&apartment?' '+apartment:'')+' - '+address+(number?' '+number:''),tipo:propertyType,endereco:address,numero:number||null,complemento:propertyType==='apartamento'?'Apartamento '+apartment:null,bairro:neigh||null,cidade:'Rio Branco',aluguel_base:rent,iptu_mensal:0,condominio:0,status:occupied?'ocupado':'vago',inquilino_id:tenantId});if(!saved||!saved.length)throw new Error('O banco não confirmou o cadastro.');cache.imoveis=null;cache.inquilinos=null;close();if(page==='Cadastros')await cadastrosPage();else await load()}catch(e){msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'}}
}
// =====================================================
// CONTRATOS E PRAZOS
// =====================================================
// Lista contratos e destaca os que vencem em até 60 dias.
async function contractsPage(){
 await Promise.all([dbGet('contratos'),dbGet('imoveis'),dbGet('inquilinos')]);
 var cs=cache.contratos||[],ims=cache.imoveis||[],inqs=cache.inquilinos||[];
 var admin=Boolean(matosIsSuperAdmin),api=window.MatosContractFiles;
 var docs=api?await api.list():[],docsByContract={};
 docs.forEach(function(d){if(!docsByContract[d.contrato_id])docsByContract[d.contrato_id]=[];docsByContract[d.contrato_id].push(d)});
 var ui=window.MatosPortfolioUI;
 var summary=ui?ui.statsHTML([
  {label:'Contratos cadastrados',value:cs.length},
  {label:'Ativos',value:cs.filter(function(x){return x.status==='ativo'}).length},
  {label:'Vencem em 60 dias',value:cs.filter(function(x){var d=daysUntil(x.data_fim);return x.status==='ativo'&&d>=0&&d<=60}).length},
  {label:'Com PDF anexado',value:cs.filter(function(x){return (docsByContract[x.id]||[]).length>0}).length}
 ],'Resumo de contratos'):'';
 var filter=ui?ui.filterHTML('portfolio_contracts_filter','Filtrar por imóvel, inquilino ou situação','contratos'):'';
 var rows=cs.map(function(c){
  var im=ims.find(function(x){return x.id===c.imovel_id}),t=inqs.find(function(x){return x.id===c.inquilino_id});
  var d=daysUntil(c.data_fim),badge=d<0?'<span class="badge red">Vencido</span>':
   d<=60?'<span class="badge yellow">'+d+' dias</span>':st(c.status);
  var files=docsByContract[c.id]||[];
  var documentCell='<div class="contract-pdf-files">'+(files.length?files.map(function(info){
   return '<div class="contract-pdf-file"><button type="button" class="linkmini" data-contract-view="'+esc(info.id)+'">Ver PDF</button>'+
    '<span class="contract-pdf-filename" title="'+esc(info.arquivo_nome||'Contrato.pdf')+'">'+
    esc(info.arquivo_nome||'Contrato.pdf')+'</span>'+
    (admin?'<button type="button" class="contract-pdf-remove" data-contract-remove="'+esc(info.id)+'" aria-label="Remover PDF '+esc(info.arquivo_nome||'')+'">Remover</button>':'')+'</div>'
  }).join(''):'<span class="muted">Sem PDF anexado</span>')+'</div>';
  if(admin)documentCell+='<button class="btn secondary contract-pdf-attach" data-contract-attach="'+esc(c.id)+'" type="button">'+
   (files.length?'Adicionar outro PDF':'Anexar PDF')+'</button>'+
   '<input data-contract-file="'+esc(c.id)+'" type="file" accept=".pdf,application/pdf" hidden aria-label="Selecionar PDF do contrato">';
  var actions=admin?'<td><div class="rowactions contract-row-actions">'+
   '<button type="button" data-contract-edit="'+esc(c.id)+'">Editar</button>'+
   '<button type="button" data-contract-delete="'+esc(c.id)+'">Excluir</button></div></td>':'';
  return '<tr'+searchRow('contratos',c.id)+'><td><b>'+esc(im&&im.nome||'—')+'</b></td><td>'+esc(t&&t.nome||'—')+
   '</td><td>'+dateBR(c.data_inicio)+'</td><td>'+dateBR(c.data_fim)+'</td><td>'+money(c.aluguel_atual)+
   '</td><td>'+badge+'</td><td class="contract-doc-cell">'+documentCell+'</td>'+actions+'</tr>'
 }).join('');
 var C=E('content');
 C.innerHTML='<div class="matos-portfolio matos-portfolio-contracts"><div class="simple-toolbar"><div><span class="portfolio-eyebrow">Documentação da carteira</span><h2>Contratos</h2>'+
  '<p>Consulte, corrija e organize contratos assinados e prazos.</p></div>'+
  (admin?'<button id="newContract" class="btn primary">+ Novo contrato</button>':
   '<span class="notice access-readonly">Somente consulta</span>')+'</div>'+summary+filter+
  '<div class="notice contract-notice">O sistema gera aviso automático quando faltarem <b>60 dias</b> para o término de um contrato ativo.</div>'+
  '<p id="contract-doc-status" class="contract-doc-status" role="status" aria-live="polite"></p>'+
  '<div class="panel simple-panel portfolio-content-panel"><div class="tablewrap"><table class="table contracts-table portfolio-table">'+
  '<thead><tr><th>Imóvel</th><th>Inquilino</th><th>Início</th><th>Término</th>'+
  '<th>Aluguel</th><th>Situação / prazo</th><th>Contrato em PDF</th>'+
  (admin?'<th>Ações</th>':'')+'</tr></thead><tbody>'+
  (rows||'<tr><td colspan="'+(admin?8:7)+'" class="empty">Nenhum contrato cadastrado.</td></tr>')+
  '</tbody></table></div></div></div>';
 if(ui)ui.bindFilter({root:C,id:'portfolio_contracts_filter',rows:'.contracts-table tbody tr',noun:'contratos'});
 function notice(message,error){
  var node=E('contract-doc-status');
  if(node){node.className='contract-doc-status notice '+(error?'err':'success');node.textContent=message}
 }
 async function refresh(message,error){await load();if(message)notice(message,error)}
 if(E('newContract'))E('newContract').onclick=function(){openContractRegistration(ims,inqs)};
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-view]'),function(button){
  button.onclick=function(){
   var info=docs.find(function(x){return x.id===button.dataset.contractView});
   if(info)api.open(info).catch(function(err){notice(err.message,true)})
  }
 });
 if(!admin)return;
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-attach]'),function(button){
  button.onclick=function(){
   var input=C.querySelector('[data-contract-file="'+button.dataset.contractAttach+'"]');
   if(input)input.click()
  }
 });
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-file]'),function(input){
  input.onchange=async function(){
   var file=input.files&&input.files[0],contract=cs.find(function(x){return x.id===input.dataset.contractFile});
   if(!file||!contract)return;
   input.disabled=true;notice('Enviando o PDF para o armazenamento privado...',false);
   try{await api.upload(contract,file);await refresh('PDF anexado com segurança.',false)}
   catch(err){notice('Falha ao anexar o PDF: '+err.message,true)}
   finally{input.disabled=false;input.value=''}
  }
 });
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-remove]'),function(button){
  button.onclick=async function(){
   var info=docs.find(function(x){return x.id===button.dataset.contractRemove});
   if(!info)return;
   button.disabled=true;
   try{
    var result=await api.remove(info);
    if(result&&result.removed)await refresh(result.cleaned?'PDF removido.':'Vínculo do PDF removido; arquivo privado pendente de limpeza.',!result.cleaned)
   }catch(err){notice('Não foi possível remover o PDF: '+err.message,true)}
   finally{button.disabled=false}
  }
 });
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-edit]'),function(button){
  button.onclick=async function(){
   var contract=cs.find(function(x){return x.id===button.dataset.contractEdit});
   if(!contract)return;
   await openForm('Contratos',contract);
   bindContractDay(E('f_dia_vencimento'),E('f_status'))
  }
 });
 Array.prototype.forEach.call(C.querySelectorAll('[data-contract-delete]'),function(button){
  button.onclick=async function(){
   var contract=cs.find(function(x){return x.id===button.dataset.contractDelete});
   if(!contract)return;
   var im=ims.find(function(x){return x.id===contract.imovel_id});
   var t=inqs.find(function(x){return x.id===contract.inquilino_id});
   var label=(im&&im.nome||'Imóvel')+' — '+(t&&t.nome||'Inquilino');
   if(!confirm('Excluir DEFINITIVAMENTE o cadastro de contrato de '+label+'?\n\nA exclusão só será permitida se não houver cobranças, lançamentos financeiros, vistorias ou documentos vinculados.\n\nEsta ação não pode ser desfeita.'))return;
   button.disabled=true;
   try{await api.deleteContract(contract.id);cache.contratos=null;await refresh('Contrato excluído. Cobranças e histórico financeiro preservados.',false)}
   catch(err){notice('Exclusão bloqueada: '+err.message,true)}
   finally{button.disabled=false}
  }
 })
}
// Cria um contrato usando o imóvel ocupado e seu inquilino já vinculado.
function openContractRegistration(ims,inqs){
 var occupied=ims.filter(function(x){return x.inquilino_id});
 document.body.insertAdjacentHTML('beforeend','<div class="modalbg" id="modal"><div class="modal simple-modal"><div class="modalhead"><div><h2>Novo contrato</h2><small>Vincule o contrato a um imóvel ocupado</small></div><button id="closemodal" class="close">×</button></div><div class="modalbody"><div id="formmsg"></div><div class="formgrid"><div class="field full"><span class="lbl">Imóvel *</span><select id="ct_property" class="inp"><option value="">Selecione</option>'+occupied.map(function(im){return '<option value="'+im.id+'">'+esc(im.nome||im.endereco)+'</option>'}).join('')+'</select></div><div class="field full"><span class="lbl">Inquilino</span><input id="ct_tenant" class="inp" disabled placeholder="Selecionado pelo imóvel"></div><div class="field"><span class="lbl">Início do contrato *</span><input id="ct_start" class="inp" type="date"></div><div class="field"><span class="lbl">Término do contrato *</span><input id="ct_end" class="inp" type="date"></div><div class="field"><span class="lbl">Dia do vencimento *</span><input id="ct_due" class="inp" type="number" value="5" readonly title="O aluguel vence todo dia 5."></div><div class="field"><span class="lbl">Valor do aluguel *</span><input id="ct_rent" class="inp" type="number" min="0" step="0.01"></div><div class="field full"><span class="lbl">Contrato assinado em PDF (opcional)</span><input id="ct_pdf" class="inp" type="file" accept=".pdf,application/pdf"><small>Arquivo privado, máximo 15 MB. Pode ser anexado posteriormente.</small></div></div></div><div class="modalfoot"><button id="cancelmodal" class="btn secondary">Cancelar</button><button id="saveContract" class="btn primary">Salvar contrato</button></div></div></div>');
 function close(){E('modal').remove()}E('closemodal').onclick=E('cancelmodal').onclick=close;
 E('ct_property').onchange=function(){var im=ims.find(function(x){return x.id===E('ct_property').value}),t=im&&inqs.find(function(x){return x.id===im.inquilino_id});E('ct_tenant').value=t&&t.nome||'';E('ct_rent').value=im&&im.aluguel_base||''};
 E('saveContract').onclick=async function(){var msg=E('formmsg'),im=ims.find(function(x){return x.id===E('ct_property').value}),start=E('ct_start').value,end=E('ct_end').value,rent=Number(E('ct_rent').value||0),due=5;if(!im||!im.inquilino_id||!start||!end||rent<=0||due<1||due>28){msg.innerHTML='<div class="notice err">Preencha imóvel, datas, vencimento e valor do aluguel.</div>';return}if(end<=start){msg.innerHTML='<div class="notice err">A data de término deve ser posterior à data de início.</div>';return}var pdf=E('ct_pdf')&&E('ct_pdf').files&&E('ct_pdf').files[0],api=window.MatosContractFiles;
 try{
  if(pdf){if(!api)throw new Error('Módulo de contratos em PDF indisponível.');await api.validatePdf(pdf)}
  var saveButton=E('saveContract');if(saveButton)saveButton.disabled=true;
  msg.innerHTML='<div class="notice">Salvando contrato...</div>';
  var result=await dbInsert('contratos',{imovel_id:im.id,inquilino_id:im.inquilino_id,data_inicio:start,data_fim:end,dia_vencimento:due,aluguel_atual:rent,status:start>rioBrancoDate()?'futuro':'ativo'});
  var saved=Array.isArray(result)&&result[0];
  if(!saved||!saved.id)throw new Error('O sistema não confirmou o contrato criado. Atualize a lista antes de cadastrar novamente.');
  var failedPdf='';
  if(pdf){
   try{msg.innerHTML='<div class="notice">Contrato salvo. Anexando PDF...</div>';await api.upload(saved,pdf)}
   catch(error){failedPdf=error.message}
  }
  cache.contratos=null;close();await load();
  var status=E('contract-doc-status');
  if(status){status.className='contract-doc-status notice '+(failedPdf?'err':'success');status.textContent=failedPdf?'Contrato cadastrado, mas o PDF falhou: '+failedPdf+'. Anexe pela coluna de documentos.':'Contrato cadastrado'+(pdf?' com PDF privado.':'.')}
 }catch(e){msg.innerHTML='<div class="notice err">'+esc(e.message)+'</div>';var btn=E('saveContract');if(btn)btn.disabled=false}}
}
// IPTU tem competência ANUAL. Os valores pagos não são somados à receita
// mensal de aluguel; cada perfil vê apenas os registros permitidos pelo RLS.
function iptuDashboardTotals(records,year){
 return window.MatosIptuAccounting.summary(records,year)
}
function iptuDashboardCard(records){
 var years=(records||[]).map(function(x){return Number(x.ano)}).filter(function(y){return Number.isInteger(y)&&y>=2000&&y<=2100});
 var current=new Date().getFullYear();
 if(years.indexOf(current)<0)years.push(current);
 years=years.filter(function(y,i){return years.indexOf(y)===i}).sort(function(a,b){return b-a});
 var saved=Number(window._dashIptuYear),year=years.indexOf(saved)>=0?saved:current;
 var summary=iptuDashboardTotals(records,year);
 var options=years.map(function(y){return '<option value="'+y+'"'+(y===year?' selected':'')+'>'+y+'</option>'}).join('');
 return '<section id="dashIptuReceivedCard" class="panel iptu-received-card" aria-label="Resumo anual de IPTU recebido">'
  +'<div class="iptu-received-head"><div><span class="iptu-received-eyebrow">RESUMO ANUAL</span><h3>IPTU recebido</h3><p>Apenas IPTUs marcados como pagos no ano selecionado.</p></div>'
  +'<label class="iptu-received-year">Ano <select id="dashIptuReceivedYear" class="inp" aria-label="Ano de referência do IPTU">'+options+'</select></label></div>'
  +'<div class="iptu-received-stats"><div class="iptu-received-primary"><span>Recebido em '+year+'</span><strong>'+money(summary.received)+'</strong><small>'+summary.paidCount+' de '+summary.count+' IPTUs pagos</small></div>'
  +'<div class="iptu-received-secondary"><div><span>Total cadastrado</span><strong>'+money(summary.total)+'</strong></div><div><span>Pendente</span><strong>'+money(summary.pending)+'</strong></div></div></div>'
  +'<div class="iptu-received-foot"><small>Resumo separado dos aluguéis para evitar dupla contagem.</small>'+(matosIsSuperAdmin?'<button type="button" class="linkmini" id="dashIptuOpen">Ver IPTUs →</button>':'')+'</div>'+(summary.partialCount?'<p class="iptu-received-partial">'+summary.partialCount+' IPTU(s) com parcelas parcialmente pagas já incluídas no valor recebido.</p>':'')+(summary.unreviewedCount?'<p class="iptu-review-note">'+summary.unreviewedCount+' parcelado(s) sem quantidade de parcelas confirmada(s). O valor recebido pode ser maior após a conferência.</p>':'')+'</section>'
}
function bindIptuDashboardCard(records){
 var year=E('dashIptuReceivedYear'),link=E('dashIptuOpen');
 if(year)year.onchange=function(){
  window._dashIptuYear=Number(this.value);
  var card=E('dashIptuReceivedCard');
  if(card){card.outerHTML=iptuDashboardCard(records);bindIptuDashboardCard(records)}
 };
 if(link)link.onclick=function(){goQuick('IPTU')}
}
// =====================================================
// DASHBOARD
// =====================================================
// Resume pagamentos, pendências, chamados e contratos próximos do término.
// Dashboard e Relatórios compartilham a seleção apenas na sessão atual.
var ownerSelection={user:null,role:null,key:'all'},portfolioRequest=0;
function ownerKey(im){return im&&im.proprietario_id||'unlinked'}
function ownerTag(name){return name?'<small class="portfolio-owner-tag">'+esc(name)+'</small>':''}
async function ownerPanelData(k,screen){
 var requestId=++portfolioRequest,role=currentRole,user=session&&session.user&&session.user.id,content=E('content');
 var canRead=role==='admin'||role==='proprietario'||role==='proprietario_consulta';
 if(!user||!content)return;
 function valid(){return session&&session.user&&session.user.id===user&&currentRole===role&&page===screen&&requestId===portfolioRequest&&E('content')===content}
 if(ownerSelection.user!==user||ownerSelection.role!==role)ownerSelection={user,role,key:'all'};
 var datasets;
 try{
  datasets=await Promise.all([
   dbGet('imoveis'),dbGet('contratos'),dbGet('cobrancas'),dbGet('inquilinos'),
   canRead?request('/rest/v1/proprietarios?select=id,nome&order=nome.asc',{headers:authHeaders(session.access_token)}):[],
   screen==='Dashboard'?dbGet('manutencoes'):[],screen==='Dashboard'?dbGet('iptu'):[]
  ])
 }catch(error){
  if(valid())content.innerHTML='<div class="notice err">Não foi possível carregar esta carteira. '+esc(error.message)+'</div>';
  return
 }
 if(!valid())return;
 var [ims,contracts,charges,tenants,owners,maintenance,iptu]=datasets;
 var names=new Map(owners.map(o=>[o.id,o.nome])),properties=new Map(ims.map(im=>[im.id,im]));
 var contractProperties=new Map(contracts.map(c=>[c.id,c.imovel_id]));
 var groups=new Map();
 function register(im){
  var key=ownerKey(im);
  if(!groups.has(key))groups.set(key,{key,name:!canRead?'Meus imóveis':key==='unlinked'?'Sem proprietário vinculado':names.get(key)||'Proprietário não identificado',count:0,received:0});
  return groups.get(key)
 }
 ims.forEach(im=>register(im).count++);
 var ledger=buildLedger(contracts,charges,ims,tenants,k);
 ledger.forEach(r=>{
  var group=register(r.property);
  group.received+=r.paid;
  r.ownerKey=group.key;
  r.ownerName=canRead?group.name:''
 });
 var choices=Array.from(groups.values()).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
 var all={key:'all',name:'Todos os proprietários',count:ims.length,received:ledger.reduce((n,r)=>n+r.paid,0)};
 if(choices.length>1)choices.unshift(all);
 var selected=groups.get(canRead?ownerSelection.key:'all')||choices[0]||{...all,name:'Nenhum imóvel disponível'};
 var key=selected.key;
 function includes(record){
  if(key==='all')return true;
  var property=properties.get(record.imovel_id||contractProperties.get(record.contrato_id));
  return ownerKey(property)===key
 }
 var rows=ledger.filter(r=>key==='all'||r.ownerKey===key);
 function count(n){return n+(n===1?' imóvel':' imóveis')}
 var selector=canRead&&choices.length>1?'<div class="owner-switch" role="group" aria-label="Filtrar por proprietário">'+choices.map(o=>
  '<button type="button" data-portfolio-owner="'+esc(o.key)+'" aria-pressed="'+(key===o.key)+'"><strong>'+esc(o.name)+'</strong><span>'+count(o.count)+' · Recebido '+money(o.received)+'</span></button>'
 ).join('')+'</div>':'';
 var title=(key==='all'?'Todos os proprietários':selected.name)+' · '+count(selected.count);
 var header=canRead?'<section class="owner-scope">'+selector+'<div class="owner-current"><span>'+(key==='all'?'Consolidado':'Proprietário')+'</span><strong>'+esc(title)+'</strong><small>Competência de '+esc(feePeriod(k))+'</small></div></section>':'';
 function bind(){
  content.querySelectorAll('[data-portfolio-owner]').forEach(b=>b.onclick=function(){
   if(!valid()||this.dataset.portfolioOwner===key)return;
   ownerSelection.key=this.dataset.portfolioOwner;
   content.innerHTML='<div class="panel" role="status">Atualizando carteira…</div>';
   if(screen==='Dashboard')simpleDash();else simpleReports()
  })
 }
 return {key,name:selected.name,header,rows,bind,includes,tenants,properties,valid,
  ims:ims.filter(im=>key==='all'||ownerKey(im)===key),contracts:contracts.filter(includes),
  charges:charges.filter(includes),maintenance:maintenance.filter(includes),iptu:iptu.filter(includes),
  nameFor:im=>canRead?groups.get(ownerKey(im))?.name||'':''}
}

async function simpleDash(){
 var k=window._simpleMonth||isoMonth(),scope=await ownerPanelData(k,'Dashboard');
 if(!scope)return;
 var {rows,maintenance:maint,iptu:annualIptu,contracts,ims,tenants:inqs}=scope;
 var open=(maint||[]).filter(function(x){return ['concluido','cancelado'].indexOf(x.status)<0}).length,ending=contracts.filter(function(x){var d=daysUntil(x.data_fim);return x.status==='ativo'&&d>=0&&d<=60}).sort(function(a,b){return String(a.data_fim).localeCompare(String(b.data_fim))});window._simpleMonth=k;
 var dashboardActions=(currentRole==='admin'?'<button onclick="goQuick(\'Pagamentos\')"><b>Informar pagamento</b><span>Registrar recebimento de aluguel</span></button>':'')+(matosIsSuperAdmin?'<button onclick="goQuick(\'IPTU\')"><b>IPTU</b><span>Valores e referências anuais</span></button><button onclick="goQuick(\'Chamados\')"><b>Chamados <em>'+open+'</em></b><span>Acompanhar solicitações dos inquilinos</span></button>':'')+'<button data-owner-report><b>Relatório mensal</b><span>Pagos e pendentes para cobrança</span></button>';
 E('content').innerHTML=scope.header+'<div class="simple-toolbar"><div><h2>Visão geral</h2><p>Valores por competência do aluguel.</p></div>'+monthPicker('dashMonth',k)+'</div>'+summaryCards(rows)+overview2026(scope)+iptuDashboardCard(annualIptu)+'<div class="simple-grid"><div class="panel simple-panel"><div class="panel-title"><h3>Pendências que precisam de atenção</h3>'+(currentRole==='admin'?'<button class="linkmini" onclick="goQuick(\'Pagamentos\')">Ver pagamentos →</button>':'<button class="linkmini" data-owner-report>Ver relatório →</button>')+'</div><div class="tablewrap"><table class="table"><thead><tr><th>Inquilino</th><th>Imóvel</th><th>Vencimento</th><th>Pendente</th></tr></thead><tbody>'+rows.filter(function(r){return r.status==='pendente'}).slice(0,8).map(function(r){return '<tr><td>'+esc(r.tenant&&r.tenant.nome||'—')+ownerTag(r.ownerName)+'</td><td>'+esc(r.property&&r.property.nome||'—')+'</td><td>'+dateBR(r.due)+'</td><td><b>'+money(r.pending)+'</b></td></tr>'}).join('')+'</tbody></table></div></div><div class="panel simple-panel action-panel"><h3>Operação</h3>'+dashboardActions+'</div></div>';
 E('content').insertAdjacentHTML('beforeend','<div class="panel simple-panel contract-dashboard"><div class="panel-title"><h3>Contratos próximos do término</h3>'+(matosIsSuperAdmin?'<button class="linkmini" onclick="goQuick(\'Contratos\')">Ver contratos →</button>':'<button class="linkmini" data-owner-report>Ver relatório →</button>')+'</div><p class="muted">Avisos exibidos com 60 dias de antecedência.</p><div class="tablewrap"><table class="table"><thead><tr><th>Imóvel</th><th>Inquilino</th><th>Término</th><th>Prazo</th></tr></thead><tbody>'+(ending.map(function(ct){var im=ims.find(function(x){return x.id===ct.imovel_id}),t=inqs.find(function(x){return x.id===ct.inquilino_id}),d=daysUntil(ct.data_fim);return '<tr><td>'+esc(im&&im.nome||'—')+ownerTag(scope.nameFor(im))+'</td><td>'+esc(t&&t.nome||'—')+'</td><td><b>'+dateBR(ct.data_fim)+'</b></td><td><span class="badge yellow">'+d+' dias</span></td></tr>'}).join('')||'<tr><td colspan="4" class="empty">Nenhum contrato termina nos próximos 60 dias.</td></tr>')+'</tbody></table></div></div>');scope.bind();
 E('dashMonth').onchange=function(){if(!this.value){this.value=k;return}window._simpleMonth=this.value;window._simpleReportMonth=this.value;simpleDash()};
 E('content').querySelectorAll('[data-owner-report]').forEach(b=>{
  b.onclick=function(){window._simpleReportMonth=k;goQuick('Relatórios')}
 });
 bindIptuDashboardCard(annualIptu)
}
// Exibe os chamados de manutenção e solicitações dos inquilinos.
async function callsPage(){
 var rows=await dbGet('manutencoes');if(!cache.imoveis)await dbGet('imoveis');if(!cache.inquilinos)await dbGet('inquilinos');
 var body=rows.map(function(r){var im=(cache.imoveis||[]).find(function(x){return x.id===r.imovel_id}),ten=(cache.inquilinos||[]).find(function(x){return x.id===r.inquilino_id});return '<tr'+searchRow('manutencoes',r.id)+'><td>'+dateBR(r.data_abertura)+'</td><td>'+esc(ten&&ten.nome||'—')+'</td><td>'+esc(im&&im.nome||'—')+'</td><td>'+esc(r.categoria||'—')+'</td><td>'+esc(r.descricao||'—')+'</td><td>'+st(r.status||'aberto')+'</td>'+(currentRole==='admin'?'<td><button class="row-primary" data-call="'+r.id+'">Abrir</button></td>':'')+'</tr>'}).join('');
 E('content').innerHTML='<div class="simple-toolbar"><div><h2 data-matos-search-list="manutencoes">Chamados</h2><p>Solicitações dos inquilinos e acompanhamento da solução.</p></div>'+(currentRole==='inquilino'?'<button id="newcall" class="btn primary">+ Novo chamado</button>':'')+'</div><div class="panel simple-panel"><div class="tablewrap"><table class="table"><thead><tr><th>Abertura</th><th>Inquilino</th><th>Imóvel</th><th>Categoria</th><th>Descrição</th><th>Situação</th>'+(currentRole==='admin'?'<th>Ação</th>':'')+'</tr></thead><tbody>'+(body||'<tr><td colspan="7" class="empty">Nenhum chamado registrado.</td></tr>')+'</tbody></table></div></div>';
 if(E('newcall'))E('newcall').onclick=function(){openForm('Manutenção',null)};
 Array.prototype.forEach.call(document.querySelectorAll('[data-call]'),function(b){b.onclick=function(){var r=rows.find(function(x){return x.id===b.dataset.call});openForm('Manutenção',r)}})
}
// Gera a visão mensal de pagos e pendentes, pronta para impressão/PDF.
// O mesmo relatório é usado pelo administrador e pelo proprietário de consulta geral.
// Não inventar datas de pagamento: histórico antigo pode ter data não informada.
function reportPaymentRows(list,proofNumbers){
 return list.map(function(r){
  var charge=r.charge||{},code=charge.id&&proofNumbers[charge.id];
  var proof=code?'<button type="button" class="report-proof-open" data-proof-id="'+esc(charge.id)+'" aria-label="Visualizar comprovante '+esc(code)+' de '+esc(r.tenant&&r.tenant.nome||'pagamento')+'"><span class="proof-number">Nº '+esc(code)+'</span><span>Visualizar</span></button>':'<span class="report-no-proof">Sem anexo</span>';
  var date=charge.data_pagamento?dateBR(charge.data_pagamento):'<span class="muted">Não informada</span>';
  return '<tr'+searchRow('cobrancas',charge.id)+'><td><b>'+esc(r.tenant&&r.tenant.nome||'—')+'</b>'+ownerTag(r.ownerName)+'</td><td>'+esc(r.property&&r.property.nome||'—')+'</td><td>'+dateBR(r.due)+'</td><td>'+money(r.expected)+'</td><td>'+money(r.paid)+'</td><td>'+date+'</td><td>'+st(r.status)+'</td><td>'+proof+'</td></tr>'
 }).join('')
}

// Exportação ZIP local (método STORE): preserva os bytes originais dos comprovantes.
var proofZipMonths=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
function proofZipPart(value){
 return String(value||'').normalize('NFC').replace(/[\\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^[. ]+|[. ]+$/g,'').slice(0,140)||'Não informado'
}
function proofZipCRC(bytes){
 var crc=0xffffffff;
 for(var i=0;i<bytes.length;i++){crc^=bytes[i];for(var j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
 return (crc^0xffffffff)>>>0
}
function makeProofZip(entries){
 var enc=new TextEncoder(),parts=[],central=[],offset=0,centralSize=0;
 function header(size){var arr=new Uint8Array(size),view=new DataView(arr.buffer);return {arr:arr,u16:function(p,v){view.setUint16(p,v,true)},u32:function(p,v){view.setUint32(p,v,true)}}}
 if(!entries.length||entries.length>65535)throw new Error('Quantidade de arquivos inválida para ZIP.');
 entries.forEach(function(entry){
  var name=enc.encode(entry.name),data=entry.data,crc=proofZipCRC(data),size=data.length;
  if(size>0xffffffff||offset+size+name.length+30>0xffffffff)throw new Error('Arquivo ZIP excede o limite de 4 GB.');
  var local=header(30);local.u32(0,0x04034b50);local.u16(4,20);local.u16(6,0x0800);local.u16(12,33);local.u32(14,crc);local.u32(18,size);local.u32(22,size);local.u16(26,name.length);
  parts.push(local.arr,name,data);
  var c=header(46);c.u32(0,0x02014b50);c.u16(4,20);c.u16(6,20);c.u16(8,0x0800);c.u16(14,33);c.u32(16,crc);c.u32(20,size);c.u32(24,size);c.u16(28,name.length);c.u32(42,offset);
  central.push(c.arr,name);centralSize+=46+name.length;offset+=30+name.length+size
 });
 var end=header(22);end.u32(0,0x06054b50);end.u16(8,entries.length);end.u16(10,entries.length);end.u32(12,centralSize);end.u32(16,offset);
 return parts.concat(central,[end.arr])
}
async function downloadMonthlyProofZip(k,notify,scope){
 if(currentRole!=='admin'||!session||!session.user)throw new Error('Exportação restrita ao administrador.');
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(k))throw new Error('Selecione uma competência válida.');
 var uid=session.user.id;
 function ensureSession(){if(!scope.valid()||!session||!session.user||session.user.id!==uid||currentRole!=='admin')throw new Error('Sessão encerrada. Entre novamente.')}
 var year=k.slice(0,4),month=proofZipMonths[Number(k.slice(5))-1],next=Number(k.slice(5))===12?(Number(year)+1)+'-01':year+'-'+String(Number(k.slice(5))+1).padStart(2,'0');
 var charges=[],pageSize=200;
 for(var at=0;;at+=pageSize){
  ensureSession();
  var batch=await request('/rest/v1/cobrancas?select=id,contrato_id,imovel_id,inquilino_id,comprovante_path,comprovante_nome,comprovante_tipo&competencia=gte.'+k+'-01&competencia=lt.'+next+'-01&comprovante_path=not.is.null&order=id.asc&limit='+pageSize+'&offset='+at,{headers:authHeaders(session.access_token)});
  if(!Array.isArray(batch))throw new Error('Não foi possível consultar os comprovantes.');
  charges=charges.concat(batch.filter(function(c){return !!c.comprovante_path}));
  if(batch.length<pageSize)break
 }
 charges=charges.filter(scope.includes);
 if(!charges.length)throw new Error('Nenhum comprovante anexado nesta seleção.');
 var lookup=await Promise.all(['imoveis','inquilinos','contratos'].map(dbGet)),ims=lookup[0],tenants=lookup[1],contracts=lookup[2],entries=[],names=new Set();
 for(var i=0;i<charges.length;i++){
  ensureSession();
  var c=charges[i],ct=contracts.find(function(x){return x.id===c.contrato_id}),im=ims.find(function(x){return x.id===(c.imovel_id||(ct&&ct.imovel_id))}),tenant=tenants.find(function(x){return x.id===(c.inquilino_id||(ct&&ct.inquilino_id))});
  if(scope.key!=='all'&&ownerKey(im)!==scope.key)throw new Error('O vínculo do imóvel mudou. Atualize o relatório.');
  if(!im||!tenant||!im.endereco||!tenant.nome)throw new Error('Há comprovante sem endereço ou inquilino identificado. Confira o cadastro antes de exportar.');
  var address=proofZipPart([im.endereco,im.numero].filter(Boolean).join(', ')),prefix=year+'/'+month+'/'+(scope.key==='all'?proofZipPart(scope.nameFor(im))+'/':'')+address+'/'+proofZipPart(tenant.nome)+'/',base=proofZipPart(c.comprovante_nome||c.comprovante_path.split('/').pop()),name=prefix+base,number=2;
  while(names.has(name.toLowerCase())){var dot=base.lastIndexOf('.');name=prefix+(dot>0?base.slice(0,dot)+' ('+number+')'+base.slice(dot):base+' ('+number+')');number++}
  names.add(name.toLowerCase());
  notify('Baixando comprovante '+(i+1)+' de '+charges.length+'...');
  var response=await fetch(SUPA_URL+'/storage/v1/object/authenticated/comprovantes/'+c.comprovante_path.split('/').map(encodeURIComponent).join('/'),{headers:{apikey:KEY,Authorization:'Bearer '+session.access_token}});
  if(!response.ok)throw new Error('Falha ao baixar o comprovante '+(i+1)+'. Nenhum ZIP incompleto foi gerado.');
  var data=new Uint8Array(await response.arrayBuffer());if(!data.length)throw new Error('Comprovante vazio. Nenhum ZIP incompleto foi gerado.');
  entries.push({name:name,data:data})
 }
 ensureSession();notify('Organizando pastas e conferindo arquivos...');
 var blob=new Blob(makeProofZip(entries),{type:'application/zip'}),url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download='Comprovantes_Matos_'+proofZipPart(scope.name)+'_'+month+'_'+year+'.zip';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url)},60000);
 return entries.length
}

async function simpleReports(){
 var k=window._simpleReportMonth||window._simpleMonth||isoMonth(),scope=await ownerPanelData(k,'Relatórios');
 if(!scope)return;
 var rows=scope.rows;
 window._simpleReportMonth=k;
 var paid=rows.filter(function(r){return r.status==='pago'}),pending=rows.filter(function(r){return r.status==='pendente'});
 var files=rows.filter(function(r){return r.charge&&r.charge.id&&r.charge.comprovante_path}),numbers={};
 files.forEach(function(r,i){numbers[r.charge.id]=String(i+1).padStart(2,'0')});
 function sec(title,list,kind){
  return '<section class="panel simple-panel report-section"><div class="panel-title"><div><h3>'+title+'</h3><p class="muted">Competência '+esc(k)+' · '+list.length+' registros</p></div><span class="badge '+(kind==='ok'?'green':'red')+'">'+list.length+'</span></div><div class="tablewrap"><table class="table report-table"><thead><tr><th>Inquilino</th><th>Imóvel</th><th>Vencimento</th><th>Previsto</th><th>Recebido</th><th>Pago em</th><th>Situação</th><th>Comprovante</th></tr></thead><tbody>'+(reportPaymentRows(list,numbers)||'<tr><td colspan="8" class="empty">Nenhum registro nesta situação.</td></tr>')+'</tbody></table></div></section>'
 }
 var gallery=files.length?'<section class="panel simple-panel proof-gallery-section"><div class="panel-title"><div><h3>Comprovantes do mês</h3><p class="muted">Cada arquivo está vinculado a um pagamento. Clique para pré-visualizar ou baixar.</p></div><span class="badge green">'+files.length+' anexos</span></div><div class="proof-gallery">'+files.map(function(r){
  var id=r.charge.id,n=numbers[id],kind=String(r.charge.comprovante_tipo||'').indexOf('pdf')>=0?'PDF':'Imagem';
  return '<article class="proof-gallery-card"><div class="proof-gallery-icon" aria-hidden="true">'+(kind==='PDF'?'PDF':'IMG')+'</div><div class="proof-gallery-content"><span>Comprovante '+esc(n)+' · '+kind+'</span><b>'+esc(r.tenant&&r.tenant.nome||'Inquilino não informado')+'</b>'+ownerTag(r.ownerName)+'<small>'+esc(r.property&&r.property.nome||'Imóvel não informado')+' · '+money(r.paid)+'</small><small>Pagamento: '+(r.charge.data_pagamento?dateBR(r.charge.data_pagamento):'data não informada')+'</small></div><button type="button" class="btn secondary proof-gallery-action" data-proof-id="'+esc(id)+'">Visualizar</button></article>'
 }).join('')+'</div></section>':'<div class="report-no-files" role="note">Nenhum comprovante foi anexado aos pagamentos desta competência.</div>';
 E('content').innerHTML='<div id="printArea" class="matos-monthly-report">'+scope.header+'<div class="simple-toolbar report-topbar"><div><h2>Relatório mensal</h2><p>Referência '+esc(k)+' · demonstrativo de aluguéis e comprovantes.</p></div><div class="report-actions"><div class="report-export-controls"><label class="report-month-label">Competência'+monthPicker('simpleReportMonth',k)+'</label><button id="simplePrintCompact" class="btn primary" type="button">Baixar PDF compacto</button><button id="simplePrint" class="btn secondary" type="button">Baixar PDF completo com anexos</button><button id="simplePrintTable" class="btn secondary" type="button">Imprimir somente tabela</button>'+(currentRole==='admin'?'<button id="simpleProofZip" class="btn secondary" type="button">Baixar comprovantes ZIP</button>':'')+'</div></div></div>'
  +summaryCards(rows)
  +'<div class="report-proof-summary"><div><strong>'+files.length+' comprovante'+(files.length===1?'':'s')+' anexado'+(files.length===1?'':'s')+'</strong><span>PDF compacto: dois documentos por página, cada um com inquilino, imóvel e valor. Os arquivos originais são preservados como anexos internos.</span></div><div><strong>'+paid.length+' pago'+(paid.length===1?'':'s')+' · '+pending.length+' pendente'+(pending.length===1?'':'s')+'</strong><span>Datas não cadastradas aparecem como “Não informada”.</span></div></div>'
  +'<div class="report-export-explanation" role="note"><b>Compacto (recomendado):</b> reduz as páginas e inclui os arquivos originais dentro do PDF. Para abrir esses arquivos diretamente, use um leitor que suporte anexos PDF. <b>Completo:</b> mantém todas as páginas dos comprovantes no tamanho original, ideal para impressão e conferência detalhada.</div>'
  +'<div id="reportExportStatus" class="report-export-status" role="status" aria-live="polite"></div>'
  +sec('Pagamentos recebidos',paid,'ok')+sec('Pagamentos pendentes',pending,'bad')+gallery
  +'<p class="report-footnote">Observação: dados financeiros são apresentados conforme os lançamentos da competência selecionada. A ausência de data de pagamento não significa ausência de quitação.</p></div>';
 scope.bind();
 E('simpleReportMonth').onchange=function(){if(!this.value){this.value=k;return}window._simpleReportMonth=this.value;window._simpleMonth=this.value;simpleReports()};
 E('simplePrintTable').onclick=function(){window.print()};
 if(E('simpleProofZip'))E('simpleProofZip').onclick=async function(){
  var btn=this,msg=E('reportExportStatus');btn.disabled=true;
  function progress(message){if(msg&&msg.isConnected)msg.textContent=message}
  try{progress('Consultando comprovantes da competência...');var total=await downloadMonthlyProofZip(k,progress,scope);progress('ZIP gerado com '+total+' comprovantes originais, organizados por endereço e inquilino.')}
  catch(e){progress('Não foi possível gerar o ZIP: '+e.message)}
  finally{btn.disabled=false}
 };
 async function gerarRelatorio(modo){
  var compact=E('simplePrintCompact'),full=E('simplePrint'),msg=E('reportExportStatus');
  compact.disabled=true;full.disabled=true;
  try{
   if(!window.MatosMonthlyReport||!window.MatosMonthlyReport.export)throw new Error('O módulo de relatório não foi carregado. Atualize a página.');
   msg.textContent=modo==='integral'?'Preparando relatório integral...':'Preparando relatório compacto, com os comprovantes originais preservados...';
   var result=await window.MatosMonthlyReport.export(k,rows,function(at,total){
    if(msg.isConnected)msg.textContent='Organizando comprovante '+at+' de '+total+'...';
   },{mode:modo,owner:scope.name,valid:scope.valid});
   msg.textContent='PDF '+(modo==='integral'?'integral':'compacto')+' gerado: '+result.paginas+' página(s), '+result.anexos+' comprovante(s).';
  }catch(e){msg.textContent='Não foi possível gerar o PDF: '+e.message}
  finally{compact.disabled=false;full.disabled=false}
 }
 E('simplePrintCompact').onclick=function(){gerarRelatorio('compacto')};
 E('simplePrint').onclick=function(){gerarRelatorio('integral')};
 Array.prototype.forEach.call(E('content').querySelectorAll('[data-proof-id]'),function(b){
  b.onclick=function(){var r=rows.find(function(x){return x.charge&&x.charge.id===b.dataset.proofId});if(r)openProof(r)}
 })
}

// Centraliza cadastros técnicos e configurações administrativas.
// Os cartões de Configurações usam o módulo vivo, nunca uma cópia de innerHTML:
// copiar HTML descarta eventos de pesquisa, edição, exclusão e formulários.
var settingsSections=['Imóveis','Inquilinos','Contratos','Proprietários','Acessos','Minha senha'];
var settingsActive=null;
var settingsRenderId=0;
var settingsCards=[
 ['Imóveis','Endereços, valores-base, ocupação e vínculo com proprietários','building-2'],
 ['Inquilinos','Dados dos locatários, contatos e documentos','users'],
 ['Contratos','Prazos, reajustes, garantias e valores','file-text'],
 ['Proprietários','Dados cadastrais, telefone, repasses e contato','user-round'],
 ['Acessos','Login por telefone ou e-mail, permissões e senhas','shield-check'],
 ['Minha senha','Alterar minha senha com confirmação da senha atual','key-round']
];
async function settingsHub(){
 if(!matosIsSuperAdmin){E('content').innerHTML='<div class="notice err">Configurações reservadas ao responsável pelo sistema.</div>';return}
 settingsActive=null;page='Configurações';
 E('content').innerHTML='<div class="simple-toolbar"><div><h2>Configurações e cadastros</h2><p>Gerencie os dados estruturais e os acessos do Matos.</p></div></div>'
  +'<div class="settings-grid">'+settingsCards.map(function(item){
   return '<button type="button" class="settings-card" data-config="'+esc(item[0])+'" aria-label="Abrir '+esc(item[0])+'"><b>'+esc(item[0])+'</b><span>'+esc(item[1])+'</span><i aria-hidden="true">→</i></button>'
  }).join('')+'</div><p class="muted settings-hint">Selecione uma área para consultar, cadastrar ou editar. Todas as alterações permanecem protegidas pelo seu acesso de administrador.</p>';
 Array.prototype.forEach.call(E('content').querySelectorAll('[data-config]'),function(button){
  button.onclick=function(){openSettingsSection(button.dataset.config)}
 })
}
async function openSettingsSection(section){
 if(!matosIsSuperAdmin||settingsSections.indexOf(section)<0)return;
 settingsActive=section;page=section;await load();
}
async function renderSettingsSection(){
 if(!matosIsSuperAdmin||settingsSections.indexOf(settingsActive)<0)return settingsHub();
 var section=settingsActive,ticket=++settingsRenderId,C=E('content');
 if(!C)return;
 C.innerHTML='<div class="panel">Carregando '+esc(section)+'...</div>';
 try{
  if(section==='Minha senha')await window.MatosMasterSecurity.passwordPanel();
  else if(section==='Acessos')await accesses();
  else if(section==='Contratos')await contractsPage();
  else await modulePage();
  if(settingsActive!==section||page!==section||ticket!==settingsRenderId||E('content')!==C)return;
  var toolbar=document.createElement('div');
  toolbar.className='settings-subnav';
  toolbar.innerHTML='<div class="settings-subnav-heading"><button type="button" id="backSettings" class="btn secondary">← Todas as configurações</button><span class="settings-crumb">Configurações <span aria-hidden="true">/</span> <b>'+esc(section)+'</b></span></div>';
  C.insertBefore(toolbar,C.firstChild);
  E('backSettings').onclick=function(){settingsActive=null;page='Configurações';shell()};
 }catch(error){
  if(settingsActive!==section||ticket!==settingsRenderId)return;
  C.innerHTML='<div class="settings-subnav"><button id="backSettings" class="btn secondary" type="button">← Todas as configurações</button></div><div class="notice err">Não foi possível carregar '+esc(section)+': '+esc(error.message)+'</div><button id="retrySettings" class="btn secondary" type="button">Tentar novamente</button>';
  E('backSettings').onclick=function(){settingsActive=null;page='Configurações';shell()};
  E('retrySettings').onclick=function(){load()}
 }
}
window.MatosSettings={
 sections:settingsSections.slice(),
 open:openSettingsSection,
 home:function(){settingsActive=null;page='Configurações';shell()},
 getActive:function(){return settingsActive}
};


function canViewManagementFee(role,superadmin){
 return role==='admin'||role==='proprietario'||role==='proprietario_consulta'
}
function feePeriod(value){
 return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
  ? new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(value+'-01T00:00:00Z'))
  : 'mês não informado'
}
function feeShift(month,delta){
 var date=new Date(month+'-01T00:00:00Z');
 date.setUTCMonth(date.getUTCMonth()+delta);
 return date.toISOString().slice(0,7)
}
function feeWindow(month){
 return 'de 1º a 5 de '+feePeriod(feeShift(month,1))
}
function feeScheduleStatus(month,today){
 var due=feeShift(month,1);
 if(today<due+'-01')return 'Prazo ainda não iniciado';
 if(today<=due+'-05')return 'Dentro do prazo';
 return 'Prazo encerrado · confira as confirmações'
}
function showPaymentPeriod(id,k,tenantId){
 var input=E(id),hint=document.createElement('small');
 var starts=null;
 hint.className='fee-hint';
 input.required=true;
 input.insertAdjacentElement('afterend',hint);
 function explain(){
  if(!input.isConnected)return;
  var m=input.value.slice(0,7);
  var start=starts&&starts.get(tenantId());
  var message='Informe a data do recebimento.';
  if(m&&!starts)message='Confira a comissão em Repasse à gestão.';
  else if(m&&start&&input.value<start)message='Fora do cálculo. Os 5% valem para recebimentos a partir de '+dateBR(start)+'.';
  else if(m)message='Repasse de 5% '+feeWindow(m)+'.';
  hint.textContent='Aluguel de '+feePeriod(k)+'. '+message;
 }
 input.addEventListener('input',explain);
 E('modal').addEventListener('change',explain);
 explain()
 request('/rest/v1/repasse_gestao_inicio?select=id,inicio',{headers:authHeaders(session.access_token)})
  .then(list=>{starts=new Map(list.map(x=>[x.id,x.inicio]));explain()})
  .catch(()=>{if(input.isConnected)hint.textContent='Não foi possível consultar o início da comissão. Confira em Repasse à gestão.'})
}
function managementFeeRows(charges,properties,contracts,tenants,owners,month,records,rules){
 var index=list=>new Map(list.map(x=>[x.id,x]));
 var im=index(properties),ct=index(contracts),tn=index(tenants),ow=index(owners),paid=index(records);
 var starts=index(rules),seen=new Set(),rows=[],missing=[],changed=[],excluded=[];
 for(var c of charges){
  var ref=String(c.competencia||'').slice(0,7),date=c.data_pagamento;
  if(!c.id||seen.has(c.id)||(date?isoMonth(date):ref)!==month)continue;
  var cents=Math.round(Number(c.valor_pago)*100);
  if(!Number.isSafeInteger(cents)||cents<=0)continue;
  seen.add(c.id);
  var contract=ct.get(c.contrato_id)||{},property=im.get(c.imovel_id||contract.imovel_id)||{};
  var tenantId=c.inquilino_id||contract.inquilino_id;
  var tenant=tn.get(tenantId)||{},ownerId=property.proprietario_id||null;
  var record=paid.get(c.id);
  var row={id:c.id,cents,ref,date,ownerId,record,competencia:c.competencia,due:c.vencimento,method:c.forma_pagamento,
   property:property.nome||property.endereco||'Imóvel não identificado',tenant:tenant.nome||'Inquilino não informado',
   owner:(ow.get(ownerId)||{}).nome||(ownerId?'Proprietário vinculado':'Sem proprietário vinculado')};
  row.conflict=!!record&&(record.data_pagamento!==date||record.competencia!==c.competencia||
   record.proprietario_id!==ownerId||Math.round(Number(record.valor_pago)*100)!==cents);
  var start=starts.get(tenantId)?.inicio;
  if(date&&start&&date<start)excluded.push({...row,start});
  else if(date)rows.push(row);
  else missing.push(row)
 }
 // Sinalizar estornos e mudanças de mês sem reapresentar a comissão para pagamento.
 for(var item of records){
  if(isoMonth(item.data_pagamento)===month&&!rows.some(r=>r.id===item.id)){
   changed.push({ownerId:item.proprietario_id,record:item})
  }
 }
 rows.sort((a,b)=>b.date.localeCompare(a.date)||a.property.localeCompare(b.property,'pt-BR',{numeric:true}));
 return {rows,missing,changed,excluded}
}
function managementFeeTotals(rows){
 var received=rows.reduce((s,r)=>s+r.cents,0);
 return {received,fee:Math.round(received/20)}
}
var managementFeeState={month:null,owner:'all',identity:null},managementFeePageId=0;
async function managementFeePage(){
 var C=E('content');
 if(!C||!session||!session.user||!canViewManagementFee(currentRole,matosIsSuperAdmin))return;
 var uid=session.user.id,role=currentRole,superadmin=matosIsSuperAdmin,id=++managementFeePageId;
 if(managementFeeState.identity!==uid)managementFeeState={month:null,owner:'all',identity:uid};
 var todayLocal=rioBrancoDate();
 var k=managementFeeState.month||(todayLocal.slice(8)<='05'?feeShift(isoMonth(todayLocal),-1):isoMonth(todayLocal));
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(k))k=isoMonth();
 managementFeeState.month=k;
 function valid(){return !!(session&&session.user&&session.user.id===uid&&currentRole===role&&matosIsSuperAdmin===superadmin&&canViewManagementFee(currentRole,matosIsSuperAdmin)&&C.isConnected&&E('content')===C&&page==='Repasse à gestão'&&id===managementFeePageId)}
 function amount(cents){return money(cents/100)}
 function top(){
  return '<div class="simple-toolbar"><div><h2>Repasse à gestão</h2><p>Recebimentos de '+feePeriod(k)+' · pagamento à gestão '+feeWindow(k)+'.</p></div></div>'+
   '<div class="fee-months"><label class="management-fee-month">Mês do recebimento<input type="month" class="inp" id="managementFeeMonth" min="1900-01" max="9999-11" value="'+k+'"></label>'+
   '<label class="management-fee-month">Mês do repasse<input type="month" class="inp" id="managementFeePayoutMonth" min="1900-02" max="9999-12" value="'+feeShift(k,1)+'"></label></div>'
 }
 function bindMonth(){
  function change(input,delta){
   if(!input.value||!input.validity.valid){input.value=feeShift(k,-delta);return}
   managementFeeState.month=feeShift(input.value,delta);
   managementFeePage()
  }
  E('managementFeeMonth').onchange=function(){change(this,0)};
  E('managementFeePayoutMonth').onchange=function(){change(this,-1)}
 }
 C.innerHTML='<div class="management-fee">'+top()+'<div class="panel" role="status">Consultando os recebimentos...</div></div>';
 bindMonth();
 async function list(table,fields,filter){
  var all=[],limit=200;
  for(var offset=0;;offset+=limit){
   if(!valid())throw new Error('Consulta interrompida.');
   var batch=await request('/rest/v1/'+table+'?select='+fields+(filter||'')+'&order=id.asc&limit='+limit+'&offset='+offset,{headers:authHeaders(session.access_token)});
   if(!Array.isArray(batch))throw new Error('Resposta inválida ao consultar '+table+'.');
   all=all.concat(batch);if(batch.length<limit)return all
  }
 }
 var ledger='repasse_gestao_itens',admin=role==='admin';
 try{
  var start=monthStart(k),end=new Date(Date.UTC(Number(k.slice(0,4)),Number(k.slice(5)),0)).toISOString().slice(0,10);
  var data=await Promise.all([
   list('cobrancas','id,competencia,vencimento,valor_pago,data_pagamento,forma_pagamento,imovel_id,inquilino_id,contrato_id',
    '&valor_pago=gt.0&or=(and(data_pagamento.gte.'+start+',data_pagamento.lte.'+end+'),and(data_pagamento.is.null,competencia.gte.'+start+',competencia.lte.'+end+'))'),
   list('imoveis','id,nome,endereco,proprietario_id'),
   list('contratos','id,imovel_id,inquilino_id'),
   list('inquilinos','id,nome'),
   list('proprietarios','id,nome'),
   list(ledger,'id,registro,proprietario_id,competencia,valor_pago,data_pagamento,data_repasse'),
   list('repasse_gestao_inicio','id,inicio')
  ]);
  if(!valid())return;
  var {rows,missing,changed,excluded}=managementFeeRows(...data.slice(0,5),k,data[5],data[6]);
  var owners=new Map(data[4].map(o=>[o.id,o.nome]));
  for(var r of rows.concat(missing,changed,excluded)){
   if(!owners.has(r.ownerId||'unlinked'))owners.set(r.ownerId||'unlinked',r.owner||'Cadastro anterior')
  }
  if(managementFeeState.owner!=='all'&&!owners.has(managementFeeState.owner))managementFeeState.owner='all';
  function confirmFee(items,undo){
   if(!valid()||!admin||!items.length)return;
   var d=document.createElement('dialog'),today=rioBrancoDate(),min=undo?'':items.map(x=>x.date).sort().pop();
   d.className='fee-dialog';
   var title=undo?'Desfazer confirmação':'Registrar repasse recebido';
   d.setAttribute('aria-label',title);
   d.innerHTML='<form><h3>'+title+'</h3><p>Aluguéis recebidos em '+feePeriod(k)+' · '+items.length+' recebimento(s)</p><p>Repasse '+feeWindow(k)+'</p>'+
    (undo?'<p>O registro de '+dateBR(items[0].record.data_repasse)+' será removido. O pagamento do inquilino será preservado.</p>':
     '<strong>'+amount(managementFeeTotals(items).fee)+'</strong><p>Confirme apenas se a gestão já recebeu a comissão. Esta ação não transfere dinheiro.</p>'+
     '<label>Data do repasse<input class="inp" name="paidOn" required type="date" min="'+min+'" max="'+today+'" value="'+today+'"></label>')+
    '<div role="alert"></div><footer><button class="btn secondary" type="button">Cancelar</button><button class="btn primary" type="submit">'+(undo?'Desfazer':'Confirmar')+'</button></footer></form>';
   C.append(d);
   d.onclose=()=>d.remove();
   d.querySelector('button').onclick=()=>d.close();
   d.querySelector('form').onsubmit=async function(e){
    e.preventDefault();
    if(!valid())return;
    var submit=d.querySelector('[type=submit]');
    if(submit.disabled)return;
    submit.disabled=true;
    var opts={method:undo?'DELETE':'POST',headers:authHeaders(session.access_token)};
    var path='/rest/v1/'+ledger;
    if(undo)path+='?id=eq.'+encodeURIComponent(items[0].record.id)+'&registro=eq.'+encodeURIComponent(items[0].record.registro);
    else opts.body=JSON.stringify(items.map(x=>({id:x.id,proprietario_id:x.ownerId,competencia:x.competencia,
      data_pagamento:x.date,valor_pago:x.cents/100,data_repasse:this.elements.paidOn.value})));
    try{
     await request(path,opts);
     d.close();
     if(valid())managementFeePage()
    }catch(error){
     d.querySelector('[role=alert]').textContent='Não foi possível confirmar. Atualize a tela e confira os valores antes de tentar novamente.';
     submit.disabled=false
    }
   };
   d.showModal()
  }
  function render(){
   if(!valid())return;
   var selected=role==='proprietario'?'all':managementFeeState.owner;
   var matches=r=>selected==='all'||(r.ownerId||'unlinked')===selected;
   var visible=rows.filter(matches),undated=missing.filter(matches),removed=changed.filter(matches);
   var totals=managementFeeTotals(visible),pending=visible.filter(r=>!r.record);
   var outside=excluded.filter(matches),outsideCents=managementFeeTotals(outside).received;
   var breakdown=outside.length?'<details class="notice management-fee-excluded"><summary>Fora do cálculo · '+outside.length+' recebimento(s) · '+amount(outsideCents)+'</summary>'+
    '<p>Os aluguéis foram recebidos antes do início da comissão e permanecem no Financeiro.</p>'+
    outside.map(r=>'<p><strong>'+esc(r.tenant)+'</strong> · '+esc(r.property)+'<br>'+amount(r.cents)+' em '+dateBR(r.date)+' · comissão a partir de '+dateBR(r.start)+'</p>').join('')+
    '<p>Total recebido '+amount(totals.received+outsideCents)+' − '+amount(outsideCents)+' = <strong>'+amount(totals.received)+' na base dos 5%</strong></p></details>':'';
   var actions=[];
   function action(label,items,undo,primary){
    if(!admin||!items.length)return '';
    if(!undo&&items.some(r=>r.date>rioBrancoDate()||!r.ref))return '<span>Confira a data e a referência</span>';
    var n=actions.push(()=>confirmFee(items,undo))-1;
    return '<button type="button" class="'+(primary?'btn primary':'fee-link')+'" data-fee-action="'+n+'">'+label+'</button>'
   }
   var filter=role==='proprietario'?'':'<label class="management-fee-owner">Proprietário<select class="inp" id="managementFeeOwner"><option value="all">Todos os proprietários</option>'+
    Array.from(owners).sort((a,b)=>String(a[1]).localeCompare(String(b[1]),'pt-BR')).map(o=>'<option value="'+esc(o[0])+'">'+esc(o[1])+'</option>').join('')+'</select></label>';
   var cards='<div class="management-fee-cards">'+
    '<div class="simple-card"><span>Base dos 5%</span><b id="managementFeeReceived">'+amount(totals.received)+'</b><small>'+visible.length+' recebimento(s) incluído(s)</small></div>'+
    '<div class="simple-card positive"><span>Repasse calculado · 5%</span><b id="managementFeeDue">'+amount(totals.fee)+'</b><small>Pagamento '+feeWindow(k)+'</small></div>'+
    '<div class="simple-card"><span>Sem confirmação de repasse</span><b id="managementFeePending">'+amount(managementFeeTotals(pending).fee)+'</b><small>'+pending.length+' de '+visible.length+' recebimentos</small></div></div>';
   function group(label,items){
    if(!items.length)return '';
    var sum=managementFeeTotals(items);
    return '<section class="fee-group panel"><header><h3>'+label+' ('+items.length+')</h3><span>'+amount(sum.received)+' recebidos · <strong>'+amount(sum.fee)+' de repasse</strong></span></header>'+
     items.map(r=>{
      var status=r.conflict?'Revisar confirmação':r.record?'Repassado em '+dateBR(r.record.data_repasse):'Sem confirmação';
      return '<article class="fee-row"><div><strong>'+esc(r.tenant)+'</strong><small>'+esc(r.property)+'</small><small>'+esc(r.owner)+'</small></div>'+
       '<div><strong>Aluguel de '+feePeriod(r.ref)+'</strong><small>Recebido em '+dateBR(r.date)+(r.method?' · '+esc((PAY_METHODS.find(m=>m[0]===r.method)||['',r.method])[1]):'')+'</small><small>Vencimento em '+dateBR(r.due)+'</small></div>'+
       '<div class="fee-value"><strong>'+amount(r.cents)+'</strong><small>5% · '+amount(Math.round(r.cents/20))+'</small></div>'+
       '<div class="fee-state"><span class="'+(r.conflict?'fee-warning':r.record?'fee-paid':'')+'">'+status+'</span>'+
       action(r.record?'Desfazer confirmação':'Confirmar repasse',[r],!!r.record)+'</div></article>'
     }).join('')+'</section>'
   }
   var alerts=undated.length?'<details class="notice"><summary>'+undated.length+' sem data de pagamento · fora do cálculo</summary><p>Confira a data em Pagamentos para incluir estes aluguéis no mês correto.</p>'+
    undated.map(r=>'<p>'+esc(r.tenant)+' · '+esc(r.property)+' · '+amount(r.cents)+'</p>').join('')+'</details>':'';
   if(removed.length||visible.some(r=>r.conflict)){
    alerts+='<div class="notice err">Há pagamentos alterados ou estornados após a confirmação. Confira o repasse original antes de fazer ajustes.'+
     removed.concat(visible.filter(r=>r.conflict)).map(r=>'<p>Aluguel de '+feePeriod(isoMonth(r.record.competencia))+' · '+money(r.record.valor_pago)+' em '+dateBR(r.record.data_pagamento)+' · repasse em '+dateBR(r.record.data_repasse)+' '+action('Desfazer confirmação',[r],true)+'</p>').join('')+'</div>'
   }
   var groups=group('Meses anteriores',visible.filter(r=>r.ref&&r.ref<k))+
    group('Do próprio mês',visible.filter(r=>r.ref===k))+group('Antecipados',visible.filter(r=>r.ref>k))+group('Sem referência',visible.filter(r=>!r.ref));
   C.innerHTML='<div class="management-fee">'+top()+filter+cards+breakdown+alerts+
    '<div class="fee-bar"><p><strong id="feeScheduleStatus">'+(pending.length?feeScheduleStatus(k,todayLocal):visible.length?'Sem novas confirmações pendentes':'Sem recebimentos')+'</strong><br>Confirme somente o que a gestão já recebeu. A tela não realiza transferências.</p>'+
    action('Confirmar todos sem registro',pending,false,true)+'</div>'+
    (groups||'<div class="panel">Nenhum aluguel com comissão em '+feePeriod(k)+' para esta seleção.</div>')+
    '<p class="muted">A base é o valor recebido em Pagamentos, inclusive parcial. IPTU e despesas de outras telas ficam de fora. Os 5% são arredondados sobre o total da seleção.</p></div>';
   bindMonth();
   C.querySelectorAll('[data-fee-action]').forEach(b=>b.onclick=actions[b.dataset.feeAction]);
   if(E('managementFeeOwner')){E('managementFeeOwner').value=selected;E('managementFeeOwner').onchange=function(){managementFeeState.owner=this.value;render()}}
  }
  render()
 }catch(error){
  if(!valid())return;
  C.innerHTML='<div class="management-fee">'+top()+'<div class="notice err">Não foi possível consultar o repasse. '+esc(error.message)+'</div><button type="button" id="managementFeeRetry" class="btn secondary">Tentar novamente</button></div>';
  bindMonth();E('managementFeeRetry').onclick=managementFeePage
 }
}
// Guarda o carregador original e direciona as novas telas sem apagar funções legadas.
var originalLoad=window.load||load;
load=async function(){
 var C=E('content');if(!C)return;
 try{
  if(isMatosSectionPaused(page)){page='Dashboard';return shell()}
  if(settingsActive&&page===settingsActive&&matosIsSuperAdmin)return renderSettingsSection();
  if(page==='Dashboard')return simpleDash();
  if(page==='Cadastros'&&(currentRole==='admin'||currentRole==='proprietario_consulta'))return cadastrosPage();
  if(page==='Contratos'&&(currentRole==='admin'||currentRole==='proprietario_consulta'))return contractsPage();
  if(page==='Pagamentos')return paymentsPage();
  if(page==='Chamados')return callsPage();
  if(page==='Relatórios')return simpleReports();
  if(page==='Repasse à gestão'){if(!canViewManagementFee(currentRole,matosIsSuperAdmin)){page='Dashboard';return shell()}return managementFeePage()}
  if(page==='Configurações'&&matosIsSuperAdmin)return settingsHub();
  return originalLoad.apply(this,arguments)
 }catch(e){C.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'}
};window.load=load;
// Ao sair desta área pelo menu lateral ou por um atalho, descarte o contexto.
// Dentro da área, o carregador acima mantém o formulário vivo ao salvar ou excluir.
var settingsPreviousShell=window.shell||shell;
shell=function(){settingsActive=null;settingsRenderId++;return settingsPreviousShell.apply(this,arguments)};
window.shell=shell;
// Define os ícones usados no menu lateral simplificado.
// Expõe o agrupamento por endereço para outras telas (ex.: Gastos) usarem o mesmo critério.
window.MatosLocation={key:locationKey,label:locationLabel,category:unitCategory};
var oldIcon=window.navIcon||navIcon;navIcon=function(x){var m={'Dashboard':'⌂','Cadastros':'＋','Contratos':'▤','Pagamentos':'$','IPTU':'⌑','Chamados':'◇','Relatórios':'▥','Repasse à gestão':'$','Acessos':'♙','Configurações':'⚙'};return m[x]||oldIcon(x)};window.navIcon=navIcon;
})();
