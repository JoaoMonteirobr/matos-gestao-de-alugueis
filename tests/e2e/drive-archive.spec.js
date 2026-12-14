import {test,expect} from '@playwright/test';

test('painel Drive separa aprovação, simulação e envio manual liberado',async({page},testInfo)=>{
  const id='11111111-1111-4111-a111-111111111111';
  const steps=['04. COMPROVANTES DE PAGAMENTO','2026','08. Agosto','Rua Teste','TEST-01','Inquilino Teste'];
  const target=[...steps,'ALUGUEL_TEST-01_2026-08_01.pdf'].join('/');
  const actions=[];
  let approved=false,released=false,completed=false;
  await page.route('https://matos.test/**',async route=>{
    const action=new URL(route.request().url()).pathname.split('/').at(-1);
    if(action==='fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><main class="main"><div id="content"></div></main></html>'});
    actions.push(action);
    if(action==='archive-review'&&actions.filter(a=>a===action).length===1){
      return route.fulfill({status:409,json:{error:'drive_reconnect_required',sync_enabled:false}});
    }
    const item={queue_id:id,competence:'2026-08-01',codigo_documental:'TEST-01',target_path:target,state:'blocked_missing_month',
      reviewable:!completed,completed,release_review_id:approved&&!released&&!completed?id:null,manual_review_id:released&&!completed?id:null,approved_at:approved?new Date().toISOString():null};
    const responses={
      status:{authorized:true,root_verified:true},
      'archive-plan':{mode:'archive-plan',total:2,events:0,items:[item,{...item,queue_id:'legacy',codigo_documental:'OLD-01',state:'legacy_verified',reviewable:false}],history:[]},
      'archive-review':{mode:'archive-review',queue_id:id,review_id:id,steps:steps.map((name,i)=>({name,existing:i<2})),target_path:target,sha256:'a'.repeat(64),size_bytes:3},
      'archive-approve':{approved:true},
      'archive-release':{mode:'archive-release',queue_id:id,review_id:id,released:true},
      'archive-manual':{mode:'archive-manual',queue_id:id,review_id:id,status:'archived',sha256:'a'.repeat(64)},
      'archive-simulate':{mode:'archive-simulation',queue_id:id,review_id:id,checked_at:new Date().toISOString(),steps:steps.map((name,i)=>({name,existing:i<2})),target_path:target,sha256:'a'.repeat(64),size_bytes:3}
    };
    expect(Object.keys(responses)).toContain(action);
    if(action==='archive-approve'){
      expect(route.request().postDataJSON()).toEqual({queue_id:id,review_id:id,confirmed:true});approved=true;
    }
    if(action==='archive-release'){
      expect(approved&&!released&&!completed).toBe(true);
      expect(route.request().postDataJSON()).toEqual({queue_id:id,review_id:id,confirmed:true});released=true;
    }
    if(action==='archive-manual'){
      expect(released&&approved&&!completed).toBe(true);
      expect(route.request().postDataJSON()).toEqual({queue_id:id,review_id:id,confirmed:true});completed=true;
    }
    await route.fulfill({json:{...responses[action],sync_enabled:false}});
  });
  await page.goto('https://matos.test/fixture');
  for(const path of ['style.css','simple-ui.css','telegram-ui.css'])await page.addStyleTag({path});
  await page.evaluate(()=>{
    Object.assign(window,{currentRole:'admin',matosIsSuperAdmin:true,session:{user:{id:'fake'},access_token:'fixture'},
      SUPA_URL:location.origin,authHeaders:()=>({'Content-Type':'application/json'}),page:'Google Drive',E:id=>document.getElementById(id)});
  });
  await page.addScriptTag({path:'drive-oauth-panel.js'});
  await page.evaluate(()=>window.MatosDrivePanel.mount(document.getElementById('content')));
  await page.getByRole('button',{name:'Plano e histórico de arquivamento'}).click();
  await expect(page.getByRole('button',{name:'Conferir OLD-01'})).toHaveCount(0);
  await page.getByRole('button',{name:'Conferir TEST-01'}).click();
  await expect(page.getByRole('status')).toContainText('Reconecte a conta Google');
  await expect(page.getByRole('button',{name:'Aprovar este comprovante'})).toHaveCount(0);
  await page.getByRole('button',{name:'Conferir TEST-01'}).click();
  const submit=page.getByRole('button',{name:'Aprovar este comprovante'});
  await expect(submit).toBeDisabled();
  await expect(page.getByText('08. Agosto — Conferir ausência no Drive')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await testInfo.attach('Conferência individual',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  await page.getByRole('checkbox').check();await submit.click();
  await expect(page.getByRole('status')).toHaveText(/Aprovação registrada para TEST-01/);
  await expect(page.getByRole('button',{name:'Simular piloto OLD-01'})).toHaveCount(0);
  await page.getByRole('button',{name:'Simular piloto TEST-01'}).click();
  await expect(page.getByRole('status')).toHaveText(/Simulação concluída para TEST-01/);
  await expect(page.getByText('2026 — Seria reutilizada')).toBeVisible();
  await expect(page.getByText('08. Agosto — Seria criada')).toBeVisible();
  await expect(page.getByText('Arquivo previsto • ALUGUEL_TEST-01_2026-08_01.pdf')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await testInfo.attach('Piloto em modo de leitura',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  const manual=page.getByRole('button',{name:'Enviar cópia ao Drive • TEST-01'});
  await expect(manual).toHaveCount(0);
  await page.getByRole('button',{name:'Liberar envio • TEST-01'}).click();
  await manual.click();
  await expect(page.getByRole('status')).toContainText('Cópia de TEST-01 verificada no Drive');
  await expect(manual).toHaveCount(0);
  expect(actions).toEqual(['status','archive-plan','archive-review','archive-review','archive-approve','archive-plan','archive-simulate','archive-release','archive-plan','archive-manual','archive-plan']);
});
