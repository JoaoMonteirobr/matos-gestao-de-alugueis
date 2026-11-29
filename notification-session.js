(function(){
'use strict';
var ROUTE_KEY='matos_current_page';
var SESSION_ACTIVITY_KEY='matos_session_activity_at';
var SESSION_LIMIT_MS=30*60*1000;
var SESSION_GRACE_MS=60*1000;
var lastActivity=0,warningDialog=null,warningFocus=null,activityBound=false,sessionExpiring=false;
var bellPoll=null,timerTick=null,documentBound=false,bellRefreshGeneration=0;
function routeFromUrl(){try{return new URLSearchParams(location.search).get('pagina')||''}catch(e){return ''}}
function storedPage(){try{return sessionStorage.getItem(ROUTE_KEY)||''}catch(e){return ''}}
function rememberPage(){try{if(page)sessionStorage.setItem(ROUTE_KEY,page)}catch(e){}}
var incoming=routeFromUrl();if(incoming){page=incoming;try{sessionStorage.setItem(ROUTE_KEY,incoming);history.replaceState(null,'',location.pathname+location.hash)}catch(e){}}else{var saved=storedPage();if(saved)page=saved}
function categoryLabel(t){var m={login:'Login',cobranca_atrasada:'Aluguel em atraso',cobranca_vencendo:'Conta a vencer',contrato_vencendo:'Contrato a vencer',contrato_vencido:'Contrato vencido',documento_vencendo:'Documento a vencer'};return m[t]||'Alerta'}
function bellMarkup(){return '<div class="notify-wrap" id="notify_wrap"><button class="notify-bell" id="notify_bell" type="button" aria-label="Notificações" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path><path d="M10 21h4"></path></svg><span class="notify-count" id="notify_count" hidden>0</span></button><div class="notify-panel" id="notify_panel" hidden><div class="notify-head"><strong>Notificações</strong><button type="button" id="notify_all">Ver todas</button></div><div class="notify-list" id="notify_list"><div class="notify-empty">Carregando notificações...</div></div><div class="notify-footer" id="notify_config_footer"><button type="button" id="notify_push">Configurar notificações no celular</button></div></div></div>'}
function timerMarkup(){return '<div class="session-timer" id="session_timer" title="Tempo restante até o aviso de inatividade"><span class="session-timer-icon"></span><div><small>Inatividade</small><strong id="session_clock">30:00</strong></div></div>'}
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
// A data absoluta evita reiniciar o prazo ao trocar de tela ou suspender uma aba.
function activityTime(){
 var stored=0;try{stored=Number(localStorage.getItem(SESSION_ACTIVITY_KEY)||0)}catch(e){}
 var now=Date.now();if(Number.isFinite(stored)&&stored>0&&stored<=now)lastActivity=Math.max(lastActivity,stored);
 if(!lastActivity||lastActivity>now)recordActivity(now);
 return lastActivity
}
function recordActivity(now){
 lastActivity=now;
 try{localStorage.setItem(SESSION_ACTIVITY_KEY,String(now))}catch(e){}
}
function formatRemaining(ms){var sec=Math.max(0,Math.ceil(ms/1000)),m=Math.floor(sec/60),s=sec%60;return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')}
function closeWarning(restoreFocus){
 var dialog=warningDialog,previous=warningFocus;warningDialog=null;warningFocus=null;
 if(dialog){if(typeof dialog.close==='function'&&dialog.open)dialog.close();dialog.remove()}
 if(restoreFocus&&previous&&previous.isConnected&&typeof previous.focus==='function')previous.focus()
}
function stopSessionTimer(){
 if(timerTick){clearInterval(timerTick);timerTick=null}
 if(bellPoll){clearInterval(bellPoll);bellPoll=null}
 bellRefreshGeneration++;closeWarning(false)
}
function expireSession(){
 if(sessionExpiring||!session)return;sessionExpiring=true;
 stopSessionTimer();saveSession(null);session=null;currentRole='visitante';currentProfile=null;matosIsSuperAdmin=false;cache={};render();
 var m=E('msg');if(m)m.innerHTML='<div class="notice">Sua sessão foi encerrada por inatividade. Entre novamente para continuar.</div>'
}
function showSessionWarning(){
 if(warningDialog&&warningDialog.isConnected)return;
 warningFocus=document.activeElement;
 var dialog=document.createElement('dialog');
 dialog.id='session_warning';dialog.className='session-warning-dialog';
 dialog.setAttribute('aria-labelledby','session_warning_title');dialog.setAttribute('aria-describedby','session_warning_description');
 dialog.innerHTML='<div class="session-warning-content"><span class="session-warning-eyebrow">Segurança da sessão</span><h2 id="session_warning_title">Ainda tem alguém aí?</h2><p id="session_warning_description">Você está há 30 minutos sem atividade. Deseja continuar conectado?</p><div class="session-warning-time"><span>Encerramento automático em</span><strong id="session_warning_count" role="timer" aria-label="Tempo para encerramento">01:00</strong></div><p class="session-warning-note">Se não responder, você sairá do sistema. Alterações não salvas podem ser perdidas.</p><div class="session-warning-actions"><button type="button" id="session_warning_exit" class="btn secondary">Sair agora</button><button type="button" id="session_warning_continue" class="btn primary">Sim, continuar conectado</button></div></div>';
 document.body.appendChild(dialog);warningDialog=dialog;
 dialog.addEventListener('cancel',function(e){e.preventDefault()});
 E('session_warning_exit').onclick=expireSession;
 E('session_warning_continue').onclick=function(){
  if(!session||sessionExpiring)return;
  var now=Date.now();if(now>=activityTime()+SESSION_LIMIT_MS+SESSION_GRACE_MS){expireSession();return}
  recordActivity(now);closeWarning(true);updateSessionClock()
 };
 if(typeof dialog.showModal==='function'){dialog.showModal()}else{dialog.setAttribute('open','')}
 E('session_warning_continue').focus()
}
function updateSessionClock(){
 if(!session||!session.access_token){stopSessionTimer();return}
 var remain=SESSION_LIMIT_MS-(Date.now()-activityTime()),clock=E('session_clock'),box=E('session_timer');
 if(remain<=-SESSION_GRACE_MS){expireSession();return}
 if(remain<=0){
  showSessionWarning();var countdown=E('session_warning_count');
  if(countdown)countdown.textContent=formatRemaining(SESSION_GRACE_MS+remain)
 }else if(warningDialog){closeWarning(true)}
 if(clock)clock.textContent=formatRemaining(remain>0?remain:SESSION_GRACE_MS+remain);
 if(box){box.classList.toggle('warning',remain<=120000&&remain>0);box.classList.toggle('danger',remain<=0)}
}
function handleActivity(event){
 if(!session||!session.access_token||sessionExpiring||!event.isTrusted)return;
 if(document.visibilityState==='hidden')return;
 var now=Date.now(),elapsed=now-activityTime();
 // Durante o aviso só o botão Sim renova a sessão; inclusive em abas suspensas.
 if(elapsed>=SESSION_LIMIT_MS){updateSessionClock();return}
 if(elapsed>=1000){recordActivity(now);updateSessionClock()}
}
function bindActivity(){
 if(activityBound)return;activityBound=true;
 ['pointerdown','pointermove','keydown','touchstart','wheel','input'].forEach(function(type){document.addEventListener(type,handleActivity,{capture:true,passive:true})});
 document.addEventListener('visibilitychange',updateSessionClock);
 window.addEventListener('focus',updateSessionClock);
 window.addEventListener('storage',function(event){
  if(!session||!session.access_token)return;
  if(event.key==='matos_session'&&!event.newValue){expireSession();return}
  if(event.key===SESSION_ACTIVITY_KEY&&event.newValue)updateSessionClock()
 })
}
function startSessionTimer(){
 if(!session||!session.access_token)return;
 activityTime();bindActivity();if(!timerTick)timerTick=setInterval(updateSessionClock,1000);updateSessionClock()
}
var originalSaveSession=saveSession;saveSession=function(s){
 if(s&&s.access_token){sessionExpiring=false;recordActivity(Date.now());closeWarning(false)}
 else{lastActivity=0;try{localStorage.removeItem(SESSION_ACTIVITY_KEY);localStorage.removeItem('matos_session_started_at');sessionStorage.removeItem('matos_last_activity')}catch(e){}stopSessionTimer()}
 return originalSaveSession(s)
};window.saveSession=saveSession;
var originalShell=shell;shell=function(){originalShell();rememberPage();Array.prototype.forEach.call(document.querySelectorAll('[data-page]'),function(b){b.addEventListener('click',function(){var p=b.getAttribute('data-page');if(p){page=p;rememberPage()}})});injectHeaderTools()};window.shell=shell;
var originalGoQuick=window.goQuick;window.goQuick=function(p){page=p;rememberPage();return originalGoQuick(p)};
window.addEventListener('beforeunload',rememberPage);
})();