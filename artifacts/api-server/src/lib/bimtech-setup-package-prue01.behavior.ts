import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
// @ts-expect-error The repository's test runtime includes pg without its optional declaration package.
import {Pool} from "pg";

const target = new URL(process.env.PROD_DATABASE_URL ?? "postgres://invalid/invalid");
if (target.hostname !== "127.0.0.1" || target.port !== "55450" ||  !/^\/bimlog_bsp01_prue01(?:_\d{6})?$/.test(target.pathname))
 throw new Error("PRUE-01 persistence evidence requires the dedicated loopback-only BSP-01 database.");
const fixturePath = process.env.BIMLOG_BSP01_FIXTURE;
if (!fixturePath) throw new Error("BIMLOG_BSP01_FIXTURE is required.");
const raw = fs.readFileSync(fixturePath);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex").toUpperCase(), "BF24595610D163206FEED2DB2A849247DC80E0015E7026C017E13DF9FFC551E3");
const packageJson = JSON.parse(raw.toString("utf8"));
const pool = new Pool({connectionString:process.env.PROD_DATABASE_URL});
const client = await pool.connect();
try {
 await client.query(`
 CREATE TABLE activity_log(project_id integer,user_id integer,user_full_name text,user_company_name text,action_type text,entity_type text,entity_id integer,details text);
 CREATE TABLE companies(id integer PRIMARY KEY,name text, retired_at timestamptz, retired_into_company_id integer);
 CREATE TABLE users(id integer PRIMARY KEY,company_id integer,full_name text,email text,is_super_admin boolean default false);
 CREATE TABLE projects(id integer PRIMARY KEY,created_by_id integer,name text,code text,status text,client_name text,client_company text,location text,start_date date,expected_end_date date);
 CREATE TABLE project_members(project_id integer,user_id integer,status text,role text);
 CREATE TABLE config_options(id integer,category text,value text,meta jsonb);
 CREATE TABLE project_directory(id integer,company_id integer,project_id integer);
 CREATE TABLE company_master_catalog_policies(company_id integer,mode text);
 CREATE TABLE files(id integer PRIMARY KEY,file_name text,file_size_bytes bigint,file_type text);
 CREATE TABLE financial_contracts(id text PRIMARY KEY);
 CREATE TABLE financial_contract_versions(id text PRIMARY KEY);
 CREATE TABLE project_cost_nodes(id text PRIMARY KEY);
 INSERT INTO companies(id) VALUES(31),(32);
 INSERT INTO users(id,company_id,full_name,email) VALUES(71,31,'Test Admin','fixture@example.test'),(72,32,'Other','other@example.test');
 INSERT INTO projects(id,created_by_id,name,code,status) VALUES(91,71,'Fixture Project','FIX','active'),(92,72,'Other','OTHER','active');
 INSERT INTO project_members VALUES(91,71,'active','project_admin'),(92,71,'active','project_admin');
 `);
 const {stageBimtechSetupPackage, applyBimtechSetupPackage} = await import("./bimtech-setup-package-service");
 const {initializeJobIntake} = await import("./job-intake-service");
 const scope = {actorUserId:71,companyId:31,projectId:91};
 await (await import("./feature-catalog-migration")).startFeatureCatalogMigration();
 await (await import("./feature-policy-migration")).startFeaturePolicyMigration();
 const current = await initializeJobIntake(scope);
 await assert.rejects(stageBimtechSetupPackage({...scope,projectId:92,raw:packageJson}),{code:"BIMTECH_PACKAGE_PROJECT_ACCESS"});
 const staged = await stageBimtechSetupPackage({...scope,raw:packageJson});
 const importId = staged.importId;
 assert.equal(staged.review.draft.newItems,5);
 assert.equal(staged.review.draft.revision,current.revision);
 assert.ok(staged.review.mappings.length && staged.review.mappings.every(row => row.targetUserId===null));
 const request = {...scope, importId, confirmed:true,reviewedUsers:staged.review.mappings,
   keepExternalReferences:true, reviewedRevision:current.revision};
 await assert.rejects(applyBimtechSetupPackage({...request,confirmed:false}),{code:"BIMTECH_PACKAGE_CONFIRMATION"});
 await assert.rejects(applyBimtechSetupPackage({...request,reviewedUsers:[]}),{code:"BIMTECH_PACKAGE_REVIEW_CHANGED"});
 await assert.rejects(applyBimtechSetupPackage({...request,reviewedRevision:999}),{code:"BIMTECH_PACKAGE_INTAKE_CHANGED"});
 assert.equal((await client.query("SELECT count(*)::int AS n FROM bimtech_setup_package_module_records")).rows[0].n,0);
 const results = await Promise.all([applyBimtechSetupPackage(request),applyBimtechSetupPackage(request)]);
 assert.equal(results.filter(r=>r.idempotent).length,1);
 assert.equal((await stageBimtechSetupPackage({...scope,raw:packageJson})).status,"applied");
 assert.equal((await applyBimtechSetupPackage(request)).idempotent,true);
 assert.equal((await client.query("SELECT * FROM activity_log WHERE project_id=91 AND action_type='import'")).rowCount,1);
 const saved=(await client.query("SELECT * FROM job_intakes WHERE project_id=91")).rows[0];
 assert.equal(saved.revision,current.revision+1);
 assert.equal(saved.data.identity.jobCode,"FIX");
 assert.equal(saved.data.identity.clientName,packageJson.modules.client.record.display_name);
 assert.equal(saved.data.commercial.contracts[0].contractNumber,"PRUEB-001");
 assert.equal(saved.data.scopeItems.length,5);
 assert.equal(staged.review.draft.pricedItems,5);
 assert.ok(saved.data.scopeItems.every((item:any)=>item.billingHourlyRate==="35.006301"));
 assert.equal(saved.data.scopeItems.filter((item:any)=>item.deliverableType==="SLEEVE").length,2);
 assert.equal(saved.data.team.assignments.length,0);
 assert.notEqual(saved.status,"activated");
 assert.equal((await client.query("SELECT count(*)::int n FROM job_intake_events WHERE event_type='bimtech_package_imported'")).rows[0].n,1);
 assert.equal((await client.query("SELECT count(*)::int n FROM project_members WHERE project_id=91")).rows[0].n,1);
 const rows=(await client.query("SELECT module_key,module_status,source_sha256,payload,company_id,project_id FROM bimtech_setup_package_module_records WHERE import_id=$1 ORDER BY module_key",[importId])).rows;
 assert.equal(rows.length,10);
 for(const row of rows){
   const entry=packageJson.manifest.modules.find((m:any)=>m.key===row.module_key);
   assert.equal(row.company_id,31);assert.equal(row.project_id,91);
   assert.equal(row.module_status,entry.status);assert.equal(row.source_sha256,entry.sha256);
   assert.deepEqual(row.payload,packageJson.modules[row.module_key]);
 }
 console.log("BSP01_PRUE01_DATABASE=PASS modules=10 items=5 crossCompanyDenied=true staleDenied=true duplicateRows=0 audit=1");
} finally {client.release();await pool.end();const db=await import("@workspace/db");await db.pool.end();}
