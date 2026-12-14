(function(root){
function createDrivePanel(env) {
  "use strict";
  const scope="https://www.googleapis.com/auth/drive.file";
  const actions={status:"GET",start:"POST",verify:"POST",picker:"POST","picker-folders":"POST","audit-folders":"POST","receipt-preview":"POST","picker-receipts":"POST","receipt-check":"POST","archive-plan":"POST","archive-review":"POST","archive-approve":"POST","archive-release":"POST","archive-simulate":"POST","archive-manual":"POST"};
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
  const driveErrors={
    drive_reconnect_required:"Reconecte a conta Google. Clique em Conectar conta Google, conclua a autorização e repita a conferência.",
    google_authorization_unavailable:"O serviço de autorização do Google está indisponível ou recusou a configuração. Tente novamente e, se persistir, contate o suporte.",
    root_not_verified:"Selecione ou valide a pasta Matos antes de conferir o comprovante.",
    source_unavailable:"O original não pôde ser lido no Supabase. Confira o anexo na cobrança.",
    source_changed:"O original mudou desde a conferência. Atualize o plano e confira o anexo novamente.",
    source_ineligible:"A cobrança ou o anexo mudou. Atualize o plano antes de continuar.",
    folder_review_required:"A pasta esperada não aparece com o identificador previsto ou há pastas de mesmo nome. Confira a pasta de destino no Drive.",
    folder_not_verified:"A hierarquia ou o acesso à pasta de destino não pôde ser validado. Confira a pasta na conta Google conectada.",
    duplicate_review_required:"Já existe um arquivo com o mesmo nome ou conteúdo no destino. Confira a cópia existente no Drive."
  };
  function driveErrorText(error){
    return error && Object.hasOwn(driveErrors,error.code)?driveErrors[error.code]:null;
  }
  async function call(action,s,body){
    if(!Object.hasOwn(actions,action)||!same(s))throw new Error("Acesso não autorizado.");
    const response=await env.fetch(env.base()+"/functions/v1/drive-oauth/"+action,{
      method:actions[action],headers:env.headers(s.token),cache:"no-store",credentials:"omit",redirect:"error",
      ...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    if(!same(s))throw new Error("Sessão alterada.");
    if(response.status===503&&(action==="picker"||action==="picker-folders"||action==="picker-receipts"))throw new Error("Google Picker ainda não configurado.");
    if(response.status===409){
      const failure=await response.json().catch(()=>null);
      if(!same(s))throw new Error("Sessão alterada.");
      if(failure?.sync_enabled===false && typeof failure.error==="string" && Object.hasOwn(driveErrors,failure.error)){
        throw Object.assign(new Error(driveErrors[failure.error]),{code:failure.error});
      }
    }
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
    const description=doc.createElement("p");description.className="muted";description.textContent="Sincronização automática desativada. O envio de uma cópia ao Drive exige liberação individual.";
    const state=doc.createElement("p");state.setAttribute("role","status");state.setAttribute("aria-live","polite");
    const controls=doc.createElement("div");controls.className="telegram-actions";
    const button=(label)=>{const b=doc.createElement("button");b.type="button";b.className="btn secondary";b.textContent=label;controls.append(b);return b;};
    const refresh=button("Atualizar situação"),start=button("Conectar conta Google"),verify=button("Validar pasta Matos"),select=button("Selecionar pasta Matos"),audit=button("Conferir permissões dos imóveis"),authorize=button("Autorizar subpastas em lote"),simulate=button("Simular arquivamento de comprovantes"),authorizeReceipts=button("Autorizar pastas e comprovantes financeiros"),checkReceipts=button("Conferir conteúdo dos comprovantes"),archivePlan=button("Plano e histórico de arquivamento");
    const auditOutput=doc.createElement("div");auditOutput.setAttribute("aria-live","polite");auditOutput.style.overflowWrap="anywhere";
    const link=doc.createElement("a");link.textContent="Abrir autorização do Google";link.className="btn primary";link.target="_blank";link.rel="noopener noreferrer";link.hidden=true;controls.append(link);
    box.append(heading,description,state,controls,auditOutput);container.replaceChildren(box);
    let busy=false,expiry=0,timer;
    function alive(){return same(s)&&env.active(container)&&box.isConnected;}
    function clearLink(){if(timer)env.clearTimeout(timer);link.removeAttribute("href");link.hidden=true;expiry=0;}
    function setBusy(value){busy=value;for(const b of [refresh,start,verify,select,audit,authorize,simulate,authorizeReceipts,checkReceipts,archivePlan])b.disabled=value;}
    function report(msg){if(alive())state.textContent=msg;}
    function showStatus(d){
      if(typeof d.authorized!=="boolean"||typeof d.root_verified!=="boolean"||(!d.authorized&&d.root_verified))throw new Error("Resposta de segurança inválida.");
      report((d.authorized?"Conexão Google registrada. ":"Conta ainda não autorizada. ")+(d.root_verified?(d.updated_at?"Pasta Matos verificada na última validação. ":"Pasta Matos verificada. "):"Pasta Matos não validada. ")+(d.picker_configured===false?"Google Picker aguarda configuração. ":"")+"Sincronização desativada.");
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
    async function reviewItem(item,area,simulation=false){
      if(!alive()||busy)return;
      setBusy(true);
      try{
        area.replaceChildren();
        const d=await call(simulation?"archive-simulate":"archive-review",s,{queue_id:item.queue_id});
        if(!alive())return;
        if(d.queue_id!==item.queue_id||d.target_path!==item.target_path||typeof d.review_id!=="string"||!Array.isArray(d.steps)||d.steps.length!==6||d.steps.some(step=>typeof step.name!=="string"||typeof step.existing!=="boolean"))throw Error();
        if(d.mode!==(simulation?"archive-simulation":"archive-review") || d.steps.map(step=>step.name).join("/")!==item.target_path.split("/").slice(0,-1).join("/"))throw Error();
        const title=doc.createElement("strong");title.textContent=(simulation?"Simulação de ":"Conferência individual de ")+item.codigo_documental;
        if(!/^[a-f0-9]{64}$/.test(d.sha256)||!Number.isSafeInteger(d.size_bytes)||d.size_bytes<1)throw Error();
        const origin=doc.createElement("p");origin.textContent="Original • "+d.size_bytes.toLocaleString("pt-BR")+" bytes • SHA-256 "+d.sha256;
        const steps=doc.createElement("ol");
        for(const step of d.steps){
          const li=doc.createElement("li");
          const status=simulation?(step.existing?"Seria reutilizada":"Seria criada"):(step.existing?"Pasta localizada":"Conferir ausência no Drive");
          li.textContent=step.name+" — "+status;steps.append(li);
        }
        if(simulation){
          const checked=new Date(d.checked_at);
          if(!Number.isFinite(checked.getTime()))throw Error();
          const stamp=doc.createElement("p");stamp.textContent="Verificado em "+checked.toLocaleString("pt-BR")+".";
          const filename=doc.createElement("p");filename.textContent="Arquivo previsto • "+item.target_path.split("/").at(-1);
          area.replaceChildren(title,stamp,origin,steps,filename);
          report("Simulação concluída para "+item.codigo_documental+". Nenhuma pasta ou arquivo criado.");return;
        }
        const label=doc.createElement("label"),check=doc.createElement("input");check.type="checkbox";
        label.append(check," Conferi o arquivo original e este destino no Drive completo. Confirmo a ausência de outra cópia e das pastas indicadas como ausentes.");
        const approve=doc.createElement("button");approve.type="button";approve.className="btn secondary";approve.textContent="Aprovar este comprovante";approve.disabled=true;
        check.onchange=()=>{approve.disabled=!check.checked;};
        approve.onclick=async()=>{
          if(!alive()||busy||!check.checked)return;
          setBusy(true);approve.disabled=true;
          try{
            const result=await call("archive-approve",s,{queue_id:item.queue_id,review_id:d.review_id,confirmed:true});
            if(!alive())return;
            if(result.approved!==true)throw Error();
            const plan=await currentPlan();
            if(alive()){showArchivePlan(plan);report("Aprovação registrada para "+item.codigo_documental+".");}
          }catch{if(alive()){area.replaceChildren();report("Atualize o plano e confira novamente a operação.");}}
          finally{if(alive())setBusy(false);}
        };
        area.replaceChildren(title,origin,steps,label,doc.createElement("br"),approve);
        report("Confira as pastas e o comprovante antes de aprovar.");
      }catch(error){report(driveErrorText(error)||"A conferência não pôde ser concluída. Atualize o plano e tente novamente.");}
      finally{if(alive())setBusy(false);}
    }
    let planOffset=0;
    const currentPlan=()=>call("archive-plan",s,{offset:planOffset});
    async function releaseCopy(item){
      if(!alive()||busy)return;
      setBusy(true);
      try{
        const result=await call("archive-release",s,{queue_id:item.queue_id,review_id:item.release_review_id,confirmed:true});
        if(!alive())return;
        if(result.mode!=="archive-release"||result.queue_id!==item.queue_id||result.review_id!==item.release_review_id||result.released!==true)throw Error();
        const plan=await currentPlan();
        if(alive()){showArchivePlan(plan);report("Envio liberado para "+item.codigo_documental+". Selecione Enviar cópia ao Drive para arquivar.");}
      }catch{report("Atualize o plano e confira a aprovação antes de liberar o envio.");}
      finally{if(alive())setBusy(false);}
    }
    async function sendCopy(item){
      if(!alive()||busy)return;
      setBusy(true);report("Conferindo o original e arquivando a cópia de "+item.codigo_documental+"…");
      try{
        const result=await call("archive-manual",s,{queue_id:item.queue_id,review_id:item.manual_review_id,confirmed:true});
        if(!alive())return;
        if(result.mode!=="archive-manual"||result.queue_id!==item.queue_id||result.review_id!==item.manual_review_id||
          !["archived","already_archived"].includes(result.status)||!/^[a-f0-9]{64}$/.test(result.sha256))throw Error();
        const plan=await currentPlan();
        if(alive()){showArchivePlan(plan);report("Cópia de "+item.codigo_documental+" verificada no Drive. SHA-256 "+result.sha256);}
      }catch(error){report(driveErrorText(error)||"Consulte o plano e o histórico para verificar a situação do envio de "+item.codigo_documental+".");}
      finally{if(alive())setBusy(false);}
    }
    function showArchivePlan(d){
      const labels={legacy_verified:"Cópia existente verificada — preservar",blocked_missing_month:"Pasta mensal a preparar — bloqueado",blocked_reconciliation:"Conferência atual do destino necessária — bloqueado",blocked_review:"Revisão necessária — bloqueado",inactive:"Plano inativo"};
      if(d.mode!=="archive-plan"||!Number.isInteger(d.total)||d.total<0||!Number.isInteger(d.events)||d.events<0||!Array.isArray(d.items)||d.items.length>100||!Array.isArray(d.history)||d.history.length>100||d.items.some(x=>typeof x.codigo_documental!=="string"||typeof x.competence!=="string"||typeof x.target_path!=="string"||!Object.hasOwn(labels,x.state))||d.history.some(x=>!Object.hasOwn(labels,x.event)||typeof x.event_at!=="string"))throw new Error("Resposta de segurança inválida.");
      planOffset=d.offset||0;
      const existing=d.summary?.legacy_verified??d.items.filter(x=>x.state==="legacy_verified").length;
      const h=doc.createElement("h4");h.textContent="Plano: "+d.total+" comprovantes, "+existing+" cópias existentes reconhecidas.";
      const note=doc.createElement("p");note.textContent="O envio manual copia o original do Supabase para o destino mostrado e verifica o conteúdo no Drive.";
      const list=doc.createElement("ul");
      for(const item of d.items){
        const li=doc.createElement("li"),b=doc.createElement("strong");
        const validApproval=Date.parse(item.approved_at)+86400000>Date.now();
        const status=item.completed?"Arquivamento verificado":validApproval?"Aprovação registrada":item.approved_at?"Aprovação vencida":item.reviewable?"Aguardando conferência":labels[item.state];
        b.textContent=item.codigo_documental+" — "+item.competence.slice(0,7)+" — "+status;li.append(b);
        if(item.state!=="legacy_verified"){
          const path=doc.createElement("div");path.textContent=item.target_path;li.append(path);
          if(item.reviewable===true&&!item.completed){
            const review=doc.createElement("button"),area=doc.createElement("div");review.type="button";review.className="btn secondary";
            if(validApproval){
              const pilot=doc.createElement("button");pilot.type="button";pilot.className="btn secondary";
              pilot.textContent="Simular piloto "+item.codigo_documental;pilot.onclick=()=>reviewItem(item,area,true);li.append(pilot);
              if(typeof item.release_review_id==="string"){
                const release=doc.createElement("button");release.type="button";release.className="btn secondary";
                release.textContent="Liberar envio • "+item.codigo_documental;release.onclick=()=>releaseCopy(item);li.append(release);
              }
              if(typeof item.manual_review_id==="string"){
                const send=doc.createElement("button");send.type="button";send.className="btn primary";
                send.textContent="Enviar cópia ao Drive • "+item.codigo_documental;send.onclick=()=>sendCopy(item);li.append(send);
              }
            }
            review.textContent=(item.approved_at?"Revisar aprovação de ":"Conferir ")+item.codigo_documental;review.onclick=()=>reviewItem(item,area);li.append(review,area);
          }
        }
        list.append(li);
      }
      const historyHeading=doc.createElement("h4");historyHeading.textContent="Histórico — "+d.events+" registros";
      const history=doc.createElement("ul");for(const event of d.history){const li=doc.createElement("li");const info=event.drive_archive_plan;const dt=new Date(event.event_at);li.textContent=(Number.isNaN(dt.getTime())?"Data indisponível":dt.toLocaleString("pt-BR"))+" — "+(info?.codigo_documental||"Registro")+" — "+labels[event.event];history.append(li);}
      auditOutput.replaceChildren(h,note,list);
      if(planOffset>0||planOffset+100<d.total){
        const nav=doc.createElement("div");nav.className="telegram-actions";
        for(const [label,offset] of [["Página anterior",planOffset-100],["Próxima página",planOffset+100]]){
          if(offset<0||offset>=d.total)continue;
          const b=doc.createElement("button");b.type="button";b.className="btn secondary";b.textContent=label;
          b.onclick=async()=>{
            if(!alive()||busy)return;
            setBusy(true);
            try{const plan=await call("archive-plan",s,{offset});if(alive())showArchivePlan(plan);}
            catch{report("Não foi possível carregar a página do plano.");}
            finally{if(alive())setBusy(false);}
          };nav.append(b);
        }
        auditOutput.append(nav);
      }
      auditOutput.append(historyHeading,history);
      if(Array.isArray(d.execution_history)&&d.execution_history.length){
        const names={awaiting_review:"Aguardando conferência",review_prepared:"Conferência preparada",approved:"Aprovação individual",manual_upload_authorized:"Envio manual autorizado",attempt_started:"Tentativa iniciada",attempt_interrupted:"Tentativa interrompida",attempt_failed:"Falha",folder_create_intent:"Criação de pasta solicitada",folder_verified:"Pasta conferida",file_create_intent:"Criação de arquivo solicitada",archived:"Arquivado",already_archived:"Cópia existente preservada"};
        const title=doc.createElement("h4");title.textContent="Conferências e tentativas recentes";
        const events=doc.createElement("ul");
        for(const e of d.execution_history){
          const li=doc.createElement("li"),item=d.items.find(x=>x.queue_id===e.queue_id);
          li.textContent=new Date(e.event_at).toLocaleString("pt-BR")+" — "+(item?.codigo_documental||"Registro")+" — "+(names[e.event]||"Operação")+(e.code?" ("+e.code+")":"");events.append(li);
        }
        auditOutput.append(title,events);
      }
      report("Plano e histórico atualizados.");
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
      }catch(e){if(alive()&&driveErrorText(e))report(driveErrorText(e));else if(alive())report(["Acesso não autorizado ou origem não liberada.","Configuração OAuth indisponível.","Resposta de segurança inválida.","Somente a pasta Matos pode ser selecionada.","Selecione apenas as pastas autorizadas da Matos.","Google Picker ainda não configurado.","Não foi possível carregar o Google Picker."].includes(e.message)?e.message:"Não foi possível consultar a integração. Verifique a conexão e tente novamente.");}
      finally{if(alive())setBusy(false);else clearLink();}
    }
    refresh.onclick=()=>run("status");start.onclick=()=>run("start");verify.onclick=()=>run("verify");select.onclick=()=>run("picker");audit.onclick=()=>run("audit-folders");authorize.onclick=()=>run("picker-folders");simulate.onclick=()=>run("receipt-preview");authorizeReceipts.onclick=()=>run("picker-receipts");checkReceipts.onclick=()=>run("receipt-check");archivePlan.onclick=()=>run("archive-plan");
    await run("status");
  }
  function validPickerConfig(d){return !!d&&d.sync_enabled===false&&d.authorized===true&&typeof d.root_id==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(d.root_id)&&typeof d.app_id==="string"&&/^[0-9]{6,20}$/.test(d.app_id)&&typeof d.developer_key==="string"&&/^AIza[A-Za-z0-9_-]{30,80}$/.test(d.developer_key)&&typeof d.access_token==="string"&&d.access_token.length>0&&d.access_token.length<8192&&Number.isInteger(d.expires_in)&&d.expires_in>0&&d.expires_in<=7200;}
  function matchesRoot(selected,expected){return Array.isArray(selected)&&selected.length===1&&selected[0]?.id===expected&&selected[0]?.mimeType==="application/vnd.google-apps.folder";}
  function validFolderIds(ids,rootId){return Array.isArray(ids)&&ids.length>0&&ids.length<=300&&new Set(ids).size===ids.length&&ids.every(x=>typeof x==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(x)&&x!==rootId);}
  function matchesFolders(selected,allowed){return Array.isArray(selected)&&selected.length>0&&selected.length<=allowed.length&&new Set(selected.map(x=>x?.id)).size===selected.length&&selected.every(x=>allowed.includes(x?.id)&&x?.mimeType==="application/vnd.google-apps.folder");}
  function matchesReceiptSelection(selected,folders,files){return Array.isArray(selected)&&selected.length>0&&selected.length<=folders.length+files.length&&new Set(selected.map(x=>x?.id)).size===selected.length&&selected.every(x=>folders.includes(x?.id)?x?.mimeType==="application/vnd.google-apps.folder":files.includes(x?.id)&&["application/pdf","image/jpeg","image/png","image/webp"].includes(x?.mimeType));}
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
    .setMimeTypes(receipts?"application/vnd.google-apps.folder,application/pdf,image/jpeg,image/png,image/webp":"application/vnd.google-apps.folder").setMode(g.DocsViewMode.LIST)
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
