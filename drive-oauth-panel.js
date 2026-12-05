(function(root){
function createDrivePanel(env) {
  "use strict";
  const scope="https://www.googleapis.com/auth/drive.file";
  const actions={status:"GET",start:"POST",verify:"POST"};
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
    const refresh=button("Atualizar situação"),start=button("Conectar conta Google"),verify=button("Validar pasta Matos");
    const link=doc.createElement("a");link.textContent="Abrir autorização do Google";link.className="btn primary";link.target="_blank";link.rel="noopener noreferrer";link.hidden=true;controls.append(link);
    box.append(heading,description,state,controls);container.replaceChildren(box);
    let busy=false,expiry=0,timer;
    function alive(){return same(s)&&env.active(container)&&box.isConnected;}
    function clearLink(){if(timer)env.clearTimeout(timer);link.removeAttribute("href");link.hidden=true;expiry=0;}
    function setBusy(value){busy=value;for(const b of [refresh,start,verify])b.disabled=value;}
    function report(msg){if(alive())state.textContent=msg;}
    link.addEventListener("click",e=>{
      if(!alive()||Date.now()>=expiry||!safeAuthorization(link.getAttribute("href"))){e.preventDefault();clearLink();report("Gere uma nova autorização.");}
    });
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
        }else{
          if(typeof d.authorized!=="boolean"||typeof d.root_verified!=="boolean"||(!d.authorized&&d.root_verified))throw new Error("Resposta de segurança inválida.");
          report((d.authorized?"Conta autorizada. ":"Conta ainda não autorizada. ")+(d.root_verified?"Pasta Matos verificada. ":"Pasta Matos não validada. ")+"Sincronização desativada.");
        }
      }catch(e){if(alive())report(["Acesso não autorizado ou origem não liberada.","Configuração OAuth indisponível.","Resposta de segurança inválida."].includes(e.message)?e.message:"Não foi possível consultar a integração. Verifique a conexão e tente novamente.");}
      finally{if(alive())setBusy(false);else clearLink();}
    }
    refresh.onclick=()=>run("status");start.onclick=()=>run("start");verify.onclick=()=>run("verify");
    await run("status");
  }
  return Object.freeze({mount,safeAuthorization,call});
}
root.MatosDrivePanel=createDrivePanel({
 session:()=>({role:currentRole,superadmin:matosIsSuperAdmin,id:session?.user?.id,token:session?.access_token}),
 base:()=>SUPA_URL,
 headers:token=>authHeaders(token),
 fetch:(...args)=>root.fetch(...args),
 active:container=>E('content')===container&&page==='Google Drive',
 setTimeout:(fn,ms)=>root.setTimeout(fn,ms),
 clearTimeout:id=>root.clearTimeout(id)
});
})(window);
