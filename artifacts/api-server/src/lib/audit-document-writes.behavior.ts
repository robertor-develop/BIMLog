import assert from "node:assert/strict";
import express from "express";
import {randomUUID} from "node:crypto";
const target=new URL(process.env.PROD_DATABASE_URL??"postgres://invalid/invalid");
if(target.hostname!=="127.0.0.1"||target.port!=="55439"||target.pathname!=="/bimlog_p147_fixture")throw new Error("Only the task-owned P147 local fixture is permitted");
process.env.JWT_SECRET="local-p147-fixture-only";
const isolatedSchema='audit_'+randomUUID().replaceAll('-','');
target.searchParams.set('options','-c search_path='+isolatedSchema+',public');
process.env.PROD_DATABASE_URL=target.toString();
const {pool}=await import("@workspace/db");
const {signToken}=await import("../middlewares/auth");
await pool.query("CREATE SCHEMA "+isolatedSchema);
const {getTableColumns,getTableName}=await import('drizzle-orm');
const schema=await import('@workspace/db/schema');
for(const table of [schema.submittalReportsTable,schema.submittalItemsTable,schema.transmittalsTable,schema.transmittalItemsTable,schema.activityLogTable,schema.configOptionsTable,schema.projectsTable,schema.companiesTable,schema.usersTable,schema.projectMembersTable,schema.filesTable,schema.notificationsTable,schema.rfiResponsesTable,schema.rfiBallInCourtHistoryTable,schema.rfisTable,schema.submittalsTable,schema.emailLogTable,schema.adminActionsLogTable,schema.rfiViewEventsTable,schema.submittalViewEventsTable,schema.projectCompanyBindingVersionsTable,schema.namingConventionsTable]){
 const columns=Object.values(getTableColumns(table)).map(col=>'"'+col.name+'" '+(col.name==='id'?'serial primary key':col.getSQLType()+(['created_at','updated_at','viewed_at','sent_at'].includes(col.name)?' default now()':'')));
 await pool.query('CREATE TABLE IF NOT EXISTS '+isolatedSchema+'."' + getTableName(table) + '" ('+columns.join(',')+')');
}
await pool.query('ALTER TABLE config_options ADD COLUMN IF NOT EXISTS label text, ADD COLUMN IF NOT EXISTS label_es text, ADD COLUMN IF NOT EXISTS meta json');
const marker=`p147-${randomUUID()}`,company=(await pool.query("INSERT INTO companies(name) VALUES($1) RETURNING id",[marker])).rows[0];
const make=async(name:string,admin=false)=>(await pool.query("INSERT INTO users(email,full_name,company_id,is_super_admin) VALUES($1,$2,$3,$4) RETURNING id,email",[`${marker}-${name}@example.test`,name,company.id,admin])).rows[0];
const leader=await make("leader"),director=await make("director"),admin=await make("admin",true),inactive=await make("inactive");
const projects=(await pool.query("INSERT INTO projects(created_by_id,code,name,status) VALUES($1,'P147','Activation fixture','active'),($1,'OTHER','Foreign fixture','active') RETURNING id",[admin.id])).rows;const project=projects[0].id,foreign=projects[1].id;

const reader=await make('reader'),sub=await make('sub'),writer=await make('writer');
for (const [user,role] of [[reader,'read_only'],[sub,'subcontractor'],[writer,'drafter'],[leader,'project_admin']] as const)
 await pool.query("INSERT INTO project_members(project_id,user_id,role,status) VALUES($1,$2,$3,'active')",[project,user.id,role]);
for(const [role,permission] of [['drafter','write'],['project_admin','admin'],['read_only','read'],['subcontractor','read']])
 await pool.query("INSERT INTO config_options(category,value,label,label_es,meta) SELECT 'member_role',$1,$1,$1,$2::jsonb WHERE NOT EXISTS(SELECT 1 FROM config_options WHERE category='member_role' AND value=$1)",[role,JSON.stringify({permission})]);
const report=(await pool.query("INSERT INTO submittal_reports(project_id,uploaded_by_id,file_name) VALUES($1,$2,'fixture') RETURNING id",[project,leader.id])).rows[0].id;
const item=(await pool.query("INSERT INTO submittal_items(project_id,report_id,description) VALUES($1,$2,'original') RETURNING id",[project,report])).rows[0].id;
const tx=(await pool.query("INSERT INTO transmittals(project_id,number,title,sent_by_id,status) VALUES($1,'T-1','Fixture',$2,'draft') RETURNING id",[project,leader.id])).rows[0].id;
const app=express();app.use(express.json());
app.use('/api/v1',(await import('../routes/submittal_reports')).default);
app.use('/api/v1',(await import('../routes/transmittals')).default);
app.use('/api/v1',(await import('../routes/admin')).default);
app.use('/api/v1',(await import('../routes/rfis')).default);
app.use('/api/v1',(await import('../routes/submittals')).default);
const {sendActivityPdf}=await import('../routes/activity');
app.get('/fixture-report',(req,res)=>{
 try {
  const rows = req.query.fail ? [new Proxy({}, {get(){throw new Error('synthetic drawing error')}})] : [];
  sendActivityPdf(res,{project:{id:project,code:"QA",name:"Fixture"},companyName:"QA",rows:rows as never[],totalRows:rows.length,query:{}});
 } catch {res.status(500).json({error:'Could not draw report'});}
});
const server=app.listen(0,'127.0.0.1');
await new Promise<void>(resolve=>server.once('listening',resolve));
const address=server.address();assert.ok(address&&typeof address!=='string');
const patch=`submittal-reports/${report}/items/${item}`,ack=`transmittals/${tx}/acknowledge`;
const send=async(user:typeof leader,path:string)=>{
 const token=signToken({userId:user.id,email:user.email,fullName:'Fixture member',companyId:company.id,companyName:marker});
 const response=await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${project}/${path}`,{
  method:path.startsWith('submittal')?'PATCH':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:JSON.stringify({description:'edited',submittalStatus:'approved',recipientName:'Partner'})});
 const result=await response.json() as {error?:string;acknowledgedBy?:string;recordedBy?:string;acknowledgedAt?:string};
 if(path===ack && response.ok && user===leader){
  assert.equal(result.acknowledgedBy,"Partner");assert.equal(result.recordedBy,"leader");assert.ok(result.acknowledgedAt);
  const headers={Authorization:'Bearer '+token};
  const base=`http://127.0.0.1:${address.port}/api/v1/projects/${project}/transmittals`;
  const register=await (await fetch(base,{headers})).json() as typeof result[];
  assert.equal(register[0]?.acknowledgedBy,"Partner");assert.equal(register[0]?.recordedBy,"leader");
  assert.equal(register[0]?.acknowledgedAt,result.acknowledgedAt);
  const pdf=await fetch(base+'/'+tx+'/export',{headers});assert.equal(pdf.status,200);
  const bytes=Buffer.from(await pdf.arrayBuffer());assert.equal(bytes.subarray(0,4).toString(),'%PDF');
  if(process.env.A7_RECEIPT_DIR){
    const fs=await import("node:fs");
    fs.writeFileSync(process.env.A7_RECEIPT_DIR+"/receipt.pdf",bytes);
    fs.writeFileSync(process.env.A7_RECEIPT_DIR+"/register.json",JSON.stringify(register));
  }
 }
 console.log(user.id,path,response.status,result.error??'');return response.status;
};
try {
 const reportUrl=`http://127.0.0.1:${address.port}/fixture-report`;
 const failed=await fetch(reportUrl+'?fail=1');
 assert.equal(failed.status,500);assert.deepEqual(await failed.json(),{error:'Could not draw report'});
 const successful=await fetch(reportUrl);assert.equal(successful.status,200);
 assert.equal(Buffer.from(await successful.arrayBuffer()).subarray(0,4).toString(),'%PDF');
 console.log('PASS forced rendering failure before download, subsequent PDF served');
 await pool.query("INSERT INTO project_members(project_id,user_id,role,status) VALUES($1,$2,'project_admin','removed')",[project,director.id]);
 for (const path of [patch,ack,'rfis/1/responses']) {
  const signedOut=await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${project}/${path}`,{method:path===patch?'PATCH':'POST'});
  assert.equal(signedOut.status,401);
 }
 for(const user of [reader,sub,inactive,director])for(const path of [patch,ack,'rfis/1/responses'])assert.equal(await send(user,path),403);
 assert.equal((await pool.query('SELECT description FROM submittal_items WHERE id=$1',[item])).rows[0].description,'original');
 assert.equal(await send(writer,patch),200);
 assert.equal(await send(leader,ack),409);
 assert.equal(await send(leader,'transmittals/2147483600/acknowledge'),404);
 await pool.query("UPDATE transmittals SET status='sent',sent_at=now(),sent_to='[{\"name\":\"Partner\"}]' WHERE id=$1",[tx]);
 assert.deepEqual((await Promise.all([send(leader,ack),send(leader,ack)])).sort(),[200,409]);
 const logs=(await pool.query('SELECT * FROM activity_log WHERE project_id=$1 ORDER BY id',[project])).rows;
 assert.equal(logs.length,2);assert.equal(logs[0].user_id,writer.id);
 const change=JSON.parse(logs[0].details);assert.equal(change.before.description,'original');assert.equal(change.after.description,'edited');
 assert.equal(logs[1].user_id,leader.id);assert.equal(logs[1].action_type,'acknowledge');assert.ok(logs[1].created_at);
 await pool.query("UPDATE transmittals SET status='cancelled',acknowledged_at=null WHERE id=$1",[tx]);
 assert.equal(await send(leader,ack),409);
 await pool.query("UPDATE transmittals SET status='failed' WHERE id=$1",[tx]);
 assert.equal(await send(leader,ack),409);
 await pool.query("UPDATE transmittals SET status='sent',sent_to=$2 WHERE id=$1",[tx,JSON.stringify([{userId:reader.id}])]);
 assert.equal(await send(sub,ack),403);assert.equal(await send(leader,ack),403);assert.equal(await send(reader,ack),200);
 await pool.query("ALTER TABLE activity_log ADD CONSTRAINT reject_fixture CHECK (action_type <> 'update') NOT VALID");
 await pool.query("UPDATE submittal_items SET description='rollback' WHERE id=$1",[item]);
 assert.equal(await send(writer,patch),500);
 assert.equal((await pool.query('SELECT description FROM submittal_items WHERE id=$1',[item])).rows[0].description,'rollback');
 const get=async(user:typeof leader,path:string,expected=200,method="GET")=>{
  const token=signToken({userId:user.id,email:user.email,fullName:'Fixture member',companyId:company.id,companyName:marker});
  const response=await fetch(`http://127.0.0.1:${address.port}/api/v1/${path}`,{method,headers:{Authorization:'Bearer '+token}});
  const body=await response.text();assert.equal(response.status,expected,path+' '+body.slice(0,120));return body;
 };
 for(const path of ['projects','projects-list','activity','email-log','actions-log','overview','users','companies']){
  const uri='admin/'+path;
  await get(reader,uri,403);
  const scoped=await get(leader,uri);
  assert.equal(scoped,await get(leader,uri+'?scope=all'));
  assert.ok(!scoped.includes('Foreign fixture'));assert.ok(!scoped.includes(inactive.email));
  const all=await get(admin,uri);
  if(path==='projects-list')assert.ok(all.includes('Foreign fixture'));
  console.log('PASS scoped',path);
 }
 await pool.query(`CREATE TABLE telegram_rfi_notification_source_events(id text,canonical_event_id text UNIQUE,company_id int,project_id int,rfi_id int,event_key text,actor_user_id int,requesting_user_only boolean,safe_details jsonb);
 CREATE TABLE telegram_rfi_notification_source_history(id text,source_event_id text,from_state text,to_state text,reason text,safe_details jsonb);
 INSERT INTO config_options(category,value) VALUES('rfi_status','responded'),('rfi_status','closed')`);
 const reviewDocument=async(path:string,body:object,expected:number)=>{
  const token=signToken({userId:leader.id,email:leader.email,fullName:'Leader',companyId:company.id,companyName:marker});
  const response=await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${project}/${path}`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.text();assert.equal(response.status,expected,'notice '+path+' '+result.slice(0,180));
 };
 await pool.query("ALTER TABLE activity_log DROP CONSTRAINT reject_fixture");
 const edited=(await pool.query("INSERT INTO submittals(project_id,number,status,submitted_by_id) VALUES($1,'SUB-EDIT','submitted',$2) RETURNING id,updated_at",[project,writer.id])).rows[0];
 await pool.query("INSERT INTO activity_log(project_id,user_id,action_type,entity_type,entity_id) VALUES($1,$2,'update','submittal',$3)",[project,leader.id,edited.id]);
 const approveEdit={expectedUpdatedAt:new Date(edited.updated_at.getTime()-edited.updated_at.getTimezoneOffset()*60000).toISOString(),reviewDecision:'approved'};
 await reviewDocument('submittals/'+edited.id+'/respond',approveEdit,403);
 assert.equal((await pool.query('SELECT review_decision FROM submittals WHERE id=$1',[edited.id])).rows[0].review_decision,null);
 const reviewed=(await pool.query("INSERT INTO submittals(project_id,number,status,submitted_by_id) VALUES($1,'SUB-7','submitted',$2) RETURNING id,updated_at",[project,writer.id])).rows[0];
 const question=(await pool.query("INSERT INTO rfis(project_id,number,status,created_by_id) VALUES($1,'RFI-7','open',$2) RETURNING id",[project,writer.id])).rows[0];
 await reviewDocument('submittals/'+reviewed.id+'/respond',{expectedUpdatedAt:new Date(reviewed.updated_at.getTime()-reviewed.updated_at.getTimezoneOffset()*60000).toISOString(),reviewDecision:'revise_resubmit'},200);
 await reviewDocument('rfis/'+question.id+'/responses',{responseText:'Fixture answer'},201);
 const notices=(await pool.query('SELECT action_url FROM notifications WHERE project_id=$1 AND user_id=$2 ORDER BY id',[project,writer.id])).rows;
 assert.deepEqual(notices.map(n=>n.action_url),[`/projects/${project}/submittals?submittal=${reviewed.id}`,`/projects/${project}/rfis?rfi=${question.id}`]);
 console.log('PASS two decisions, one notice per author with exact record links');
 const guest=(await pool.query("INSERT INTO companies(name) VALUES('Guest') RETURNING id")).rows[0];
 await pool.query('UPDATE users SET company_id=$1 WHERE id=$2',[guest.id,reader.id]);
 for(const table of ['rfis','submittals']){
  const [local,other]=(await pool.query('INSERT INTO '+table+'(project_id) VALUES($1),($2) RETURNING id',[project,foreign])).rows;
  const path=`projects/${project}/${table}/`;
  for(const actor of [reader,leader])await get(actor,path+local.id+'/view',200,'POST');
  assert.deepEqual(JSON.parse(await get(reader,path+local.id+'/viewed-by')).map((e:any)=>e.userId),[reader.id]);
  assert.equal(JSON.parse(await get(leader,path+local.id+'/viewed-by')).length,2);
  await get(reader,path+other.id+'/viewed-by',404);
  await get(reader,path+other.id+'/view',404,'POST');
  console.log('PASS owner and guest viewer history',table);
 }
 console.log('PASS audited document permissions, scoped misses, draft rejection and concurrent acknowledgment');
}finally{server.closeAllConnections();server.close();await pool.query('DROP SCHEMA '+isolatedSchema+' CASCADE');await pool.end()}
