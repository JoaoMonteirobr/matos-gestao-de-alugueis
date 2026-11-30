(function(){
'use strict';
var ROUTE_KEY='matos_current_page';
var ACTIVITY_KEY='matos_session_activity_v2';
var SESSION_LIMIT_MS=30*60*1000,GRACE_MS=60*1000;
var lastActivity=0,warning=null,focusBeforeWarning=null,expiring=false,refreshPending=null;
var LOGOUT_NOTICE_KEY='matos_logout_notice';
var INACTIVITY_NOTICE='Sua sessão foi encerrada por inatividade. Entre novamente para continuar.';
var bellPoll=null,timerTick=null,documentBound=false,bellRefreshGeneration=0;
function routeFromUrl(){try{return new URLSearchParams(location.search).get('pagina')||''}catch(e){return ''}}
function storedPage(){try{return sessionStorage.getItem(ROUTE_KEY)||''}catch(e){return ''}}
function rememberPage(){try{if(!expiring&&session&&page)sessionStorage.setItem(ROUTE_KEY,page)}catch(e){}}
var incoming=routeFromUrl();if(incoming){page=incoming;try{sessionStorage.setItem(ROUTE_KEY,incoming);history.replaceState(null,'',location.pathname+location.hash)}catch(e){}}else{var saved=storedPage();if(saved)page=saved}
function categoryLabel(t){var m={login:'Login',cobranca_atrasada:'Aluguel em atraso',cobranca_vencendo:'Conta a vencer',contrato_vencendo:'Contrato a vencer',contrato_vencido:'Contrato vencido',documento_vencendo:'Documento a vencer'};return m[t]||'Alerta'}
function bellMarkup(){return '<div class="notify-wrap" id="notify_wrap"><button class="notify-bell" id="notify_bell" type="button" aria-label="Notificações" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path><path d="M10 21h4"></path></svg><span class="notify-count" id="notify_count" hidden>0</span></button><div class="notify-panel" id="notify_panel" hidden><div class="notify-head"><strong>Notificações</strong><button type="button" id="notify_all">Ver todas</button></div><div class="notify-list" id="notify_list"><div class="notify-empty">Carregando notificações...</div></div><div class="notify-footer" id="notify_config_footer"><button type="button" id="notify_push">Configurar notificações no celular</button></div></div></div>'}
function timerMarkup(){return '<div class="session-timer'+(currentRole==='admin'||matosIsSuperAdmin?' session-timer-admin':'')+'" id="session_timer" title="Tempo até o aviso de inatividade"><span class="session-timer-icon"></span><div><small>Inatividade</small><strong id="session_clock">30:00</strong></div></div>'}
function openAlerts(){page='Alertas';rememberPage();shell()}
function openPushSettings(){window.matosScrollToPush=true;openAlerts()}
window.openAlertCenter=openAlerts;
window.openMatosPushSettings=openPushSettings;
function renderBellRows(data,total){var list=E('notify_list'),count=E('notify_count');if(!list||!count)return;var arr=data||[],n=Math.max(0,Number(total)||0);count.textContent=String(n>99?'99+':n);count.hidden=n===0;if(!arr.length){list.innerHTML='<div class="notify-empty">Nenhuma notificação pendente.</div>';return}list.innerHTML=arr.slice(0,8).map(function(a){var cls=a.prioridade==='urgente'?'urgent':(a.prioridade==='alta'?'high':'');return '<button type="button" class="notify-item" data-alert-open="1"><div class="notify-item-top"><span class="notify-dot '+cls+'"></span><span class="notify-category">'+esc(categoryLabel(a.tipo))+'</span></div><div class="notify-title">'+esc(a.titulo||'Alerta')+'</div><div class="notify-message">'+esc(a.mensagem||'')+'</div></button>'}).join('')}
async function refreshBell(){if(!session||!session.access_token)return;var generation=++bellRefreshGeneration,userId=session.user&&session.user.id;try{if(matosIsSuperAdmin)await request('/rest/v1/rpc/gerar_alertas_operacionais',{method:'POST',headers:authHeaders(session.access_token),body:'{}'})}catch(e){}try{var data=await request('/rest/v1/rpc/matos_notificacoes_inbox',{method:'POST',headers:authHeaders(session.access_token),body:'{}'});if(generation!==bellRefreshGeneration||!session||session.user.id!==userId)return;renderBellRows(data&&data.items||[],data&&data.total||0)}catch(e){if(generation!==bellRefreshGeneration||!session||session.user.id!==userId)return;renderBellRows([],0);var list=E('notify_list');if(list)list.innerHTML='<div class="notify-empty">Não foi possível atualizar as notificações. Tente novamente.</div>'}}
window.refreshMatosBell=refreshBell;
function toggleBell(){var p=E('notify_panel'),b=E('notify_bell');if(!p||!b)return;var opening=p.hidden;p.hidden=!opening;b.setAttribute('aria-expanded',opening?'true':'false');if(opening)refreshBell()}
function bindBell(){var b=E('notify_bell'),all=E('notify_all'),push=E('notify_push'),list=E('notify_list');if(b)b.onclick=function(ev){ev.stopPropagation();toggleBell()};if(all)all.onclick=openAlerts;if(push)push.onclick=openPushSettings;if(list)list.onclick=function(ev){var t=ev.target.closest('[data-alert-open]');if(t)openAlerts()};if(!documentBound){document.addEventListener('click',function(ev){var w=E('notify_wrap'),p=E('notify_panel'),b=E('notify_bell');if(w&&p&&!p.hidden&&!w.contains(ev.target)){p.hidden=true;if(b)b.setAttribute('aria-expanded','false')}});documentBound=true}}
function injectHeaderTools(){var bar=document.querySelector('.appbar');if(!bar)return;var tools=bar.querySelector('.appbar-tools');if(!tools){tools=document.createElement('div');tools.className='appbar-tools';var user=bar.querySelector('.user');bar.insertBefore(tools,user||null)}if(bellPoll){clearInterval(bellPoll);bellPoll=null}tools.innerHTML=bellMarkup()+timerMarkup();var footer=E('notify_config_footer');if(footer)footer.hidden=!matosIsSuperAdmin;bindBell();refreshBell();bellPoll=setInterval(refreshBell,30000);startSessionTimer()}
function readActivity(){
  try{var value=Number(localStorage.getItem(ACTIVITY_KEY)||0);if(value>0&&Number.isFinite(value))lastActivity=value}catch(e){}
  return lastActivity
}
function recordActivity(now){
  lastActivity=now;
  try{localStorage.setItem(ACTIVITY_KEY,String(now))}catch(e){}
}
function initialActivity(){
  if(readActivity())return lastActivity;
  var previous=0;
  try{previous=Number(sessionStorage.getItem('matos_last_activity')||0)}catch(e){}
  recordActivity(previous>0&&previous<=Date.now()?previous:Date.now());
  try{localStorage.removeItem('matos_session_started_at');sessionStorage.removeItem('matos_last_activity')}catch(e){}
  return lastActivity
}
function clearActivity(){
  lastActivity=0;
  try{localStorage.removeItem(ACTIVITY_KEY);localStorage.removeItem('matos_session_started_at');sessionStorage.removeItem('matos_last_activity')}catch(e){}
}
function formatRemaining(ms){var sec=Math.max(0,Math.ceil(ms/1000)),m=Math.floor(sec/60),s=sec%60;return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')}
function closeWarning(restoreFocus){
  if(!warning)return;
  warning.close();warning.remove();warning=null;
  if(restoreFocus&&focusBeforeWarning&&focusBeforeWarning.isConnected)focusBeforeWarning.focus();
  focusBeforeWarning=null
}
function showWarning(){
  if(warning)return;
  focusBeforeWarning=document.activeElement;
  warning=document.createElement('dialog');
  warning.id='matos_session_warning';warning.className='matos-session-warning';
  warning.setAttribute('aria-labelledby','matos_session_warning_title');
  warning.setAttribute('aria-describedby','matos_session_warning_text');
  warning.innerHTML='<div class="matos-session-warning-body"><span class="matos-session-warning-kicker">SEGURANÇA DA SESSÃO</span><h2 id="matos_session_warning_title">Ainda está aí?</h2><p id="matos_session_warning_text">Não detectamos atividade nos últimos 30 minutos. Confirme que deseja continuar conectado. Caso contrário, o sistema encerrará sua sessão automaticamente.</p><div class="matos-session-warning-time" id="matos_session_warning_clock" aria-label="Tempo restante">01:00</div><button type="button" class="btn primary" id="matos_session_continue">Sim, continuar conectado</button><button type="button" class="btn" id="matos_session_exit">Sair agora</button></div>';
  warning.addEventListener('cancel',function(ev){ev.preventDefault()});
  document.body.appendChild(warning);
  E('matos_session_continue').onclick=function(){
    if(!session||!session.access_token)return;
    var now=Date.now(),elapsed=now-initialActivity();
    if(elapsed>=SESSION_LIMIT_MS+GRACE_MS){expireSession();return}
    recordActivity(now);closeWarning(true);updateSessionClock()
  };
  E('matos_session_exit').onclick=function(){endSession('')};
  warning.showModal();E('matos_session_continue').focus()
}
function stopSessionTimer(){
  if(timerTick){clearInterval(timerTick);timerTick=null}
  if(bellPoll){clearInterval(bellPoll);bellPoll=null}
  bellRefreshGeneration++;closeWarning(false)
}
function setLogoutNotice(message){
  try{sessionStorage.setItem(LOGOUT_NOTICE_KEY,message||'Sessão encerrada. Entre novamente para continuar.');sessionStorage.removeItem(ROUTE_KEY)}catch(e){}
}
function endSession(message,external){
  if(expiring)return;
  expiring=true;
  stopSessionTimer();
  var token=session&&session.access_token;
  if(window.MatosGlobalSearch)window.MatosGlobalSearch.close();
  try{saveSession(null)}catch(e){try{localStorage.removeItem('matos_session')}catch(_){}}
  clearActivity();
  session=null;currentRole='visitante';currentProfile=null;matosIsSuperAdmin=false;cache={};page='Dashboard';
  setLogoutNotice(message);
  // Revogue apenas a sessão deste navegador, sem bloquear a saída local.
  if(token&&!external){
    try{fetch(SUPA_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:authHeaders(token),keepalive:true}).catch(function(){})}catch(e){}
  }
  // A navegação destrói as operações antigas do painel, inclusive requisições pendentes.
  APP.innerHTML='<div class="boot"><div class="bootbox"><strong>Encerrando sessão...</strong></div></div>';
  try{history.replaceState(null,'',location.pathname)}catch(e){}
  location.reload()
}
function expireSession(){endSession(INACTIVITY_NOTICE)}
window.MatosSession={logout:endSession,isEnding:function(){return expiring}};
function storedSession(){
  try{return JSON.parse(localStorage.getItem('matos_session')||'null')}catch(e){return null}
}
function needsRefresh(s){
  return !!(s&&s.refresh_token&&Number(s.expires_at)>0&&Number(s.expires_at)*1000-Date.now()<=120000)
}
async function refreshSavedSession(candidate){
  if(!needsRefresh(candidate))return candidate;
  async function refresh(){
    var current=storedSession();
    if(!current||!current.access_token||expiring)return null;
    if(candidate.user&&current.user&&candidate.user.id!==current.user.id)return null;
    if(Date.now()-initialActivity()>=SESSION_LIMIT_MS+GRACE_MS)return null;
    if(!needsRefresh(current))return current;
    var response=await fetch(SUPA_URL+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:authHeaders(),body:JSON.stringify({refresh_token:current.refresh_token})});
    var data=await response.json();
    if(!response.ok||!data.access_token||!data.refresh_token){
      var error=new Error('Não foi possível renovar a autenticação.');
      error.status=response.status;throw error
    }
    var latest=storedSession();
    if(expiring||!latest||latest.refresh_token!==current.refresh_token)return latest||null;
    if(Date.now()-initialActivity()>=SESSION_LIMIT_MS+GRACE_MS)return null;
    var next=Object.assign({},current,data,{user:data.user||current.user,expires_at:data.expires_at||Math.floor(Date.now()/1000)+Number(data.expires_in||3600)});
    localStorage.setItem('matos_session',JSON.stringify(next));
    return next
  }
  if(navigator.locks&&navigator.locks.request)return navigator.locks.request('matos-auth-refresh',refresh);
  return refresh()
}
function maintainAuthentication(){
  if(expiring||refreshPending||!needsRefresh(session))return;
  var current=session;
  refreshPending=refreshSavedSession(current).then(function(next){
    if(!expiring&&next&&session&&session.user&&next.user&&session.user.id===next.user.id)session=next
  }).catch(function(error){
    if(expiring||!session||session.access_token!==current.access_token)return;
    // A renovação não altera a contagem de inatividade. Falha de rede não encerra a sessão.
    if((error.status===400||error.status===401||error.status===403)&&Number(current.expires_at)*1000<=Date.now()){
      endSession('Sua autenticação não é mais válida. Entre novamente para continuar.')
    }
  }).finally(function(){refreshPending=null})
}
function updateSessionClock(){
  if(expiring||!session||!session.access_token){stopSessionTimer();return}
  var now=Date.now(),elapsed=now-initialActivity(),remain=SESSION_LIMIT_MS-elapsed;
  if(elapsed>=SESSION_LIMIT_MS+GRACE_MS){expireSession();return}
  maintainAuthentication();
  var clock=E('session_clock'),box=E('session_timer');
  if(clock)clock.textContent=formatRemaining(remain>0?remain:remain+GRACE_MS);
  if(box){box.classList.toggle('warning',remain>0&&remain<=2*60*1000);box.classList.toggle('danger',remain<=0)}
  if(remain<=0){
    showWarning();var countdown=E('matos_session_warning_clock');
    if(countdown)countdown.textContent=formatRemaining(remain+GRACE_MS)
  }else closeWarning(true)
}
function startSessionTimer(){
  initialActivity();
  if(!timerTick)timerTick=setInterval(updateSessionClock,1000);
  updateSessionClock()
}
function touch(ev){
  if(!session||!session.access_token||!ev.isTrusted||warning)return;
  var now=Date.now();
  if(now-initialActivity()>=SESSION_LIMIT_MS){updateSessionClock();return}
  // Persist every accepted interaction so other tabs and reloads share the deadline.
  recordActivity(now);updateSessionClock()
}
['pointerdown','keydown','input','wheel'].forEach(function(ev){document.addEventListener(ev,touch,{capture:true,passive:true})});
window.addEventListener('focus',updateSessionClock);
document.addEventListener('visibilitychange',function(){if(!document.hidden)updateSessionClock()});
window.addEventListener('storage',function(ev){
  if(ev.key===ACTIVITY_KEY&&session&&session.access_token&&ev.newValue){updateSessionClock()}
  if(ev.key==='matos_session'&&session&&!expiring){
    var latest=storedSession();
    if(!latest){endSession('Sessão encerrada em outra aba. Entre novamente para continuar.',true);return}
    if(latest.user&&session.user&&latest.user.id===session.user.id)session=latest
  }
});
var originalRestoreSession=restoreSession;
restoreSession=async function(){
  if(!storedSession()){clearActivity();return null}
  var last=initialActivity();
  if(Date.now()-last>=SESSION_LIMIT_MS+GRACE_MS){clearActivity();originalSaveSession(null);setLogoutNotice(INACTIVITY_NOTICE);return null}
  try{var candidate=storedSession();if(needsRefresh(candidate))await refreshSavedSession(candidate)}catch(e){}
  if(!storedSession())return null;
  var restored=await originalRestoreSession();
  if(!restored)clearActivity();
  return restored
};window.restoreSession=restoreSession;
var originalSaveSession=saveSession;
saveSession=function(s){
  if(s&&s.access_token){
    var previous=storedSession();
    if(!previous||!previous.user||!s.user||previous.user.id!==s.user.id||!readActivity())recordActivity(Date.now())
  }else{stopSessionTimer();clearActivity()}
  return originalSaveSession(s)
};window.saveSession=saveSession;
var originalShell=shell;shell=function(){if(expiring||!session||!session.access_token)return;originalShell();rememberPage();Array.prototype.forEach.call(document.querySelectorAll('[data-page]'),function(b){b.addEventListener('click',function(){var p=b.getAttribute('data-page');if(p){page=p;rememberPage()}})});injectHeaderTools()};window.shell=shell;
var originalGoQuick=window.goQuick;window.goQuick=function(p){page=p;rememberPage();return originalGoQuick(p)};
window.addEventListener('beforeunload',rememberPage);
})();