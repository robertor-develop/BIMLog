import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
// @ts-expect-error The repository's test runtime includes pg without its optional declaration package.
import {Pool} from "pg";

const target = new URL(process.env.PROD_DATABASE_URL ?? "postgres://invalid/invalid");
if (target.hostname !== "127.0.0.1" || target.port !== "55450" || target.pathname !== "/bimlog_bsp01_prue01")
 throw new Error("PRUE-01 persistence evidence requires the dedicated loopback-only BSP-01 database.");
const fixturePath = process.env.BIMLOG_BSP01_FIXTURE;
if (!fixturePath) throw new Error("BIMLOG_BSP01_FIXTURE is required.");
const raw = fs.readFileSync(fixturePath);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex").toUpperCase(), "BF24595610D163206FEED2DB2A849247DC80E0015E7026C017E13DF9FFC551E3");
const packageJson = JSON.parse(raw.toString("utf8"));
const pool = new Pool({connectionString:process.env.PROD_DATABASE_URL});
const client = await pool.connect();
try {
 await client.query(`CREATE TABLE companies(id integer PRIMARY KEY);CREATE TABLE users(id integer PRIMARY KEY);CREATE TABLE projects(id integer PRIMARY KEY);CREATE TABLE job_intakes(id text PRIMARY KEY);`);
 await client.query(`INSERT INTO companies VALUES(1);INSERT INTO users VALUES(1);INSERT INTO projects VALUES(1);`);
 process.env.NODE_ENV = "test";
 const {waitForBimtechSetupPackageMigration} = await import("./bimtech-setup-package-migration");
 const {persistBimtechSetupModules} = await import("./bimtech-setup-package-service");
 const {validateBimtechSetupPackage} = await import("./bimtech-setup-package");
 const validated = validateBimtechSetupPackage(packageJson);
 await waitForBimtechSetupPackageMigration();
 const importId=crypto.randomUUID();
 await client.query(`INSERT INTO bimtech_setup_package_imports(id,company_id,project_id,source_organization_id,source_project_id,source_export_id,source_revision,content_sha256,package_sha256,package_json,preview_json,requested_by_id)
  VALUES($1,1,1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,1)`,[importId,validated.preview.project.organizationId,validated.preview.project.id,validated.preview.exportId,validated.preview.project.revision,validated.preview.contentSha256,validated.preview.packageSha256,JSON.stringify(packageJson),JSON.stringify(validated.preview)]);
 await persistBimtechSetupModules(client,{importId,companyId:1,projectId:1,actorUserId:1,packageJson});
 await persistBimtechSetupModules(client,{importId,companyId:1,projectId:1,actorUserId:1,packageJson});
 const rows=(await client.query(`SELECT module_key,module_status,source_sha256,payload,company_id,project_id FROM bimtech_setup_package_module_records WHERE import_id=$1 ORDER BY module_key`,[importId])).rows;
 assert.equal(rows.length,10,"same-package retry must retain exactly ten rows");
 for(const row of rows){const manifest=packageJson.manifest.modules.find((entry:any)=>entry.key===row.module_key);assert.equal(row.company_id,1);assert.equal(row.project_id,1);assert.equal(row.module_status,manifest.status);assert.equal(row.source_sha256,manifest.sha256);assert.deepEqual(row.payload,packageJson.modules[row.module_key]);}
 assert.equal((await client.query(`SELECT count(*)::int count FROM bimtech_setup_package_module_records WHERE import_id=$1`,[importId])).rows[0].count,10);
 console.log(`BSP01_PRUE01_DATABASE=PASS modules=10 retryRows=10 sha256=${crypto.createHash("sha256").update(raw).digest("hex").toUpperCase()}`);
} finally {client.release();await pool.end();}
