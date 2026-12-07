(function(root){
function createDrivePanel(env) {
  "use strict";
  const scope="https://www.googleapis.com/auth/drive.file";
  const actions={status:"GET",start:"POST",verify:"POST",picker:"POST","picker-folders":"POST","audit-folders":"POST","receipt-preview":"POST","picker-receipts":"POST","receipt-check":"POST","archive-plan":"POST"};
  function identity(){
    const s=env.session();
    return s&&s.role==="admin"&&s.superadmin===true&&typeof s.id==="string"&&s.id&&typeof s.token==="string"&&s.token?s:null;
  }
  function same(s){const n=identity();return !!n&&!!s&&n.id===s.id&&n.token===s.token;}
  function safeAuthorization(raw){
    try{
      const u=new URL(raw);
      if(u.origin!=="https://accounts.google.com"||u.pathname!=="/o/oauth2/v2/auth"||u.username||u.password||u.hash)return null;
      const q=u.searchParams;
      const names=["client_id","redirect_uri","response_type","scope","access_type","state","code_challenge","code_challenge_method","include_granted_scopes"];
      if(names.some(n=>q.getAll(n).length!==1))return null;
      if(!q.get("client_id")?.endsWith(".apps.googleusercontent.com")||q.get("redirect_uri")!==env.base()+"/functions/v1/drive-oauth/callback"||
        q.get("response_type")!=="code"||q.get("scope")!==scope||q.get("access_type")!=="offline"||
        q.get("code_challenge_method")!=="S256"||!/^[A-Za-z0-9_-]{43}$/.test(q.get("state")||"")||
        !/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge")||"")||q.get("include_granted_scopes")!=="false")return null;
      return u.href;
    }catch{return null;}
  }
  async function call(action,s){
    if(!Object.hasOwn(actions,action)||!same(s))throw new Error("Acesso não autorizado.");
    const response=await env.fetch(env.base()+"/functions/v1/drive-oauth/"+action,{
      method:actions[action],headers:env.headers(s.token),cache:"no-store",credentials:"omit",redirect:"error"
    });
    if(!same(s))throw new Error("Sessão alterada.");
    if(response.status===503&&(action==="picker"||action==="picker-folders"||action==="picker-receipts"))throw new Error("Google Picker ainda não configurado.");
    if(!response.ok)throw new Error(response.status===403?"Acesso não autorizado ou origem não liberada.":response.status===503?"Configuração OAuth indisponível.":"Não foi possível consultar a integração.");
    const data=await response.json();
    if(!same(s)||!data||data.sync_enabled!==false)throw new Error("Resposta de segurança inválida.");
    return data;
  }
  async function mount(container){
    const s=identity();
    if(!s){container.textContent="Área indisponível.";return;}
    const doc=container.ownerDocument,box=doc.createElement("section");
    box.className="panel simple-panel";
    const heading=doc.createElement("h3");heading.textContent="Google Drive — integração documental";
    const description=doc.createElement("p");description.className="muted";description.textContent="Homologação: nenhum arquivo será enviado, alterado ou excluído.";
    const state=doc.createElement("p");state.setAttribute("role","status");state.setAttribute("aria-live","polite");
    const controls=doc.createElement("div");controls.className="telegram-actions";
    const button=(label)=>{const b=doc.createElement("button");b.type="button";b.className="btn secondary";b.textContent=label;controls.append(b);return b;};
    const refresh=button("Atualizar situação"),start=button("Conectar conta Google"),verify=button("Validar pasta Matos"),select=button("Selecionar pasta Matos"),audit=button("Conferir permissões dos imóveis"),authorize=button("Autorizar subpastas em lote"),simulate=button("Simular arquivamento de comprovantes"),authorizeReceipts=button("Autorizar pastas e comprovantes financeiros"),checkReceipts=button("Conferir conteúdo dos comprovantes"),archivePlan=button("Plano e histórico de arquivamento");
    const auditOutput=doc.createElement("div");auditOutput.setAttribute("aria-live","polite");
    const link=doc.createElement("a");link.textContent="Abrir autorização do Google";link.className="btn primary";link.target="_blank";link.rel="noopener noreferrer";link.hidden=true;controls.append(link);
    box.append(heading,description,state,controls,auditOutput);container.replaceChildren(box);
    let busy=false,expiry=0,timer;
    function alive(){return same(s)&&env.active(container)&&box.isConnected;}
    function clearLink(){if(timer)env.clearTimeout(timer);link.removeAttribute("href");link.hidden=true;expiry=0;}
    function setBusy(value){busy=value;for(const b of [refresh,start,verify,select,audit,authorize,simulate,authorizeReceipts,checkReceipts,archivePlan])b.disabled=value;}
    function report(msg){if(alive())state.textContent=msg;}
    function showStatus(d){
      if(typeof d.authorized!=="boolean"||typeof d.root_verified!=="boolean"||(!d.authorized&&d.root_verified))throw new Error("Resposta de segurança inválida.");
      report((d.authorized?"Conta autorizada. ":"Conta ainda não autorizada. ")+(d.root_verified?"Pasta Matos verificada. ":"Pasta Matos não validada. ")+(d.picker_configured===false?"Google Picker aguarda configuração. ":"")+"Sincronização desativada.");
    }
    link.addEventListener("click",e=>{
      if(!alive()||Date.now()>=expiry||!safeAuthorization(link.getAttribute("href"))){e.preventDefault();clearLink();report("Gere uma nova autorização.");}
    });
    function showAudit(d){
          const labels={validado:"Validado",sem_acesso:"Sem acesso confirmado",hierarquia_nao_confirmada:"Hierarquia não confirmada",invalido:"Pasta ou permissão inválida",erro:"Erro de consulta",pendente:"Pendente"};
          if(!Array.isArray(d.folders)||d.folders.length>100||d.folders.some(x=>typeof x.code!=="string"||!Object.hasOwn(labels,x.status)))throw new Error("Resposta de segurança inválida.");
          const validated=d.folders.filter(x=>x.status==="validado").length;
          const heading=doc.createElement("p");heading.textContent=validated+" de "+d.folders.length+" pastas com acesso e hierarquia validados.";
          const list=doc.createElement("ul");
          for(const item of d.folders){const li=doc.createElement("li");li.textContent=item.code+" — "+labels[item.status];list.append(li);}
          auditOutput.replaceChildren(heading,list);report("Conferência concluída. Sincronização desativada.");
    }
    function showReceiptPreview(d){
      const labels={possivel_duplicado:"Possível duplicidade — conferir conteúdo",pasta_mes_ausente:"Pasta mensal inexistente",aguarda_permissao:"Aguardando validação financeira",revisao:"Revisão necessária"};
      if(d.mode!=="simulation"||d.inventory_snapshot!==true||!Number.isInteger(d.total)||d.total<0||!Number.isInteger(d.source_count)||d.source_count<0||!Array.isArray(d.items)||d.items.length>100||d.items.some(x=>!Object.hasOwn(labels,x.status)||typeof x.competence!=="string"||!(x.target_path===null||typeof x.target_path==="string")))throw new Error("Resposta de segurança inválida.");
      const h=doc.createElement("h4");h.textContent="Simulação: "+d.total+" tarefas ativas de "+d.source_count+" cobranças com comprovante";
      const note=doc.createElement("p");note.textContent="Inventário do Drive obtido anteriormente; possíveis duplicidades não são confirmação de conteúdo. Nenhum arquivo enviado. "+(d.total>d.items.length?"Exibindo os primeiros "+d.items.length+" registros.":"");
      const list=doc.createElement("ul");
      for(const item of d.items){
        const li=doc.createElement("li");
        const title=doc.createElement("strong");title.textContent=(item.codigo_documental||"Sem vínculo")+" — "+item.competence.slice(0,7)+" — "+labels[item.status];
        const target=doc.createElement("div");target.textContent=item.target_path||"Destino não definido.";
        li.append(title,target);list.append(li);
      }
      auditOutput.replaceChildren(h,note,list);report("Simulação concluída. Envios automáticos desativados.");
    }
    function showReceiptCheck(d){
      const labels={identico:"Conteúdo idêntico — não reenviar",diferente:"Conteúdo diferente — revisar",sem_acesso:"Sem acesso ao arquivo",hierarquia_nao_confirmada:"Hierarquia financeira não confirmada",fonte_alterada:"Fonte alterada — simular novamente",erro:"Erro de consulta"};
      if(d.mode!=="receipt-verification"||!Number.isInteger(d.folder_total)||!Number.isInteger(d.folder_validated)||d.folder_validated<0||d.folder_validated>d.folder_total||!Array.isArray(d.items)||d.items.length>100||d.items.some(x=>typeof x.code!=="string"||typeof x.competence!=="string"||!Object.hasOwn(labels,x.status)))throw new Error("Resposta de segurança inválida.");
      const h=doc.createElement("h4");h.textContent=d.items.filter(x=>x.status==="identico").length+" de "+d.items.length+" comprovantes com conteúdo idêntico por SHA-256.";
      const note=doc.createElement("p");note.textContent=d.folder_validated+" de "+d.folder_total+" pastas financeiras validadas. Nenhum arquivo enviado.";
      const list=doc.createElement("ul");for(const item of d.items){const li=doc.createElement("li");li.textContent=item.code+" — "+item.competence.slice(0,7)+" — "+labels[item.status];list.append(li);}
      auditOutput.replaceChildren(h,note,list);report("Conferência de conteúdo concluída. Envios automáticos desativados.");
    }
    function showArchivePlan(d){
      const labels={legacy_verified:"Cópia existente verificada — preservar",blocked_missing_month:"Pasta mensal a preparar — bloqueado",blocked_reconciliation:"Conferência atual do destino necessária — bloqueado",blocked_review:"Revisão necessária — bloqueado",inactive:"Plano inativo"};
      if(d.mode!=="archive-plan"||!Number.isInteger(d.total)||d.total<0||!Number.isInteger(d.events)||d.events<0||!Array.isArray(d.items)||d.items.length>100||!Array.isArray(d.history)||d.history.length>100||d.items.some(x=>typeof x.codigo_documental!=="string"||typeof x.competence!=="string"||typeof x.target_path!=="string"||!Object.hasOwn(labels,x.state))||d.history.some(x=>!Object.hasOwn(labels,x.event)||typeof x.event_at!=="string"))throw new Error("Resposta de segurança inválida.");
      const h=doc.createElement("h4");h.textContent="Plano: "+d.total+" comprovantes, "+d.items.filter(x=>x.state==="legacy_verified").length+" cópias existentes reconhecidas.";
      const note=doc.createElement("p");note.textContent="Envios desativados. As cópias existentes ficam onde estão; os destinos exibidos são propostas, não pastas criadas.";
      const list=doc.createElement("ul");for(const item of d.items){const li=doc.createElement("li");const b=doc.createElement("strong");b.textContent=item.codigo_documental+" — "+item.competence.slice(0,7)+" — "+labels[item.state];li.append(b);if(item.state!=="legacy_verified"){const path=doc.createElement("div");path.textContent=item.target_path;li.append(path);}list.append(li);}
      const historyHeading=doc.createElement("h4");historyHeading.textContent="Histórico — "+d.events+" registros";
      const history=doc.createElement("ul");for(const event of d.history){const li=doc.createElement("li");const info=event.drive_archive_plan;const dt=new Date(event.event_at);li.textContent=(Number.isNaN(dt.getTime())?"Data indisponível":dt.toLocaleString("pt-BR"))+" — "+(info?.codigo_documental||"Registro")+" — "+labels[event.event];history.append(li);}
      auditOutput.replaceChildren(h,note,list,historyHeading,history);report("Plano conferido. Nenhum arquivo enviado.");
    }
    async function run(action){
      if(!alive()||busy)return;
      clearLink();setBusy(true);report("Consultando integração…");
      try{
        const d=await call(action,s);
        if(!alive())return;
        if(action==="start"){
          const url=safeAuthorization(d.authorization_url);
          if(!url||!Number.isInteger(d.expires_in)||d.expires_in<1||d.expires_in>600)throw new Error("Resposta de segurança inválida.");
          expiry=Date.now()+d.expires_in*1000;
          link.href=url;link.hidden=false;
          timer=env.setTimeout(clearLink,d.expires_in*1000);
          report("Abra a autorização do Google e, ao concluir, volte a esta tela e atualize a situação. Sincronização desativada.");
        }else if(action==="receipt-preview"){
          showReceiptPreview(d);
        }else if(action==="audit-folders"){
          showAudit(d);
        }else if(action==="archive-plan"){
          showArchivePlan(d);
        }else if(action==="receipt-check"){
          showReceiptCheck(d);
        }else if(action==="picker"||action==="picker-folders"||action==="picker-receipts"){
          if(d.authorized!==true){showStatus(d);return;}
          if(!validPickerConfig(d))throw new Error("Resposta de segurança inválida.");
          const receipts=action==="picker-receipts";
          const batch=action==="picker-folders"||receipts;
          if(batch&&!validFolderIds(d.folder_ids,d.root_id))throw new Error("Resposta de segurança inválida.");
          if(receipts&&(!validFolderIds(d.file_ids,d.root_id)||new Set([...d.folder_ids,...d.file_ids]).size!==d.folder_ids.length+d.file_ids.length))throw new Error("Resposta de segurança inválida.");
          const allowed=batch?d.folder_ids.slice():[d.root_id];
          const files=receipts?d.file_ids.slice():[];
          const selected=await env.openPicker(d,alive,batch,receipts);
          if(!alive())return;
          if(selected===null){report("Seleção cancelada. Sincronização desativada.");return;}
          if(receipts){
            if(!matchesReceiptSelection(selected,allowed,files))throw new Error("Selecione apenas as pastas autorizadas da Matos.");
            report("Verificando conteúdo SHA-256 dos comprovantes…");
            const result=await call("receipt-check",s);if(alive())showReceiptCheck(result);
          }else if(batch){
            if(!matchesFolders(selected,allowed))throw new Error("Selecione apenas as pastas autorizadas da Matos.");
            report("Verificando permissões das pastas selecionadas…");
            const result=await call("audit-folders",s);if(alive())showAudit(result);
          }else{
            if(!matchesRoot(selected,d.root_id))throw new Error("Somente a pasta Matos pode ser selecionada.");
            showStatus(await call("verify",s));
          }
        }else{showStatus(d);}
      }catch(e){if(alive())report(["Acesso não autorizado ou origem não liberada.","Configuração OAuth indisponível.","Resposta de segurança inválida.","Somente a pasta Matos pode ser selecionada.","Selecione apenas as pastas autorizadas da Matos.","Google Picker ainda não configurado.","Não foi possível carregar o Google Picker."].includes(e.message)?e.message:"Não foi possível consultar a integração. Verifique a conexão e tente novamente.");}
      finally{if(alive())setBusy(false);else clearLink();}
    }
    refresh.onclick=()=>run("status");start.onclick=()=>run("start");verify.onclick=()=>run("verify");select.onclick=()=>run("picker");audit.onclick=()=>run("audit-folders");authorize.onclick=()=>run("picker-folders");simulate.onclick=()=>run("receipt-preview");authorizeReceipts.onclick=()=>run("picker-receipts");checkReceipts.onclick=()=>run("receipt-check");archivePlan.onclick=()=>run("archive-plan");
    await run("status");
  }
  function validPickerConfig(d){return !!d&&d.sync_enabled===false&&d.authorized===true&&typeof d.root_id==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(d.root_id)&&typeof d.app_id==="string"&&/^[0-9]{6,20}$/.test(d.app_id)&&typeof d.developer_key==="string"&&/^AIza[A-Za-z0-9_-]{30,80}$/.test(d.developer_key)&&typeof d.access_token==="string"&&d.access_token.length>0&&d.access_token.length<8192&&Number.isInteger(d.expires_in)&&d.expires_in>0&&d.expires_in<=7200;}
  function matchesRoot(selected,expected){return Array.isArray(selected)&&selected.length===1&&selected[0]?.id===expected&&selected[0]?.mimeType==="application/vnd.google-apps.folder";}
  function validFolderIds(ids,rootId){return Array.isArray(ids)&&ids.length>0&&ids.length<=300&&new Set(ids).size===ids.length&&ids.every(x=>typeof x==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(x)&&x!==rootId);}
  function matchesFolders(selected,allowed){return Array.isArray(selected)&&selected.length>0&&selected.length<=allowed.length&&new Set(selected.map(x=>x?.id)).size===selected.length&&selected.every(x=>allowed.includes(x?.id)&&x?.mimeType==="application/vnd.google-apps.folder");}
  function matchesReceiptSelection(selected,folders,files){return Array.isArray(selected)&&selected.length>0&&selected.length<=folders.length+files.length&&new Set(selected.map(x=>x?.id)).size===selected.length&&selected.every(x=>folders.includes(x?.id)?x?.mimeType==="application/vnd.google-apps.folder":files.includes(x?.id)&&["application/pdf","image/jpeg","image/png"].includes(x?.mimeType));}
  return Object.freeze({mount,safeAuthorization,call,validPickerConfig,matchesRoot,validFolderIds,matchesFolders,matchesReceiptSelection});
}
// Google API loader is added only after the superadministrator requests the Picker.
let pickerLoad;
function loadPicker(){
 if(root.google?.picker?.PickerBuilder)return Promise.resolve(root.google.picker);
 if(pickerLoad)return pickerLoad;
 pickerLoad=new Promise((resolve,reject)=>{
  let script,timer,finished=false;
  const finish=(error)=>{if(finished)return;finished=true;root.clearTimeout(timer);if(error){script?.remove();reject(new Error("Não foi possível carregar o Google Picker."));}else resolve(root.google.picker);};
  const load=()=>{try{root.gapi.load("picker",{callback:()=>finish(!root.google?.picker?.PickerBuilder),onerror:()=>finish(true),timeout:12000,ontimeout:()=>finish(true)});}catch{finish(true);}};
  timer=root.setTimeout(()=>finish(true),15000);
  if(root.gapi?.load){load();return;}
  script=root.document.createElement("script");
  script.src="https://apis.google.com/js/api.js";
  script.async=true;
  script.referrerPolicy="strict-origin-when-cross-origin";
  script.onload=load;script.onerror=()=>finish(true);
  root.document.head.appendChild(script);
 }).catch(e=>{pickerLoad=undefined;throw e;});
 return pickerLoad;
}
async function openPicker(config,active,batch=false,receipts=false){
 const g=await loadPicker();
 if(!active())return null;
 return new Promise((resolve,reject)=>{
  let picker,interval,timeout,done=false;
  const finish=(value,error)=>{if(done)return;done=true;root.clearInterval(interval);root.clearTimeout(timeout);try{picker?.dispose();}catch{};if(error)reject(new Error("Não foi possível carregar o Google Picker."));else resolve(value);};
  try{
   const view=new g.DocsView(receipts?g.ViewId.DOCS:g.ViewId.FOLDERS)
    .setIncludeFolders(true).setSelectFolderEnabled(true)
    .setMimeTypes(receipts?"application/vnd.google-apps.folder,application/pdf,image/jpeg,image/png":"application/vnd.google-apps.folder").setMode(g.DocsViewMode.LIST)
    .setFileIds(receipts?[...config.folder_ids,...config.file_ids].join(","):batch?config.folder_ids.join(","):config.root_id);
   const builder=new g.PickerBuilder().addView(view).setAppId(config.app_id);
   if(batch)builder.enableFeature(g.Feature.MULTISELECT_ENABLED);
   picker=builder
    .setDeveloperKey(config.developer_key).setOAuthToken(config.access_token)
    .setOrigin(root.location.origin).setTitle(receipts?"Selecione as pastas e comprovantes financeiros Matos exibidos":batch?"Selecione todas as subpastas Matos exibidas":"Selecione somente a pasta Matos")
    .setCallback(data=>{
     if(!active()){finish(null);return;}
     if(data[g.Response.ACTION]===g.Action.CANCEL)finish(null);
     else if(data[g.Response.ACTION]===g.Action.PICKED){
      const docs=data[g.Response.DOCUMENTS];
      finish(Array.isArray(docs)?docs.map(d=>({id:d[g.Document.ID],mimeType:d[g.Document.MIME_TYPE]})):[]);
     }else if(data[g.Response.ACTION]===g.Action.ERROR)finish(null,true);
    }).build();
   // No persistence of Google access token. Close the Picker when the session or view changes.
   config.access_token="";
   interval=root.setInterval(()=>{if(!active())finish(null);},500);
   timeout=root.setTimeout(()=>finish(null),Math.min(config.expires_in*1000,batch?600000:120000));
   picker.setVisible(true);
  }catch{config.access_token="";finish(null,true);}
 });
}
root.MatosDrivePanel=createDrivePanel({
 session:()=>({role:currentRole,superadmin:matosIsSuperAdmin,id:session?.user?.id,token:session?.access_token}),
 base:()=>SUPA_URL,
 headers:token=>authHeaders(token),
 fetch:(...args)=>root.fetch(...args),
 openPicker,
 active:container=>E('content')===container&&page==='Google Drive',
 setTimeout:(fn,ms)=>root.setTimeout(fn,ms),
 clearTimeout:id=>root.clearTimeout(id)
});
})(window);
