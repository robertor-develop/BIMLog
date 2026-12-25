import crypto from "node:crypto";
import {pool} from "@workspace/db";
import { projectBimtechDraft } from "./bimtech-intake-draft";
import {initializeJobIntake, saveImportedIntakeDraft} from "./job-intake-service";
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
type MappingScope = {
 companyId: number; projectId: number; organizationId: string;
 sourceProjectId: string; importId: string; sourceUsers: string[];
};

async function resolveBimtechTeam(client: Pick<typeof pool, "query">, input: MappingScope) {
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
       SELECT 1 FROM project_members pm JOIN users u ON u.id=pm.user_id AND u.company_id=$1
       WHERE pm.project_id=$2 AND pm.status='active' AND pm.user_id=r.target_user_id
     )`,
    [input.companyId, input.projectId, input.organizationId, input.sourceProjectId, input.importId, input.sourceUsers],
   );
 return new Map(verifiedMappings.rows.map(row => [row.source_user_id, row.target_user_id]));
}

const requiredModules = ["project", "scope", "controlReference", "executionPlan"];

import {packageExecution} from "./bimtech-execution";
import {loadEdtActivationCandidate} from "./edt-engine-activation-candidate";
import {EdtEngineConflict} from "./edt-engine-transaction";
import {normalizeJobIntakeData} from "./job-intake-contract";

// Recovery supplies only missing location classifications. Never replace an
// activated workflow, price, assignment, task, or director decision.
export function recoveryLocations(row: any, pkg: any) {
 if (row?.status !== "activated" || row.activation_summary?.directorApprovalRequired !== true ||
     row.activation_summary.activationMode !== "core" || row.activated_contract_id) return null;
 const saved = normalizeJobIntakeData(row.data);
 const source = projectBimtechDraft(null,pkg).data;
 if (source.identity.currency !== saved.identity.currency) return null;
 const incoming = new Map(source.scopeItems.map(item => [item.id,item]));
 const locations: Record<string,unknown> = {};
 for (const item of saved.scopeItems) {
   if (!item.id.startsWith("BIMTECH-")) continue;
   const line = incoming.get(item.id);
   if (!line || line.name !== item.name || line.plannedHours !== item.plannedHours ||
       line.billingHourlyRate !== item.billingHourlyRate || line.deliverableType !== item.deliverableType) return null;
   incoming.delete(item.id);
   if (item.workPackages.length || row.activation_summary.packageLocations?.[item.id]) continue;
   const location = packageExecution(pkg,item.id)?.snapshot;
   if (!location || !["FLOOR","ZONE","AREA"].includes(location.locationKind)) return null;
   locations[item.id] = location;
 }
 return !incoming.size && Object.keys(locations).length ? locations : null;
}

async function canRecover(client:Pick<typeof pool,"query">, row:any) {
 const result = await client.query(`SELECT 1 FROM job_activation_requests WHERE intake_id=$1
   UNION ALL SELECT 1 FROM job_activation_edt_nodes WHERE intake_id=$1
   UNION ALL SELECT 1 FROM job_activation_tasks t JOIN job_activation_work_items w ON w.id=t.work_item_id
   WHERE w.intake_id=$1 AND (t.status <> 'not_started' OR t.progress_percent <> 0
     OR EXISTS (SELECT 1 FROM job_activation_time_entries e WHERE e.task_id=t.id)
     OR EXISTS (SELECT 1 FROM job_activation_task_deliverables d WHERE d.task_id=t.id)) LIMIT 1`,[row.id]);
 return result.rows.length === 0;
}

async function reviewBimtechImport(client: Pick<typeof pool, "query">, input: MappingScope, validated: ReturnType<typeof validateBimtechSetupPackage>) {
 const { preview } = validated;
 const targets = await resolveBimtechTeam(client, input);
 const mappings = preview.sourceUsers.map(user => ({
  ...user,
  targetUserId: targets.get(user.sourceUserId) ?? null,
 }));
 const mismatch = await client.query(
  `SELECT 1 FROM bimtech_setup_package_imports
   WHERE company_id=$1 AND project_id=$2 AND status='applied' AND id<>$3
     AND (source_organization_id<>$4 OR source_project_id<>$5 OR source_revision >= $6)
   LIMIT 1`,
  [input.companyId, input.projectId, input.importId, input.organizationId, input.sourceProjectId, preview.project.revision],
 );
 const intake = (await client.query("SELECT id,revision,status,data,activation_summary,activated_contract_id FROM job_intakes WHERE project_id=$1 AND company_id=$2",
   [input.projectId,input.companyId])).rows[0];
 const projection = projectBimtechDraft(intake?.data, validated.package, !intake || intake.revision === 1);
 const recovery = recoveryLocations(intake,validated.package);
 const repair = !!recovery && await canRecover(client,intake);
 return {
  draft: { revision: intake?.revision ?? null, repair, locked: intake?.status === "activated" && !repair,
    added: projection.added, hourChanges: projection.hourChanges, pricedItems: projection.pricedItems, preserved: projection.preserved, newItems: projection.newItems },
  mappings,
  missingRequiredModules: requiredModules.filter(key => !preview.modules.some(module => module.key === key && module.status === "INCLUDED")),
  destinationConflict: Boolean(mismatch.rowCount),
 };
}

export function previewBimtechSetupPackage(raw:unknown){return validateBimtechSetupPackage(raw).preview;}
export async function stageBimtechSetupPackage(input:{actorUserId:number;companyId:number;projectId:unknown;raw:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId"),validated=validateBimtechSetupPackage(input.raw),p=validated.preview,client=await pool.connect();
 try{await client.query("BEGIN");const scoped=(await client.query("SELECT p.id FROM projects p JOIN users creator ON creator.id=p.created_by_id JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=$2 AND pm.status='active' JOIN users u ON u.id=$2 WHERE p.id=$1 AND u.company_id=$3 AND p.status<>'archived' AND COALESCE((SELECT company_id FROM project_company_binding_versions WHERE project_id=p.id ORDER BY version DESC LIMIT 1),creator.company_id)=$3 FOR UPDATE OF p",[projectId,input.actorUserId,input.companyId])).rows[0];if(!scoped)throw new BimtechSetupPackageError(403,"BIMTECH_PACKAGE_PROJECT_ACCESS","Active same-company project membership is required.");
 const analyze = (importId: string) => reviewBimtechImport(client, {
  companyId: input.companyId, projectId, organizationId: p.project.organizationId,
  sourceProjectId: p.project.id, importId, sourceUsers: p.sourceUsers.map(user => user.sourceUserId),
 }, validated);
 const conflicting=(await client.query("SELECT id,content_sha256 FROM bimtech_setup_package_imports WHERE project_id=$1 AND source_export_id=$2 FOR UPDATE",[projectId,p.exportId])).rows[0];if(conflicting&&conflicting.content_sha256!==p.contentSha256)throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_EXPORT_CONFLICT","This BIMTECH export identity is already bound to different content.");
 const existing=(await client.query("SELECT * FROM bimtech_setup_package_imports WHERE project_id=$1 AND content_sha256=$2 FOR UPDATE",[projectId,p.contentSha256])).rows[0];if(existing){if(existing.company_id!==input.companyId || existing.source_organization_id!==p.project.organizationId || existing.source_project_id!==p.project.id || existing.source_revision!==p.project.revision || existing.package_sha256!==p.packageSha256)
   throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_METADATA_CONFLICT","The stored package has different source or export metadata.");
 const review=await analyze(existing.id);await client.query("COMMIT");return{importId:existing.id,status:existing.status,idempotent:true,preview:p,review};}
 const newer=(await client.query("SELECT source_revision FROM bimtech_setup_package_imports WHERE project_id=$1 AND source_project_id=$2 AND status IN('mapped','applied') ORDER BY source_revision DESC LIMIT 1",[projectId,p.project.id])).rows[0];if(newer&&Number(newer.source_revision)>=p.project.revision)throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_REVISION_STALE","A same or newer BIMTECH project revision is already accepted.");
 const id=crypto.randomUUID();await client.query("INSERT INTO bimtech_setup_package_imports(id,company_id,project_id,source_organization_id,source_project_id,source_export_id,source_revision,content_sha256,package_sha256,package_json,preview_json,requested_by_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12)",[id,input.companyId,projectId,p.project.organizationId,p.project.id,p.exportId,p.project.revision,p.contentSha256,p.packageSha256,JSON.stringify(validated.package),JSON.stringify(p),input.actorUserId]);await event(client,{importId:id,projectId,actorUserId:input.actorUserId,eventType:"bimtech_package_staged",evidence:{contentSha256:p.contentSha256,sourceProjectId:p.project.id,sourceRevision:p.project.revision}});const resolution=await analyze(id);await client.query("COMMIT");return{importId:id,status:"staged",idempotent:false,preview:p,review:resolution};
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
export async function applyBimtechSetupPackage(input:{actorUserId:number;companyId:number;projectId:unknown;importId:unknown;confirmed:unknown;reviewedUsers?:unknown;reviewedRevision?:unknown;acceptHourChanges?:unknown;keepExternalReferences?:unknown}){
 await waitForJobIntakeMigration();
 await waitForBimtechSetupPackageMigration();const projectId=positive(input.projectId,"projectId"),importId=String(input.importId??"");if(input.confirmed!==true)throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_CONFIRMATION","Explicit confirmation is required.");if(!UUID.test(importId))throw new BimtechSetupPackageError(400,"BIMTECH_PACKAGE_IMPORT_ID","Import identity is invalid.");
 const record=(await pool.query("SELECT * FROM bimtech_setup_package_imports WHERE id=$1 AND project_id=$2 AND company_id=$3",[importId,projectId,input.companyId])).rows[0];if(!record)throw new BimtechSetupPackageError(404,"BIMTECH_PACKAGE_IMPORT_NOT_FOUND","Staged package not found.");if(record.status==="applied" && input.acceptHourChanges!==true)return{importId,status:"applied",targetIntakeId:record.target_intake_id,idempotent:true,importedModules:record.mappings_json?.locationsOnly ? [] : [...BIMTECH_SETUP_MODULES],intakeHref:`/projects/${projectId}/intake`,activationPerformed:false};
 const unavailable=new Map((record.preview_json?.modules??[]).map((row:any)=>[row.key,row.status]));const missing=requiredModules.filter(key=>unavailable.get(key)!=="INCLUDED");if(missing.length)throw new BimtechSetupPackageError(422,"BIMTECH_PACKAGE_READINESS","Required setup modules are incomplete: "+missing.join(", ")+".");
 const assignments: Array<{ user_id: string }> = record.package_json?.modules?.team?.assignments ?? [];
 const sourceUsers = [...new Set(assignments.map(row => row.user_id))];
 let idempotent = false, locationsOnly = false;
 const intakeResult = await initializeJobIntake({
  actorUserId: input.actorUserId,
  projectId,
  beforeCommit: async (client, intakeId) => {
   const locked = (await client.query(
    "SELECT status,target_intake_id,mappings_json FROM bimtech_setup_package_imports WHERE id=$1 AND project_id=$2 AND company_id=$3 FOR UPDATE",
    [importId, projectId, input.companyId],
   )).rows[0];
   if (!locked) throw new BimtechSetupPackageError(404, "BIMTECH_PACKAGE_IMPORT_NOT_FOUND", "Staged package not found.");
   if (locked.status === "applied" && input.acceptHourChanges === true && !locked.mappings_json?.locationsOnly) {
     if (locked.target_intake_id !== intakeId) throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_INTAKE_CHANGED","The target Intake changed.");
     const row = (await client.query("SELECT * FROM job_intakes WHERE id=$1 AND company_id=$2 AND project_id=$3 FOR UPDATE",
       [intakeId,input.companyId,projectId])).rows[0];
     if (!row || row.status==="activated") throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_INTAKE_CHANGED","Activated Intake is locked.");
     const projection = projectBimtechDraft(row.data,record.package_json,false,true);
     if (!projection.hourChanges.length) { idempotent=true; return; }
     const newer=await client.query("SELECT 1 FROM bimtech_setup_package_imports WHERE company_id=$1 AND project_id=$2 AND status='applied' AND source_revision>$3 LIMIT 1",[input.companyId,projectId,record.source_revision]);
     if (newer.rowCount || row.revision!==input.reviewedRevision)
       throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_INTAKE_CHANGED","Review the latest package and Intake before accepting hours.");
     const data = normalizeJobIntakeData(row.data);
     for (const change of projection.hourChanges) {
       const item=data.scopeItems.find(item=>item.id===change.id);
       if (!item || item.plannedHours!==change.before) throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_INTAKE_CHANGED","The planned hours changed.");
       item.quantity=change.after;
       item.plannedHours=change.after;
     }
     await saveImportedIntakeDraft(client,row,normalizeJobIntakeData({...data,review:{}}),input.actorUserId,importId);
     return;
   }
   if (locked.status === "applied") {
    locationsOnly = locked.mappings_json?.locationsOnly === true;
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
   const targets = await resolveBimtechTeam(client, {
    companyId: input.companyId, projectId, organizationId: record.source_organization_id,
    sourceProjectId: record.source_project_id, importId, sourceUsers,
   });
   const unresolved = sourceUsers.filter(id => !targets.has(id));
   const reviewedImport = input.reviewedUsers !== undefined;
   if (unresolved.length && !(reviewedImport && input.keepExternalReferences === true)) {
    throw new BimtechSetupPackageError(422, "BIMTECH_PACKAGE_USER_MAPPING_REQUIRED",
     `No unambiguous active BIMLog project membership is linked to BIMTECH user ID(s): ${unresolved.join(", ")}. Check the integration identity bindings.`);
   }
   const mappings = { users: sourceUsers.map(sourceUserId => ({ sourceUserId, targetUserId: targets.get(sourceUserId) ?? null })) };
   if (input.reviewedUsers !== undefined) {
    const reviewed = input.reviewedUsers;
    if (!Array.isArray(reviewed) || reviewed.length !== mappings.users.length ||
        !mappings.users.every(user => reviewed.some(row =>
          row?.sourceUserId === user.sourceUserId && row?.targetUserId === user.targetUserId))) {
     throw new BimtechSetupPackageError(409, "BIMTECH_PACKAGE_REVIEW_CHANGED",
      "Project user bindings changed after review. Upload the package again to refresh the review.");
    }
   }
   if (reviewedImport) {
    const row = (await client.query("SELECT * FROM job_intakes WHERE id=$1 AND company_id=$2 AND project_id=$3 FOR UPDATE",
      [intakeId, input.companyId, projectId])).rows[0];
    if (!row || (input.reviewedRevision !== row.revision &&
        !(input.reviewedRevision === null && row.revision === 1))) {
      throw new BimtechSetupPackageError(409, "BIMTECH_PACKAGE_INTAKE_CHANGED", "Job Intake changed or is already active. Refresh the review.");
    }
    if (row.status === "activated") {
      const locations = recoveryLocations(row,record.package_json);
      if (!locations || row.revision !== input.reviewedRevision || !(await canRecover(client,row)))
        throw new BimtechSetupPackageError(409,"BIMTECH_PACKAGE_INTAKE_CHANGED","Activated Intake is locked.");
      locationsOnly = true;
      const summary = {...row.activation_summary, packageLocations:{...row.activation_summary.packageLocations,...locations}};
      await client.query(`UPDATE job_intakes SET activation_summary=$2::jsonb,revision=revision+1,
        updated_at=now(),updated_by_id=$3 WHERE id=$1`,[row.id,JSON.stringify(summary),input.actorUserId]);
      try {
        await loadEdtActivationCandidate(client,{companyId:input.companyId,projectId,intakeId});
      } catch (error) {
        if (error instanceof EdtEngineConflict) throw new BimtechSetupPackageError(409,error.code,error.message);
        throw error;
      }
      await client.query(`INSERT INTO job_intake_events(id,intake_id,project_id,actor_user_id,event_type,before_revision,after_revision,evidence)
        VALUES($1,$2,$3,$4,'bimtech_package_imported',$5,$6,$7::jsonb)`,
        [crypto.randomUUID(),row.id,projectId,input.actorUserId,row.revision,row.revision+1,
         JSON.stringify({importId,recoveredLocations:Object.keys(locations)})]);
    } else {
      const projection = projectBimtechDraft(row.data,record.package_json,row.revision === 1,input.acceptHourChanges === true);
      await saveImportedIntakeDraft(client,row,projection.data,input.actorUserId,importId);
    }
   }
   await client.query(
    `INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,details)
     SELECT $1,u.id,coalesce(u.full_name,''),coalesce(c.name,''),'import','job_intake',$1,$4
     FROM users u JOIN companies c ON c.id=u.company_id WHERE u.id=$2 AND c.id=$3`,
    [projectId,input.actorUserId,input.companyId,
     `BIMTECH · ${record.package_json.manifest.project.code} · Rev. ${record.package_json.manifest.project.revision} · ${locationsOnly ? "locations only" : BIMTECH_SETUP_MODULES.length+" modules"} · ${importId}`],
   );
   if (!locationsOnly) await persistBimtechSetupModules(client,{importId,companyId:input.companyId,projectId,actorUserId:input.actorUserId,packageJson:record.package_json});
   await client.query(
    "UPDATE bimtech_setup_package_imports SET status='applied',target_intake_id=$2,applied_by_id=$3,mappings_json=$4::jsonb,applied_at=now(),updated_at=now() WHERE id=$1",
    [importId, intakeId, input.actorUserId, JSON.stringify({locationsOnly,users: mappings.users.filter(user => user.targetUserId !== null), externalReferences: unresolved})],
   );
   await event(client, {
    importId, projectId, actorUserId: input.actorUserId, eventType: "bimtech_package_linked_to_intake",
     evidence: {intakeId, contentSha256: record.content_sha256, locationsOnly, importedModules: locationsOnly ? [] : BIMTECH_SETUP_MODULES, externalReferences: unresolved.length, activationPerformed: false},
   });
  },
 });
  return {importId, status:"applied", targetIntakeId:intakeResult.id, idempotent, importedModules:locationsOnly ? [] : [...BIMTECH_SETUP_MODULES], intakeHref:`/projects/${projectId}/intake`, activationPerformed:false};
}
