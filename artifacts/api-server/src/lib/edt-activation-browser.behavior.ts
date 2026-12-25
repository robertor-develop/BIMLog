import assert from 'node:assert/strict';
import express from 'express';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const output=process.env.EDT_ACTIVATION_BROWSER_EVIDENCE_DIR;if(!output)throw new Error('Local evidence directory required');fs.mkdirSync(output,{recursive:true});
const app=express();app.use(express.json());const user={id:71,email:'fixture@example.test',fullName:'Fixture Admin',companyId:31,companyName:'Fixture',isSuperAdmin:true};
const fixtureToken=`e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.synthetic-local-fixture`;
let failedRead=false,historyFails=true,patches=0,histories=0;let rows=[{id:7,projectId:91,viewpointId:'fixture-vp',displayId:'HV-001',note:'Fixture original note',trade:'HVAC',floor:'1',priority:3,status:'open',lifecycleStatus:'active',revisionNumber:1,capturedAt:'2026-10-01T00:00:00Z'}];
app.get('/seed',(_req,res)=>res.type('html').send(`<script>localStorage.setItem('bimlog-auth',${JSON.stringify(JSON.stringify({state:{token:fixtureToken,user,changedAt:Date.now()},version:1}))});localStorage.setItem('bimlog-lang','en');location.replace('/edt-activation?projectId=91')</script>`));
app.get('/api/v1/auth/me',(_req,res)=>res.json(user));
app.get('/api/v1/config',(_req,res)=>res.json({member_role:[{value:'project_admin',label:'Project administrator',labelEs:'Administrador de proyecto',meta:{permission:'admin'}}]}));
app.get('/api/v1/auth/access-profile',(_req,res)=>res.json({facts:{authenticated:true,isSuperAdmin:true,canAccessLivingBrief:false,isCompanyPmo:false,isFinancialAdministrator:false,activeProjectRoles:[],activeProjects:[{id:91,role:'project_admin'}]},decisions:Object.fromEntries(['dashboard','project_workspace','project_administration','total_control','living_brief','company_catalogs','company_pricing','company_workflows','feedback_administration'].map(key=>[key,{allow:true,code:'fixture_super_admin'}]))}));
app.get('/api/v1/projects/:id',(_req,res)=>res.json({id:91,code:'FIX',name:'Fixture Project',status:'active',createdById:71,companyId:31}));
app.get('/api/v1/projects/:id/members',(_req,res)=>res.json([{id:1,userId:71,role:'project_admin',status:'active',fullName:user.fullName}]));
app.get('/api/v1/projects/:id/clash-reports',(_req,res)=>res.json([]));
app.get('/api/v1/projects/:id/clash-reports/lens-pull',(_req,res)=>{if(failedRead){res.status(503).json({error:'fixture unavailable'});return;}res.json({success:true,viewpoints:rows});});


let mode='good',actor='leader',reads=0,requests=0,approvals=0,failRead=false;
let saved:any[]=[];const fingerprint='a'.repeat(64);
app.get("/api/v1/projects/91/operations",(_req,res)=>res.json({project:{id:91},intakeId:"intake-saved"}));
app.get('/api/v1/projects/:id/edt-engine/intakes/:intake/activation-candidate',async(req,res)=>{reads++;const captured=mode;if(captured==='slow')await new Promise(r=>setTimeout(r,500));if(failRead){failRead=false;res.status(503).json({error:'fixture saved read unavailable'});return;}if(captured==='denied'){res.status(403).json({error:'fixture access denied'});return;}res.json({projectId:captured==='wrong'?999:Number(req.params.id),intakeId:req.params.intake,intakeRevision:4,requestFingerprint:fingerprint,sourceFingerprint:'b'.repeat(64),governanceVersionId:'saved-governance',pricingVersionId:'saved-pricing',workflowVersionIds:['saved-workflow'],actorUserId:actor==='director'?72:71,canRequest:actor==='leader',canApprove:actor==='director'||actor==='self',requests:saved,plan:{nodes:[{sourceIdentity:'project:91',kind:'project',code:'P91',name:'Saved Project'}],workItems:[{id:'wi-saved',displayCode:'WI-SAVED-C1-L2-HVAC'}]}});});
app.post('/api/v1/projects/:id/edt-engine/activation-requests',async(req,res)=>{requests++;await new Promise(r=>setTimeout(r,100));assert.equal(req.body.expectedFingerprint,fingerprint);assert.equal(typeof req.body.idempotencyKey,'string');saved=[{id:'request-saved',fingerprint,state:'pending',requestedById:71,reason:req.body.reason,decisionId:null,decidedById:null,decisionReason:null}];failRead=true;res.status(201).json({projectId:Number(req.params.id),id:'request-saved',fingerprint,state:'pending',idempotent:false});});
app.post('/api/v1/projects/:id/edt-engine/activation-requests/:request/approve',async(req,res)=>{approvals++;await new Promise(r=>setTimeout(r,100));if(mode==='stale'){res.status(409).json({code:'EDT_CANDIDATE_STALE',error:'Refresh saved source'});return;}saved[0]={...saved[0],state:'approved',decisionId:'decision-saved',decidedById:actor==='self'?71:72,decisionReason:req.body.reason};failRead=true;res.json({projectId:Number(req.params.id),requestId:req.params.request,decisionId:'decision-saved',idempotent:false});});
app.all('/api/v1/*path',(_req,res)=>res.json([]));app.use(express.static(path.resolve(process.cwd(),'../../artifacts/bimlog/dist/public')));app.get('*path',(_req,res)=>res.sendFile(path.resolve(process.cwd(),'../../artifacts/bimlog/dist/public/index.html')));
const server=app.listen(3175,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
const profile=path.resolve(os.tmpdir(),`bimlog-edt-activation-browser-${process.pid}`),browser=spawn(process.env.BIMLOG_BROWSER_PATH??'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=9385',`--user-data-dir=${profile}`,'--window-size=1280,900','http://127.0.0.1:3175/seed'],{stdio:'ignore',windowsHide:true});
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));let socket:WebSocket|null=null;let seq=0;const pending=new Map<number,(value:any)=>void>(),runtimeErrors:string[]=[];let reportResult:unknown=null;
try{
  let page:any;for(let i=0;i<60;i++){try{const pages=await fetch('http://127.0.0.1:9385/json/list').then(response=>response.json()) as any[];page=pages.find(value=>value.type==='page'&&String(value.url).includes('127.0.0.1:3175'));if(page)break;}catch(_expectedStartupFailure){void _expectedStartupFailure;}await delay(200);}assert.ok(page?.webSocketDebuggerUrl);
  socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise<void>((resolve,reject)=>{socket!.onopen=()=>resolve();socket!.onerror=()=>reject(new Error('Fixture browser websocket failed'));});socket.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.method==='Runtime.exceptionThrown')runtimeErrors.push(JSON.stringify(message.params.exceptionDetails));if(message.id&&pending.has(message.id)){pending.get(message.id)!(message);pending.delete(message.id);}};
  const cdp=(method:string,params:Record<string,unknown>={})=>new Promise<any>(resolve=>{const id=++seq;pending.set(id,resolve);socket!.send(JSON.stringify({id,method,params}));});
  const evaluate=async(expression:string)=>{const response=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(response.result?.exceptionDetails)throw new Error(JSON.stringify(response.result.exceptionDetails));return response.result?.result?.value;};
  const wait=async(text:string)=>{for(let i=0;i<100;i++){if(String(await evaluate("document.body?.innerText??''")).includes(text))return;await delay(100);}throw new Error(`Fixture UI did not show ${text}: ${await evaluate("document.body?.innerText??''")}`);};


 await cdp('Runtime.enable');await cdp('Page.enable');await cdp('Page.reload',{ignoreCache:true});await wait('Governed EDT Activation');
 const click=async(text:string,double=false)=>evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});b.click();${double?'b.click();':''}})()`);
 const field=async(selector:string,value:string)=>evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(i instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 const confirm=async()=>evaluate("document.querySelector('main input[type=checkbox]').click()");
 await wait('Server-derived candidate');
 assert.equal(await evaluate("document.querySelector('main label:nth-of-type(2) input').value"),'intake-saved');
 const initialReads=reads;assert.ok(initialReads>0);
 await evaluate("document.querySelector('main details').open=true");
 await field('main label:first-of-type input','');
 await click('Reopen saved activation evidence');await wait('Enter an authorized project and saved Intake ID');assert.equal(reads,initialReads);
 await field('main label:first-of-type input','91');
 await field('main label:nth-of-type(2) input','intake-saved');await click('Reopen saved activation evidence',true);await wait('Server-derived candidate');assert.equal(reads,initialReads+1);await wait('WI-SAVED-C1-L2-HVAC');await wait('No activation request is saved');
 await field('main textarea','Reviewed saved server plan');await confirm();await click('Request director review',true);await wait('fixture saved read unavailable');assert.equal(requests,1);assert.equal(await evaluate("document.body.innerText.includes('Saved activation evidence reopened and verified.')"),false);
 await click('Reopen saved activation evidence');await wait('Saved activation evidence reopened and verified');await wait('request-saved');assert.equal(requests,1);await wait('An assigned Operations Director must approve');
 actor='self';await click('Reopen saved activation evidence');await wait('Approve my own EDT request');assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Approve saved EDT candidate'))"),false);
 actor='director';await click('Reopen saved activation evidence');await wait('Approve saved EDT candidate');await field('main textarea','Independent approval after review');await confirm();mode='stale';await click('Approve saved EDT candidate');await wait('EDT_CANDIDATE_STALE');assert.equal(saved[0].state,'pending');
 mode='good';actor='self';await click('Reopen saved activation evidence');await wait('Approve my own EDT request');
 await field('main textarea','Director confirms own plan');await confirm();await click('Approve my own EDT request',true);await wait('fixture saved read unavailable');assert.equal(approvals,2);await click('Reopen saved activation evidence');await wait('decision-saved');await wait('Saved activation evidence reopened and verified');assert.equal(approvals,2);assert.equal(requests,1);assert.equal(saved[0].decidedById,saved[0].requestedById);
 mode='denied';await click('Reopen saved activation evidence');await wait('fixture access denied');assert.equal(await evaluate("document.body.innerText.includes('decision-saved')"),false);mode='wrong';await click('Reopen saved activation evidence');await wait('another project');mode='good';await click('Reopen saved activation evidence');await wait('decision-saved');
 await cdp('Page.reload',{ignoreCache:true});await wait('Governed EDT Activation');assert.equal(await evaluate("document.querySelector('main label:nth-of-type(2) input').value"),'intake-saved');await wait('decision-saved');assert.equal(approvals,2);
 await cdp('Page.navigate',{url:'http://127.0.0.1:3175/edt-activation?projectId=91&intakeId=intake-saved&review=1'});
 await wait('decision-saved');assert.equal(approvals,2);assert.equal(requests,1);
 mode='slow';await click('Reopen saved activation evidence');await delay(40);await field('main label:first-of-type input','92');await delay(650);assert.equal(await evaluate("document.body.innerText.includes('decision-saved')"),false);mode='good';
 await cdp('Page.navigate',{url:'http://127.0.0.1:3175/all-tools'});await wait('Search tools, tasks, and purposes');await field('#all-tools-search','Governed EDT Activation');await delay(100);await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Governed EDT Activation')).click()");await wait('Governed EDT Activation');
 await evaluate("localStorage.setItem('bimlog-lang','es')");await cdp('Page.reload',{ignoreCache:true});await wait('Activación EDT controlada');await evaluate("document.querySelector('main details').open=true");await field('main label:first-of-type input','91');await field('main label:nth-of-type(2) input','intake-saved');await click('Reabrir evidencia de activación guardada');await wait('decision-saved');
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);const screenshot=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(output,'edt-activation-mobile.png'),Buffer.from(screenshot.result.data,'base64'));assert.deepEqual(runtimeErrors,[]);
 reportResult={suite:'edt-activation-local-browser',fixtureOnly:true,invalidNoRead:true,doubleReadOne:true,doubleRequestOne:true,requestKnownReceiptReadOnlyRetry:true,jobOperationsLinkAutoRead:true,directorSelfApprovalReopened:true,staleActionable:true,doubleApprovalOne:true,approvalKnownReceiptReadOnlyRetry:true,scopeDenialRecovery:true,refreshReopen:true,delayedScopeResponseIgnored:true,allToolsDiscoverable:true,spanish390NoOverflow:true,requests,approvals,reads,runtimeErrors};

}finally{
  if(socket?.readyState===WebSocket.OPEN){socket.send(JSON.stringify({id:++seq,method:'Browser.close'}));if(browser.exitCode===null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),delay(5000)]);socket.close();}if(browser.exitCode===null)browser.kill();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));if(profile!==path.resolve(os.tmpdir(),`bimlog-edt-activation-browser-${process.pid}`))throw new Error('Task profile identity mismatch');await delay(1000);fs.rmSync(profile,{recursive:true,force:true,maxRetries:20,retryDelay:150});
}
fs.writeFileSync(path.join(output,'edt-activation-local-browser.json'),`${JSON.stringify(reportResult,null,2)}\n`);console.log(JSON.stringify(reportResult,null,2));



