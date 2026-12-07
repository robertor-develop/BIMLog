import crypto from "node:crypto";
import {pool} from "@workspace/db";
import {initializeJobIntake} from "./job-intake-service";
import {BIMTECH_SETUP_MODULES,BimtechSetupPackageError,validateBimtechSetupPackage} from "./bimtech-setup-package";
import {waitForBimtechSetupPackageMigration} from "./bimtech-setup-package-migration";
import {waitForJobIntakeMigration} from "./job-intake-migration";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function positive(value:unknown,field:string){const parsed=Number(value);if(!Number.isSafeInteger(parsed)||parsed<=0)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_TARGET",`${field} is invalid.`);return parsed;}
async function event(client:any,input:{importId:string;projectId:number;actorUserId:number;eventType:string;evidence?:unknown}){await client.query("INSERT INTO bimtech_setup_package_events(id,import_id,project_id,actor_user_id,event_type,evidence) VALUES($1,$2,$3,$4,$5,$6::jsonb)",[crypto.randomUUID(),input.importId,input.projectId,input.actorUserId,input.eventType,JSON.stringify(input.evidence??{})]);}
export async function persistBimtechSetupModules(client:any,input:{importId:string;companyId:number;projectId:number;actorUserId:number;packageJson:any}){
 const manifestModules = new Map((input.packageJson?.manifest?.modules ?? []).map((row:any) => [row.key, row]));
 for (const moduleKey of BIMTECH_SETUP_MODULES) {
  const manifest:any = manifestModules.get(moduleKey);
  if (!manifest) throw new BimtechSetupPackageError(409, "BIMTECH_PACKAGE_MODULE_MANIFEST_MISSING", `The approved package has no manifest entry for ${moduleKey}.`);
  const payload = input.packageJson?.modules?.[moduleKey] ?? null;
  const inserted = await client.query(
   `INSERT INTO bimtech_setup_package_module_records(id,import_id,company_id,project_id,module_key,module_status,source_sha256,payload,imported_by_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
    ON CONFLICT(import_id,module_key) DO NOTHING RETURNING id`,
   [crypto.randomUUID(), input.importId, input.companyId, input.projectId, moduleKey, manifest.status, manifest.sha256,
    payload === null ? null : JSON.stringify(payload), input.actorUserId],
  );
  if (!inserted.rowCount) {
   const existing = (await client.query(
    `SELECT module_status,source_sha256,payload IS NOT DISTINCT FROM $5::jsonb AS payload_matches FROM bimtech_setup_package_module_records
     WHERE import_id=$1 AND company_id=$2 AND project_id=$3 AND module_key=$4`,
    [input.importId, input.companyId, input.projectId, moduleKey, payload === null ? null : JSON.stringify(payload)],
   )).rows[0];
   if (!existing || existing.module_status !== manifest.status || existing.source_sha256 !== manifest.sha256 || existing.payload_matches !== true) {
    throw new BimtechSetupPackageError(409, "BIMTECH_PACKAGE_MODULE_REPLAY_CONFLICT", `Stored ${moduleKey} data does not match this approved package.`);
   }
  }
 }
 return [...BIMTECH_SETUP_MODULES];
}
export function previewBimtechSetupPackage(raw:unknown){return validateBimtechSetupPackage(raw).preview;}
export async function stageBimtechSetupPackage(input:{actorUserId:number;companyId:number;projectId:unknown;raw:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId"),validated=validateBimtechSetupPackage(input.raw),p=validated.preview,client=await pool.connect();
 try{await client.query("BEGIN");const scoped=(await client.query("SELECT p.id FROM projects p JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=$2 AND pm.status='active' JOIN users u ON u.id=$2 WHERE p.id=$1 AND u.company_id=$3 FOR UPDATE OF p",[projectId,input.actorUserId,input.companyId])).rows[0];if(!scoped)throw new BimtechSetupPackageError(403,"BIMTECH_PACKAGE_PROJECT_ACCESS","Active same-company project membership is required.");
 const conflicting=(await client.query("SELECT id,content_sha256 FROM bimtech_setup_package_imports WHERE project_id=$1 AND source_export_id=$2 FOR UPDATE",[projectId,p.exportId])).rows[0];if(conflicting&&conflicting.content_sha256!==p.contentSha256)throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_EXPORT_CONFLICT","This BIMTECH export identity is already bound to different content.");
 const existing=(await client.query("SELECT * FROM bimtech_setup_package_imports WHERE project_id=$1 AND content_sha256=$2 FOR UPDATE",[projectId,p.contentSha256])).rows[0];if(existing){await client.query("COMMIT");return{importId:existing.id,status:existing.status,idempotent:true,preview:existing.preview_json};}
 const newer=(await client.query("SELECT source_revision FROM bimtech_setup_package_imports WHERE project_id=$1 AND source_project_id=$2 AND status IN('mapped','applied') ORDER BY source_revision DESC LIMIT 1",[projectId,p.project.id])).rows[0];if(newer&&Number(newer.source_revision)>=p.project.revision)throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_REVISION_STALE","A same or newer BIMTECH project revision is already accepted.");
 const id=crypto.randomUUID();await client.query("INSERT INTO bimtech_setup_package_imports(id,company_id,project_id,source_organization_id,source_project_id,source_export_id,source_revision,content_sha256,package_sha256,package_json,preview_json,requested_by_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12)",[id,input.companyId,projectId,p.project.organizationId,p.project.id,p.exportId,p.project.revision,p.contentSha256,p.packageSha256,JSON.stringify(validated.package),JSON.stringify(p),input.actorUserId]);await event(client,{importId:id,projectId,actorUserId:input.actorUserId,eventType:"bimtech_package_staged",evidence:{contentSha256:p.contentSha256,sourceProjectId:p.project.id,sourceRevision:p.project.revision}});await client.query("COMMIT");return{importId:id,status:"staged",idempotent:false,preview:p};
 }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
export async function listBimtechSetupPackages(input:{actorUserId:number;companyId:number;projectId:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId");const result=await pool.query(`SELECT i.id,i.source_project_id "sourceProjectId",i.source_export_id "sourceExportId",i.source_revision "sourceRevision",i.content_sha256 "contentSha256",i.status,i.target_intake_id "targetIntakeId",i.preview_json preview,i.mappings_json mappings,i.created_at "createdAt",i.applied_at "appliedAt" FROM bimtech_setup_package_imports i JOIN project_members pm ON pm.project_id=i.project_id AND pm.user_id=$2 AND pm.status='active' WHERE i.project_id=$1 AND i.company_id=$3 ORDER BY i.created_at DESC LIMIT 50`,[projectId,input.actorUserId,input.companyId]);return result.rows;
}
export async function mapBimtechSetupPackage(input:{actorUserId:number;companyId:number;projectId:unknown;importId:unknown;mappings:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId"),importId=String(input.importId??"");if(!UUID.test(importId))throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_IMPORT_ID","Import identity is invalid.");const rows=Array.isArray(input.mappings)?input.mappings:[];if(rows.length>500)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_MAPPING_LIMIT","At most 500 user mappings are accepted.");
 const normalized=rows.map((row:any)=>({sourceUserId:String(row?.sourceUserId??""),targetUserId:positive(row?.targetUserId,"targetUserId")}));if(normalized.some(row=>!UUID.test(row.sourceUserId))||new Set(normalized.map(row=>row.sourceUserId)).size!==normalized.length)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_MAPPING_INVALID","Source user mappings must be unique BIMTECH UUIDs.");
 const client=await pool.connect();try{await client.query("BEGIN");const record=(await client.query("SELECT * FROM bimtech_setup_package_imports WHERE id=$1 AND project_id=$2 AND company_id=$3 FOR UPDATE",[importId,projectId,input.companyId])).rows[0];if(!record)throw new BimtechSetupPackageError(404,"BIMTECH_PACKAGE_IMPORT_NOT_FOUND","Staged package not found.");if(record.status==="applied")throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_ALREADY_APPLIED","Applied package mappings are immutable.");
 const sourceIds=[...new Set((record.package_json?.modules?.team?.assignments??[]).map((row:any)=>String(row.user_id)))];for(const row of normalized)if(!sourceIds.includes(row.sourceUserId))throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_MAPPING_SOURCE","Mapping references a user outside the package.");
 for(const row of normalized){const target=(await client.query("SELECT u.id FROM users u JOIN project_members pm ON pm.user_id=u.id AND pm.project_id=$2 AND pm.status='active' WHERE u.id=$1 AND u.company_id=$3",[row.targetUserId,projectId,input.companyId])).rows[0];if(!target)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_MAPPING_TARGET","Every target user must be an active member of this BIMLog project.");}
 const mapping={users:normalized};await client.query("UPDATE bimtech_setup_package_imports SET mappings_json=$2::jsonb,status='mapped',updated_at=now() WHERE id=$1",[importId,JSON.stringify(mapping)]);await event(client,{importId,projectId,actorUserId:input.actorUserId,eventType:"bimtech_package_mapped",evidence:{mappedUsers:normalized.length,sourceUsers:sourceIds.length}});await client.query("COMMIT");return{importId,status:"mapped",mappings:mapping,unmappedSourceUsers:sourceIds.filter((id:string)=>!normalized.some(row=>row.sourceUserId===id))};}catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
export async function applyBimtechSetupPackage(input:{actorUserId:number;companyId:number;projectId:unknown;importId:unknown;confirmed:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId"),importId=String(input.importId??"");if(input.confirmed!==true)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_CONFIRMATION","Explicit confirmation is required.");if(!UUID.test(importId))throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_IMPORT_ID","Import identity is invalid.");
 const record=(await pool.query("SELECT * FROM bimtech_setup_package_imports WHERE id=$1 AND project_id=$2 AND company_id=$3",[importId,projectId,input.companyId])).rows[0];if(!record)throw new BimtechSetupPackageError(404,"BIMTECH_PACKAGE_IMPORT_NOT_FOUND","Staged package not found.");if(record.status==="applied")return{importId,status:"applied",targetIntakeId:record.target_intake_id,idempotent:true,importedModules:[...BIMTECH_SETUP_MODULES],intakeHref:`/projects/${projectId}/intake`,activationPerformed:false};
 const required=["project","scope","controlReference","executionPlan"];const unavailable=new Map((record.preview_json?.modules??[]).map((row:any)=>[row.key,row.status]));const missing=required.filter(key=>unavailable.get(key)!=="INCLUDED");if(missing.length)throw new BimtechSetupPackageError(422,"BIMTECH_PACKAGE_READINESS","Required setup modules are incomplete: "+missing.join(", ")+".");
 const assignments: Array<{ user_id: string }> = record.package_json?.modules?.team?.assignments ?? [];
 const sourceUsers = [...new Set(assignments.map(row => row.user_id))];
 let idempotent = false;
 const intakeResult = await initializeJobIntake({
  actorUserId: input.actorUserId,
  projectId,
  beforeCommit: async (client, intakeId) => {
   const locked = (await client.query(
    "SELECT status,target_intake_id,mappings_json FROM bimtech_setup_package_imports WHERE id=$1 AND project_id=$2 AND company_id=$3 FOR UPDATE",
    [importId, projectId, input.companyId],
   )).rows[0];
   if (!locked) throw new BimtechSetupPackageError(404, "BIMTECH_PACKAGE_IMPORT_NOT_FOUND", "Staged package not found.");
   if (locked.status === "applied") {
    idempotent = true;
    return;
   }
   const competingImport = await client.query(
    `SELECT 1 FROM bimtech_setup_package_imports
     WHERE company_id=$1 AND project_id=$2 AND status='applied' AND id<>$3
       AND (source_organization_id<>$4 OR source_project_id<>$5 OR source_revision >= $6)
     LIMIT 1`,
    [input.companyId, projectId, importId, record.source_organization_id, record.source_project_id, record.source_revision],
   );
   if (competingImport.rowCount) {
    throw new BimtechSetupPackageError(
     409, "BIMTECH_PACKAGE_DESTINATION_CONFLICT",
     "This BIMLog project is already linked to a different BIMTECH project or to the same or a newer revision.",
    );
   }
   const verifiedMappings = await client.query<{ source_user_id: string; target_user_id: number }> (
    `WITH candidates AS (
       SELECT link."sourceUserId" AS source_user_id, link."targetUserId" AS target_user_id
       FROM bimtech_setup_package_imports prior
       CROSS JOIN LATERAL jsonb_to_recordset(COALESCE(prior.mappings_json->'users', '[]'::jsonb))
         AS link("sourceUserId" text, "targetUserId" integer)
       WHERE prior.company_id=$1 AND prior.project_id=$2 AND prior.source_organization_id=$3
         AND prior.source_project_id=$4 AND (prior.status='applied' OR prior.id=$5)
         AND link."sourceUserId"=ANY($6::text[])
     ), resolved AS (
       SELECT source_user_id, MIN(target_user_id) AS target_user_id
       FROM candidates GROUP BY source_user_id
       HAVING COUNT(DISTINCT target_user_id)=1
     )
     SELECT r.source_user_id, r.target_user_id
     FROM resolved r
     WHERE EXISTS (
       SELECT 1 FROM project_members pm
       WHERE pm.project_id=$2 AND pm.status='active' AND pm.user_id=r.target_user_id
     )`,
    [input.companyId, projectId, record.source_organization_id, record.source_project_id, importId, sourceUsers],
   );
   const targets = new Map(verifiedMappings.rows.map(row => [row.source_user_id, row.target_user_id]));
   const unresolved = sourceUsers.filter(id => !targets.has(id));
   if (unresolved.length) {
    throw new BimtechSetupPackageError(422, "BIMTECH_PACKAGE_USER_MAPPING_REQUIRED",
     `No unambiguous active BIMLog project membership is linked to BIMTECH user ID(s): ${unresolved.join(", ")}. Check the integration identity bindings.`);
   }
   const mappings = { users: sourceUsers.map(sourceUserId => ({ sourceUserId, targetUserId: targets.get(sourceUserId) })) };
   await persistBimtechSetupModules(client,{importId,companyId:input.companyId,projectId,actorUserId:input.actorUserId,packageJson:record.package_json});
   await client.query(
    "UPDATE bimtech_setup_package_imports SET status='applied',target_intake_id=$2,applied_by_id=$3,mappings_json=$4::jsonb,applied_at=now(),updated_at=now() WHERE id=$1",
    [importId, intakeId, input.actorUserId, JSON.stringify(mappings)],
   );
   await event(client, {
    importId, projectId, actorUserId: input.actorUserId, eventType: "bimtech_package_linked_to_intake",
     evidence: {intakeId, contentSha256: record.content_sha256, importedModules: BIMTECH_SETUP_MODULES, activationPerformed: false},
   });
  },
 });
  return {importId, status:"applied", targetIntakeId:intakeResult.id, idempotent, importedModules:[...BIMTECH_SETUP_MODULES], intakeHref:`/projects/${projectId}/intake`, activationPerformed:false};
}
