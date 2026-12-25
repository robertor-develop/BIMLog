import crypto from "node:crypto";
import { isNamedResourceAssignment } from "./resource-demand-contract";
import path from "node:path";
import { pool } from "@workspace/db";
import { storage } from "./storage-adapter";
import { extractFileText } from "./extract-file-text";
import { FinancialControlError } from "./financial-control-contract";
import {
  boundedText,
  decimalFromScaled,
  positiveId,
  scaledSignedDecimal,
} from "./financial-budget-contract";
import { effectiveCommercialAccessForUser } from "./commercial-entitlement";
import { createContractDraftWithClient } from "./financial-contract-service";
import { initializeContractItemWorkflowsWithClient } from "./contract-item-workflow-service";
import { waitForContractItemWorkflowMigration } from "./contract-item-workflow-migration";
import { waitForFinancialContractMigration } from "./financial-contract-migration";
import {
  assertJobIntakeActivationConfirmation,
  assertAuthoritativeBudgetAssociations,
  assertIntakeProductionAllocation,
  jobIntakeBudgetLinkRequested,
  jobIntakeCompletion,
  jobIntakeCoreFingerprint,
  normalizeJobIntakeData,
  previewSmartIntakeMapping,
  type JobIntakeCapabilities,
  type JobIntakeData,
} from "./job-intake-contract";
import { waitForJobIntakeMigration } from "./job-intake-migration";
import { ensureCompanyMasterCatalogSchema } from "./company-master-catalog-migration";
import { buildActivatedCommercialBaseline, persistActivatedCommercialBaselineWithClient } from "./job-activation-commercial-baseline";
import { resolveEffectiveEntitlement } from "./feature-catalog-service";
import { applyIntakePolicyDefaults, normalizeIntakePolicy } from "./job-intake-policy";
import { mergeMappedContractItems } from "./job-intake-mapped-item-pricing";
import { ensureDeliveryWorkflowRuntimeSchema } from "./delivery-workflow-template-migration";
import { bindDeliveryWorkflowWithClient } from "./delivery-workflow-runtime";
import { projectBimtechDraft } from "./bimtech-intake-draft";
import { requireWorkflowPhaseHours } from "./workflow-phase-hours";
import { previewGovernedWorkflowAllocation } from "./delivery-workflow-allocation-source";
import { resolveCompanyPricingTemplateBinding } from "./company-pricing-template-binding";
import { rollbackWithOperationalEvidence } from "./operational-failure";
import { activatedLineageReceipt, canonicalIntakeContractItemSource } from "./job-intake-contract-lineage";

const uuid = () => crypto.randomUUID();
const categories = new Set([
  "quotation",
  "proposal",
  "takeoff",
  "estimate",
  "contract",
  "supporting",
]);
const extensions = new Set([".pdf", ".docx", ".xlsx", ".xlsm", ".xls", ".csv"]);
type Queryable = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
};
async function intakePolicy(actorUserId: number, access: Awaited<ReturnType<typeof scope>>) {
  const resolved = await resolveEffectiveEntitlement({ featureKey: "project.intake.configuration", userId: actorUserId, companyId: access.companyId, projectId: access.projectId });
  const policy = normalizeIntakePolicy(resolved.decision === "allow" ? resolved.policy?.configuration ?? {} : {});
  return { ...policy, source: policy.configured ? "governed_policy" : "bimlog_default", inheritancePath: resolved.policy?.inheritancePath ?? [] };
}

async function capabilitiesFor(
  actorUserId: number,
  client: Queryable = pool,
): Promise<JobIntakeCapabilities> {
  const access = await effectiveCommercialAccessForUser(actorUserId, client);
  return {
    package: access.package,
    budget: access.budget,
    contracts: access.contracts,
    costValuePlanner: access.cost_value_planner,
    anyCommercial: access.any,
    fullCommercialActivation: access.fullActivation,
  };
}

async function scope(
  actorUserId: number,
  projectId: number,
  client: Queryable = pool,
) {
  const result = await client.query(
    `SELECT p.id,p.name,p.code,p.status,p.client_name,p.client_company,p.location,
    to_char(p.start_date,'YYYY-MM-DD') start_date,to_char(p.expected_end_date,'YYYY-MM-DD') expected_end_date,u.company_id actor_company,u.is_super_admin,
    COALESCE((SELECT company_id FROM project_company_binding_versions WHERE project_id=p.id ORDER BY version DESC LIMIT 1),creator.company_id) project_company,
    EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=u.id AND pm.status='active') member
    FROM projects p JOIN users u ON u.id=$2 JOIN users creator ON creator.id=p.created_by_id WHERE p.id=$1`,
    [projectId, actorUserId],
  );
  const row = result.rows[0];
  if (!row || row.status === "archived")
    throw new FinancialControlError(
      404,
      "JOB_INTAKE_PROJECT_NOT_FOUND",
      "Project not found.",
    );
  if (!row.is_super_admin && !row.member)
    throw new FinancialControlError(
      403,
      "JOB_INTAKE_PROJECT_ACCESS_REQUIRED",
      "Current project membership is required.",
    );
  if (
    !row.is_super_admin &&
    Number(row.actor_company) !== Number(row.project_company)
  )
    throw new FinancialControlError(
      403,
      "JOB_INTAKE_COMPANY_MISMATCH",
      "The project belongs to another company.",
    );
  return {
    projectId: Number(row.id),
    projectName: String(row.name),
    projectCode: String(row.code),
    companyId: Number(row.project_company),
    clientName: String(row.client_name ?? ""),
    clientCompany: String(row.client_company ?? ""),
    location: String(row.location ?? ""),
    startDate: String(row.start_date ?? ""),
    targetCompletionDate: String(row.expected_end_date ?? ""),
  };
}

async function documents(intakeId: string, client: Queryable = pool) {
  const result = await client.query(
    `SELECT d.id,d.category,d.revision_label "revisionLabel",d.source_hash "sourceHash",d.extraction_status "extractionStatus",d.extraction_summary "extractionSummary",d.created_at "createdAt",d.removed_at "removedAt",f.id "fileId",f.file_name "fileName",f.file_size_bytes "fileSize",f.file_type "fileType"
    FROM job_intake_documents d JOIN files f ON f.id=d.file_id WHERE d.intake_id=$1 ORDER BY d.created_at,d.id`,
    [intakeId],
  );
  return result.rows;
}

async function validateRelationshipAuthority(data: JobIntakeData, projectId: number, projectCompanyId: number, previousData: JobIntakeData, client: Queryable) {
  const rows = (await client.query(
    `SELECT id,company_id "companyId" FROM project_directory WHERE project_id=$1`,
    [projectId],
  )).rows;
  const activeMemberIds = new Set<number>((await client.query(`SELECT user_id "userId" FROM project_members WHERE project_id=$1 AND status='active'`, [projectId])).rows.map((row: any) => Number(row.userId)));
  const companyIds = new Set<number>(rows.map((row: any) => Number(row.companyId)).filter((id: number) => Number.isSafeInteger(id) && id > 0));
  const contacts = new Map<number, any>(rows.map((row: any) => [Number(row.id), row]));
  const companyId = data.identity.clientCompanyId;
  const governed = (await client.query(`SELECT 1 FROM company_master_catalog_policies WHERE company_id=$1 AND mode='approved_only' LIMIT 1`, [projectCompanyId])).rows.length > 0;
  const previousClassifications = new Map<string, JobIntakeData["classification"]>([["project", previousData.classification]]);
  for (const item of previousData.scopeItems) {
    previousClassifications.set(`item:${item.id}`, item.classification);
    for (const workPackage of item.workPackages) {
    previousClassifications.set(`package:${workPackage.id}`, workPackage.classification);
    for (const task of workPackage.tasks) previousClassifications.set(`task:${task.id}`, task.classification);
    }
  }
  const classificationScopes = [
    ["project", data.classification],
    ...data.scopeItems.flatMap((item) => [
      [`item:${item.id}`, item.classification] as const,
      ...item.workPackages.flatMap((workPackage: JobIntakeData["scopeItems"][number]["workPackages"][number]) => [
      [`package:${workPackage.id}`, workPackage.classification] as const,
      ...workPackage.tasks.map((task: JobIntakeData["scopeItems"][number]["workPackages"][number]["tasks"][number]) => [`task:${task.id}`, task.classification] as const),
      ]),
    ]),
  ] as const;
  for (const [scopeName, classification] of classificationScopes) {
    for (const [kind, id, table] of [
      ["discipline", classification.disciplineId, "enterprise_trades"],
      ["service", classification.serviceId, "enterprise_services"],
      ["phase", classification.phaseId, "enterprise_phases"],
    ] as const) {
      if (!id) continue;
      const found = (await client.query(`SELECT id::text AS id FROM ${table} WHERE id::text=$1
        UNION ALL SELECT id FROM company_master_catalog_entries WHERE id=$1 AND company_id=$2 AND kind=$3 LIMIT 1`, [id, projectCompanyId, kind])).rows[0];
      if (!found) throw new FinancialControlError(400, "JOB_INTAKE_CLASSIFICATION_INVALID", `The selected ${kind} on ${scopeName} is not an authoritative master-catalog entry.`);
      const previous = previousClassifications.get(scopeName);
      const previousId = kind === "discipline" ? previous?.disciplineId : kind === "service" ? previous?.serviceId : previous?.phaseId;
      if (governed && id !== previousId) {
        const approved = (await client.query(`SELECT 1 FROM company_master_catalog_entries WHERE id=$1 AND company_id=$2 AND kind=$3 AND state='active' LIMIT 1`, [id,projectCompanyId,kind])).rows[0];
        if (!approved) throw new FinancialControlError(400, "JOB_INTAKE_CLASSIFICATION_NOT_APPROVED", `Select an approved company ${kind} on ${scopeName}.`);
      }
    }
  }
  if (companyId && !companyIds.has(companyId))
    throw new FinancialControlError(400, "JOB_INTAKE_CLIENT_COMPANY_OUT_OF_SCOPE", "The selected client company is not in the current project directory.");
  if (companyId && companyId !== previousData.identity.clientCompanyId) {
    if (governed) {
      const approved = (await client.query(`SELECT 1 FROM company_master_catalog_entries WHERE company_id=$1 AND kind='client' AND canonical_company_id=$2 AND state='active' LIMIT 1`, [projectCompanyId,companyId])).rows[0];
      if (!approved) throw new FinancialControlError(400, "JOB_INTAKE_CLIENT_CATALOG_REQUIRED", "Select an approved client from the company master catalog.");
    }
  }
  if (data.identity.primaryContactId) {
    const contact = contacts.get(data.identity.primaryContactId);
    if (!contact || (companyId && Number(contact.companyId) !== companyId))
      throw new FinancialControlError(400, "JOB_INTAKE_PRIMARY_CONTACT_OUT_OF_SCOPE", "The selected primary contact must belong to the selected current-project company.");
  }
  for (const participant of data.relationships.participants) {
    if (!participant.companyId || !companyIds.has(participant.companyId))
      throw new FinancialControlError(400, "JOB_INTAKE_PARTICIPANT_OUT_OF_SCOPE", "Every participating company must be an authoritative company in the current project directory.");
  }
  const participants = new Map<string, any>(data.relationships.participants.map((participant: any) => [participant.id, participant]));
  for (const engagement of data.relationships.engagements) {
    const provider = participants.get(engagement.providerParticipantId);
    const customer = participants.get(engagement.customerParticipantId);
    for (const [contactId, participant] of [[engagement.providerContactId, provider], [engagement.customerContactId, customer]] as const) {
      if (!contactId) continue;
      const contact = contacts.get(contactId);
      if (!contact || !participant || Number(contact.companyId) !== participant.companyId)
        throw new FinancialControlError(400, "JOB_INTAKE_ENGAGEMENT_CONTACT_OUT_OF_SCOPE", "Each engagement contact must belong to its selected current-project company.");
    }
  }
  for (const assignment of data.team.assignments) {
    if (assignment.userId && !activeMemberIds.has(assignment.userId))
      throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_USER_INELIGIBLE", "Assigned resources must be active authoritative users in the current project.");
  }
  if (data.team.projectLeaderUserId && !activeMemberIds.has(data.team.projectLeaderUserId))
    throw new FinancialControlError(400, "JOB_INTAKE_LEADER_INELIGIBLE", "The project leader must be an active authoritative user in the current project.");
}

async function activationDetails(intakeId: string, client: Queryable = pool) {
  const workItems = (
    await client.query(
      `SELECT id,stable_scope_item_id "stableScopeItemId",name,unit,planned_hours "plannedHours",status,billing_hourly_rate "billingHourlyRate",planned_billable_value "plannedBillableValue",contract_id "contractId",contract_version_id "contractVersionId" FROM job_activation_work_items WHERE intake_id=$1 ORDER BY created_at,id`,
      [intakeId],
    )
  ).rows;
  if (!workItems.length) return null;
  const assignments = (
    await client.query(
      `SELECT r.id,r.work_item_id "workItemId",r.task_id "taskId",r.user_id "userId",r.person_name "personName",r.role,r.employment_type "employmentType",r.planned_hours "plannedHours",r.internal_hourly_rate "internalHourlyRate",r.billing_hourly_rate "billingHourlyRate",r.planned_internal_cost "plannedInternalCost",r.planned_billable_value "plannedBillableValue" FROM job_activation_resource_assignments r WHERE r.intake_id=$1 ORDER BY r.created_at,r.id`,
      [intakeId],
    )
  ).rows;
  const tasks = workItems.length
    ? (
        await client.query(
          `SELECT id,work_item_id "workItemId",task_key "taskKey",name_en "nameEn",name_es "nameEs",status,planned_hours "plannedHours",assignee_user_id "assigneeUserId",discipline_id "disciplineId",discipline_code "disciplineCode",discipline_name "disciplineName",service_id "serviceId",service_code "serviceCode",service_name "serviceName",phase_id "phaseId",phase_code "phaseCode",phase_name "phaseName" FROM job_activation_tasks WHERE work_item_id=ANY($1::text[]) ORDER BY work_item_id,sequence,id`,
          [workItems.map((item: any) => item.id)],
        )
      ).rows
    : [];
  return { workItems, tasks, assignments };
}

async function event(
  client: any,
  input: {
    intakeId: string;
    projectId: number;
    actorUserId: number;
    eventType: string;
    beforeRevision?: number | null;
    afterRevision?: number | null;
    evidence?: Record<string, unknown>;
  },
) {
  await client.query(
    `INSERT INTO job_intake_events(id,intake_id,project_id,actor_user_id,event_type,before_revision,after_revision,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [
      uuid(),
      input.intakeId,
      input.projectId,
      input.actorUserId,
      input.eventType,
      input.beforeRevision ?? null,
      input.afterRevision ?? null,
      JSON.stringify(input.evidence ?? {}),
    ],
  );
}

import { loadEdtActivationCandidate } from "./edt-engine-activation-candidate";
import { EdtEngineConflict } from "./edt-engine-transaction";

async function missingEdtSources(client: Queryable, row: any, data: JobIntakeData) {
  if (row.status === "activated") return [];
  const pending = data.scopeItems.filter(item => {
    const [wp] = item.workPackages;
    return item.workPackages.length !== 1 || !wp || !["floor","zone"].includes(wp.dimensionType)
      || !wp.dimensionValue || !wp.classification.disciplineId || !wp.classification.disciplineCode;
  });
  const imports = pending.some(item => item.id.startsWith("BIMTECH-")) ? (await client.query(
    `SELECT package_json FROM bimtech_setup_package_imports WHERE company_id=$1 AND project_id=$2
      AND target_intake_id=$3 AND status='applied' ORDER BY applied_at DESC,id DESC`,
    [row.company_id,row.project_id,row.id])).rows : [];
  const missing = new Map(pending.map(item => [item.id,item.name || item.id]));
  for (const {package_json: pkg} of imports) {
    for (const item of projectBimtechDraft(null,pkg).data.scopeItems) {
      if (!missing.has(item.id)) continue;
      const saved = pending.find(entry => entry.id === item.id)!;
      if (saved.workPackages.length || saved.name !== item.name || saved.deliverableType !== item.deliverableType ||
          saved.plannedHours !== item.plannedHours || saved.billingHourlyRate !== item.billingHourlyRate) continue;
      try {
        const location = packageExecution(pkg,item.id)?.snapshot;
        if (location && ["FLOOR","AREA","ZONE"].includes(location.locationKind)) missing.delete(item.id);
      } catch (error) { if (!(error instanceof FinancialControlError)) throw error; }
    }
  }
  return [...missing.values()];
}

async function hydrate(
  row: any,
  access: Awaited<ReturnType<typeof scope>>,
  actorUserId: number,
) {
  const docs = await documents(row.id);
  const data = normalizeJobIntakeData(row.data);
  const capabilities = await capabilitiesFor(actorUserId);
  const configurationPolicy = await intakePolicy(actorUserId, access);
  const completion = jobIntakeCompletion(data, docs, capabilities, await missingEdtSources(pool,row,data));
  const [members, memberEligibility, events, activation] = await Promise.all([
    pool.query(
      `SELECT u.id,u.full_name "fullName",u.email,pm.role FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=$1 AND pm.status='active' ORDER BY u.full_name,u.email`,
      [access.projectId],
    ),
    pool.query(`SELECT u.id,u.full_name "fullName",u.email,pm.role,pm.status,(CASE WHEN pm.status='active' THEN NULL ELSE 'membership_not_active' END) "exclusionReason" FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=$1 ORDER BY (pm.status='active') DESC,u.full_name,u.email`, [access.projectId]),
    pool.query(
      `SELECT event_type "eventType",before_revision "beforeRevision",after_revision "afterRevision",evidence,created_at "createdAt" FROM job_intake_events WHERE intake_id=$1 ORDER BY created_at DESC,id DESC LIMIT 30`,
      [row.id],
    ),
    activationDetails(row.id),
  ]);
  return {
    id: row.id,
    project: {
      id: access.projectId,
      name: access.projectName,
      code: access.projectCode,
    },
    status: row.status,
    revision: Number(row.revision),
    data,
    completion,
    activationConfirmation: {
      revision: Number(row.revision),
      fingerprint: completion.fingerprint,
      ready: completion.ready,
    },
    capabilities,
    configurationPolicy,
    documents: docs,
    members: members.rows,
    assignmentEligibility: { eligible: memberEligibility.rows.filter((member: any) => member.status === "active"), excluded: memberEligibility.rows.filter((member: any) => member.status !== "active") },
    events: events.rows,
    activation,
    activationMode: row.activation_mode ?? null,
    activationSummary: row.activation_summary ?? {},
    activatedContractId: row.activated_contract_id,
    updatedAt: row.updated_at,
  };
}

export async function getJobIntake(input: {
  actorUserId: number;
  projectId: unknown;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId"),
    access = await scope(input.actorUserId, projectId);
  const row = (
    await pool.query(`SELECT * FROM job_intakes WHERE project_id=$1`, [
      projectId,
    ])
  ).rows[0];
  return row
    ? hydrate(row, access, input.actorUserId)
    : {
        intake: null,
        project: {
          id: projectId,
          name: access.projectName,
          code: access.projectCode,
        },
      };
}

export async function saveImportedIntakeDraft(client: Queryable, row: any, data: JobIntakeData, actorUserId: number, importId: string) {
  const previous = normalizeJobIntakeData(row.data);
  await validateRelationshipAuthority(data, row.project_id, row.company_id, previous, client);
  const completion = jobIntakeCompletion(data, await documents(row.id, client), await capabilitiesFor(actorUserId, client));
  await client.query(
    `UPDATE job_intakes SET data=$2::jsonb,completion=$3::jsonb,status=$4,revision=revision+1,
      updated_by_id=$5,updated_at=now() WHERE id=$1`,
    [row.id, JSON.stringify(data), JSON.stringify(completion), completion.ready ? "ready" : "draft", actorUserId],
  );
  await event(client, { intakeId: row.id, projectId: row.project_id, actorUserId,
    eventType: "bimtech_package_imported", beforeRevision: row.revision, afterRevision: row.revision + 1,
    evidence: { importId, completion: completion.percent } });
}

export async function initializeJobIntake(input: {
  actorUserId: number;
  projectId: unknown;
  beforeCommit?: (client: Pick<typeof pool, "query">, intakeId: string) => Promise<void>;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId"),
    access = await scope(input.actorUserId, projectId),
    id = uuid();
  const configurationPolicy = await intakePolicy(input.actorUserId, access);
  const data = normalizeJobIntakeData(applyIntakePolicyDefaults({
    identity: {
      jobName: access.projectName,
      jobCode: access.projectCode,
      clientName: access.clientName,
      clientCompany: access.clientCompany,
      location: access.location,
      startDate: access.startDate,
      targetCompletionDate: access.targetCompletionDate,
    },
  }, configurationPolicy));
  const capabilities = await capabilitiesFor(input.actorUserId);
  const completion = jobIntakeCompletion(data, [], capabilities);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO job_intakes(id,company_id,project_id,status,revision,data,completion,created_by_id,updated_by_id) VALUES($1,$2,$3,'draft',1,$4::jsonb,$5::jsonb,$6,$6) ON CONFLICT(project_id) DO NOTHING`,
      [
        id,
        access.companyId,
        projectId,
        JSON.stringify(data),
        JSON.stringify(completion),
        input.actorUserId,
      ],
    );
    const row = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (row.id === id)
      await event(client, {
        intakeId: id,
        projectId,
        actorUserId: input.actorUserId,
        eventType: "intake_created",
        afterRevision: 1,
        evidence: { completion: completion.percent },
      });
    await input.beforeCommit?.(client, row.id);
    await client.query("COMMIT");
    return hydrate(row, access, input.actorUserId);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function saveJobIntake(input: {
  actorUserId: number;
  projectId: unknown;
  expectedRevision: unknown;
  data: unknown;
}) {
  await waitForJobIntakeMigration();
  await ensureCompanyMasterCatalogSchema();
  const projectId = positiveId(input.projectId, "projectId"),
    access = await scope(input.actorUserId, projectId),
    expectedRevision = Number(input.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision <= 0)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_REVISION_INVALID",
      "A positive expected revision is required.",
    );
  const data = normalizeJobIntakeData(input.data);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const row = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (!row)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_NOT_FOUND",
        "Initialize this job intake first.",
      );
    if (Number(row.revision) !== expectedRevision)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_STALE",
        "This intake changed in another session. Reload before saving.",
      );
    if (row.status === "activated" && row.activated_contract_id)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_ACTIVATED",
        "The operational and Commercial activation is complete; the accepted intake is immutable.",
      );
    await validateRelationshipAuthority(data, projectId, access.companyId, normalizeJobIntakeData(row.data), client);
    const capabilities = await capabilitiesFor(input.actorUserId, client);
    if (row.status === "activated" && !capabilities.fullCommercialActivation)
      throw new FinancialControlError(409, "JOB_INTAKE_ACTIVATED", "Activated Intake is locked for operational edits.");
    for (const contract of data.commercial.contracts) if (contract.pricingTemplateVersionId) {
      if (!capabilities.costValuePlanner) throw new FinancialControlError(403, "PRICING_TEMPLATE_COMMERCIAL_REQUIRED", "Commercial access is required to reference a pricing template.");
      await resolveCompanyPricingTemplateBinding({ client, companyId: access.companyId,
        currency: data.identity.currency, versionId: contract.pricingTemplateVersionId });
    }
    if (
      row.status === "activated" &&
      jobIntakeCoreFingerprint(normalizeJobIntakeData(row.data)) !==
        jobIntakeCoreFingerprint(data)
    )
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_CORE_IMMUTABLE",
        "Operational scope, delivery, and resource hours are immutable after activation; only newly entitled Commercial details may be completed.",
      );
    const docs = await documents(row.id, client),
      completion = jobIntakeCompletion(data, docs, capabilities, await missingEdtSources(client,row,data)),
      revision = expectedRevision + 1;
    const nextStatus =
      row.status === "activated"
        ? "activated"
        : completion.ready
          ? "ready"
          : "draft";
    await client.query(
      `UPDATE job_intakes SET data=$2::jsonb,completion=$3::jsonb,status=$4,revision=$5,updated_by_id=$6,updated_at=now() WHERE id=$1`,
      [
        row.id,
        JSON.stringify(data),
        JSON.stringify(completion),
        nextStatus,
        revision,
        input.actorUserId,
      ],
    );
    await event(client, {
      intakeId: row.id,
      projectId,
      actorUserId: input.actorUserId,
      eventType:
        row.status === "activated"
          ? "commercial_enrichment_saved"
          : "intake_saved",
      beforeRevision: expectedRevision,
      afterRevision: revision,
      evidence: {
        completion: completion.percent,
        fingerprint: completion.fingerprint,
        capabilities,
      },
    });
    await client.query("COMMIT");
    return hydrate(
      {
        ...row,
        data,
        completion,
        status: nextStatus,
        revision,
        updated_at: new Date().toISOString(),
      },
      access,
      input.actorUserId,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function extraction(buffer: Buffer, fileName: string) {
  let extracted: Awaited<ReturnType<typeof extractFileText>>;
  try {
    extracted = await extractFileText(buffer, fileName);
  } catch (error) {
    if (
      ![".xls", ".xlsx", ".xlsm", ".csv"].includes(
        path.extname(fileName).toLowerCase(),
      )
    )
      throw error;
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_SPREADSHEET_PARSE_FAILED",
      "The spreadsheet source could not be parsed safely. Confirm its file type and export it again.",
    );
  }
  if (extracted.isSpreadsheet && extracted.sheets?.length) {
    return {
      status: "structured_preview",
      summary: {
        workbookType: path.extname(fileName).slice(1).toLowerCase(),
        sheetCount: extracted.workbookSheetCount ?? extracted.sheets.length,
        sheetsTruncated: extracted.sheetsTruncated === true,
        sheets: extracted.sheets,
        requiresExplicitMapping: true,
      },
    };
  }
  if (path.extname(fileName).toLowerCase() === ".docx")
    return {
      status: "manual_review_required",
      summary: {
        note: "Word document preserved byte-for-byte. Confirm scope and commercial terms in the intake before activation.",
      },
    };
  if (extracted.isPdf)
    return {
      status: "manual_review_required",
      summary: {
        note: "PDF preserved byte-for-byte. Confirm scope and commercial terms in the intake before activation.",
      },
    };
  return {
    status: "text_preview",
    summary: { preview: extracted.text.slice(0, 2000) },
  };
}

export async function previewJobIntakeDocumentMapping(input: {
  actorUserId: number;
  projectId: unknown;
  documentId: unknown;
  sheetName: unknown;
  headerRow: unknown;
  nameColumn: unknown;
  quantityColumn: unknown;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId");
  await scope(input.actorUserId, projectId);
  const documentId = boundedText(input.documentId, "documentId", 1, 100);
  const row = (
    await pool.query(
      `SELECT d.id,d.source_hash,d.extraction_status,d.extraction_summary,d.removed_at,f.file_name
       FROM job_intake_documents d
       JOIN job_intakes i ON i.id=d.intake_id
       JOIN files f ON f.id=d.file_id
       WHERE d.id=$1 AND d.project_id=$2 AND i.project_id=$2`,
      [documentId, projectId],
    )
  ).rows[0];
  if (!row || row.removed_at)
    throw new FinancialControlError(
      404,
      "JOB_INTAKE_DOCUMENT_NOT_FOUND",
      "The active intake source document was not found.",
    );
  if (row.extraction_status !== "structured_preview")
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_MAPPING_SOURCE_INVALID",
      "Only a preserved spreadsheet source can be mapped to Contract Items.",
    );
  return previewSmartIntakeMapping({
    documentId: row.id,
    sourceHash: row.source_hash,
    fileName: row.file_name,
    sheets: row.extraction_summary?.sheets,
    sheetsTruncated: row.extraction_summary?.sheetsTruncated,
    sheetName: input.sheetName,
    headerRow: input.headerRow,
    nameColumn: input.nameColumn,
    quantityColumn: input.quantityColumn,
  });
}

export async function applyJobIntakeDocumentMapping(input: {
  actorUserId: number;
  projectId: unknown;
  documentId: unknown;
  expectedRevision: unknown;
  mappingFingerprint: unknown;
  sheetName: unknown;
  headerRow: unknown;
  nameColumn: unknown;
  quantityColumn: unknown;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId");
  await scope(input.actorUserId, projectId);
  const documentId = boundedText(input.documentId, "documentId", 1, 100);
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_REVISION_INVALID",
      "A valid expected revision is required.",
    );
  const mappingFingerprint = boundedText(
    input.mappingFingerprint,
    "mappingFingerprint",
    64,
    64,
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const intake = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (!intake)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_NOT_FOUND",
        "Initialize this job intake before importing Contract Items.",
      );
    if (intake.status === "activated")
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_ACTIVATED",
        "An activated intake is immutable.",
      );
    if (Number(intake.revision) !== expectedRevision)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_STALE",
        "Reload the intake before importing mapped Contract Items.",
      );
    const document = (
      await client.query(
        `SELECT d.id,d.source_hash,d.extraction_status,d.extraction_summary,d.removed_at,f.file_name
         FROM job_intake_documents d JOIN files f ON f.id=d.file_id
         WHERE d.id=$1 AND d.intake_id=$2 AND d.project_id=$3 FOR SHARE`,
        [documentId, intake.id, projectId],
      )
    ).rows[0];
    if (!document || document.removed_at)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_DOCUMENT_NOT_FOUND",
        "The active intake source document was not found.",
      );
    if (document.extraction_status !== "structured_preview")
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_MAPPING_SOURCE_INVALID",
        "Only a preserved spreadsheet source can be mapped to Contract Items.",
      );
    const preview = previewSmartIntakeMapping({
      documentId: document.id,
      sourceHash: document.source_hash,
      fileName: document.file_name,
      sheets: document.extraction_summary?.sheets,
      sheetsTruncated: document.extraction_summary?.sheetsTruncated,
      sheetName: input.sheetName,
      headerRow: input.headerRow,
      nameColumn: input.nameColumn,
      quantityColumn: input.quantityColumn,
    });
    if (preview.mappingFingerprint !== mappingFingerprint)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_MAPPING_STALE",
        "The confirmed mapping no longer matches the preserved preview.",
      );
    if (preview.issues.length)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_MAPPING_HAS_ISSUES",
        "Resolve every mapped source-row issue before importing Contract Items.",
      );
    if (!preview.rows.length)
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_MAPPING_EMPTY",
        "The confirmed mapping contains no Contract Item rows.",
      );
    const data = normalizeJobIntakeData(intake.data);
    const capabilities = await capabilitiesFor(input.actorUserId, client);
    const candidatePlans = capabilities.costValuePlanner
      ? ((
          await client.query(
            `SELECT version,content FROM generic_cost_value_plan_versions WHERE project_id=$1 ORDER BY version DESC LIMIT 2`,
            [projectId],
          )
        ).rows)
      : [];
    const mergedItems = mergeMappedContractItems({
      existingItems: data.scopeItems,
      mappedRows: preview.rows,
      candidatePlans,
      currency: data.identity.currency,
      workflowTemplate: data.delivery.workflowTemplate,
      defaultContractId: data.commercial.contracts[0].id,
    });
    if (mergedItems.length > 500)
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_SCOPE_LIMIT",
        "No more than 500 Contract Items are accepted.",
      );
    const nextData = normalizeJobIntakeData({
      ...data,
      scopeItems: mergedItems,
      review: {
        ...data.review,
        scopeConfirmed: false,
        pricingConfirmed: false,
      },
    });
    const docs = await documents(intake.id, client);
    const completion = jobIntakeCompletion(nextData, docs, capabilities);
    const revision = expectedRevision + 1;
    await client.query(
      `UPDATE job_intakes SET data=$2::jsonb,completion=$3::jsonb,status=$4,revision=$5,updated_by_id=$6,updated_at=now() WHERE id=$1`,
      [
        intake.id,
        JSON.stringify(nextData),
        JSON.stringify(completion),
        completion.ready ? "ready" : "draft",
        revision,
        input.actorUserId,
      ],
    );
    await event(client, {
      intakeId: intake.id,
      projectId,
      actorUserId: input.actorUserId,
      eventType: "contract_items_imported",
      beforeRevision: expectedRevision,
      afterRevision: revision,
      evidence: {
        documentId,
        sourceHash: document.source_hash,
        sheetName: preview.sheetName,
        headerRow: preview.headerRow,
        nameColumn: preview.nameColumn,
        quantityColumn: preview.quantityColumn,
        mappingFingerprint,
        importedRows: preview.rows.length,
        totalRows: mergedItems.length,
      },
    });
    await client.query("COMMIT");
  } catch (error) {
    await rollbackWithOperationalEvidence(client, "JOB_INTAKE_IMPORT_ROLLBACK_FAILED");
    throw error;
  } finally {
    client.release();
  }
  return getJobIntake({ actorUserId: input.actorUserId, projectId });
}

export async function uploadJobIntakeDocument(input: {
  actorUserId: number;
  projectId: unknown;
  category: unknown;
  revisionLabel?: unknown;
  expectedRevision: unknown;
  fileName: unknown;
  mimeType: unknown;
  bytes: Buffer;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId"),
    access = await scope(input.actorUserId, projectId),
    category = String(input.category ?? "");
  if (!categories.has(category))
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_DOCUMENT_CATEGORY_INVALID",
      "Choose a recognized intake document category.",
    );
  const fileName = boundedText(input.fileName, "fileName", 1, 255),
    extension = path.extname(fileName).toLowerCase();
  if (!extensions.has(extension))
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_DOCUMENT_TYPE_INVALID",
      "Only PDF, Word, Excel, and CSV intake documents are accepted.",
    );
  if (!input.bytes.length || input.bytes.length > 25 * 1024 * 1024)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_DOCUMENT_SIZE_INVALID",
      "Intake documents must be between 1 byte and 25 MB.",
    );
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_REVISION_INVALID",
      "A valid expected revision is required.",
    );
  const sourceHash = crypto
      .createHash("sha256")
      .update(input.bytes)
      .digest("hex"),
    preview = await extraction(input.bytes, fileName);
  let storagePath: string | null = null;
  const client = await pool.connect();
  try {
    storagePath = await storage.upload(input.bytes, projectId, fileName);
    await client.query("BEGIN");
    const intake = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (!intake)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_NOT_FOUND",
        "Initialize this job intake before uploading documents.",
      );
    if (intake.status === "activated")
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_ACTIVATED",
        "An activated intake is immutable.",
      );
    if (Number(intake.revision) !== expectedRevision)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_STALE",
        "Reload the intake before uploading this document.",
      );
    const file = (
      await client.query(
        `INSERT INTO files(project_id,file_name,file_size,file_type,version,status,uploaded_by_id,file_hash,file_size_bytes,document_relationship,document_relationship_declared_at,file_type_tier,source,storage_path,is_compliant) VALUES($1,$2,$3,$4,1,'approved',$5,$6,$3,'supporting',now(),'standard','job-intake',$7,true) RETURNING id`,
        [
          projectId,
          fileName,
          input.bytes.length,
          String(input.mimeType || "application/octet-stream"),
          input.actorUserId,
          sourceHash,
          storagePath,
        ],
      )
    ).rows[0];
    const id = uuid();
    await client.query(
      `INSERT INTO job_intake_documents(id,intake_id,project_id,file_id,category,revision_label,source_hash,extraction_status,extraction_summary,uploaded_by_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
      [
        id,
        intake.id,
        projectId,
        file.id,
        category,
        input.revisionLabel == null || input.revisionLabel === ""
          ? null
          : boundedText(input.revisionLabel, "revisionLabel", 1, 100),
        sourceHash,
        preview.status,
        JSON.stringify(preview.summary),
        input.actorUserId,
      ],
    );
    const docs = await documents(intake.id, client),
      data = normalizeJobIntakeData(intake.data),
      capabilities = await capabilitiesFor(input.actorUserId, client),
      completion = jobIntakeCompletion(data, docs, capabilities),
      revision = expectedRevision + 1;
    await client.query(
      `UPDATE job_intakes SET completion=$2::jsonb,status=$3,revision=$4,updated_by_id=$5,updated_at=now() WHERE id=$1`,
      [
        intake.id,
        JSON.stringify(completion),
        completion.ready ? "ready" : "draft",
        revision,
        input.actorUserId,
      ],
    );
    await event(client, {
      intakeId: intake.id,
      projectId,
      actorUserId: input.actorUserId,
      eventType: "source_document_added",
      beforeRevision: expectedRevision,
      afterRevision: revision,
      evidence: {
        documentId: id,
        fileId: Number(file.id),
        category,
        sourceHash,
        extractionStatus: preview.status,
      },
    });
    await client.query("COMMIT");
    storagePath = null;
    return {
      documentId: id,
      fileId: Number(file.id),
      sourceHash,
      extractionStatus: preview.status,
      extractionSummary: preview.summary,
      revision,
      completion,
    };
  } catch (error) {
    await rollbackWithOperationalEvidence(client, "JOB_INTAKE_UPLOAD_ROLLBACK_FAILED");
    if (storagePath) await storage.delete(storagePath);
    throw error;
  } finally {
    client.release();
  }
}

export async function removeJobIntakeDocument(input: {
  actorUserId: number;
  projectId: unknown;
  documentId: unknown;
  expectedRevision: unknown;
}) {
  await waitForJobIntakeMigration();
  const projectId = positiveId(input.projectId, "projectId");
  await scope(input.actorUserId, projectId);
  const documentId = boundedText(input.documentId, "documentId", 3, 100),
    expectedRevision = Number(input.expectedRevision);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const intake = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (!intake || Number(intake.revision) !== expectedRevision)
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_STALE",
        "Reload the intake before removing this document.",
      );
    if (intake.status === "activated")
      throw new FinancialControlError(409,"JOB_INTAKE_ACTIVATED","An activated intake is immutable.");
    const document = (
      await client.query(
        `UPDATE job_intake_documents SET removed_at=now(),removed_by_id=$3 WHERE id=$1 AND intake_id=$2 AND removed_at IS NULL RETURNING id,file_id,source_hash`,
        [documentId, intake.id, input.actorUserId],
      )
    ).rows[0];
    if (!document)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_DOCUMENT_NOT_FOUND",
        "Active intake document not found.",
      );
    const docs = await documents(intake.id, client),
      data = normalizeJobIntakeData(intake.data),
      capabilities = await capabilitiesFor(input.actorUserId, client),
      completion = jobIntakeCompletion(data, docs, capabilities),
      revision = expectedRevision + 1;
    await client.query(
      `UPDATE job_intakes SET completion=$2::jsonb,status=$3,revision=$4,updated_by_id=$5,updated_at=now() WHERE id=$1`,
      [
        intake.id,
        JSON.stringify(completion),
        completion.ready ? "ready" : "draft",
        revision,
        input.actorUserId,
      ],
    );
    await event(client, {
      intakeId: intake.id,
      projectId,
      actorUserId: input.actorUserId,
      eventType: "source_document_removed",
      beforeRevision: expectedRevision,
      afterRevision: revision,
      evidence: {
        documentId,
        fileId: Number(document.file_id),
        sourceHash: document.source_hash,
        sourceBytesPreserved: true,
      },
    });
    await client.query("COMMIT");
    return { revision, completion };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

import { packageExecution, type PackageExecution } from "./bimtech-execution";

async function createCoreActivationWithClient(
  input: {
    actorUserId: number;
    projectId: number;
    companyId: number;
    intakeId: string;
    data: JobIntakeData;
    capabilities: JobIntakeCapabilities;
  },
  client: any,
) {
  let workItemsCreated = 0,
    tasksCreated = 0,
    assignmentsCreated = 0;
  const workItemByScope = new Map<string, { id: string; taskId: string | null }>();
  const packageTaskById = new Map<string, string>();
  // Only an applied package bound to this exact draft can establish a work-item budget.
  const execution = new Map<string, PackageExecution>();
  const importedBudgets = new Map<string, JobIntakeData["scopeItems"][number]>();
  const savedItems = new Map(input.data.scopeItems.map(item => [item.id, item]));
  if (input.data.scopeItems.some(item => item.id.startsWith("BIMTECH-"))) {
    const applied = await client.query(
      `SELECT package_json FROM bimtech_setup_package_imports
       WHERE company_id=$1 AND project_id=$2 AND target_intake_id=$3 AND status='applied'
       AND mappings_json->>'locationsOnly' IS DISTINCT FROM 'true'
       ORDER BY applied_at DESC, id DESC`, [input.companyId, input.projectId, input.intakeId]);
    const expectedExecution = new Set<string>();
    for (const { package_json: pkg } of applied.rows) {
      for (const node of pkg.modules.executionPlan?.nodes ?? []) {
        if (node.node_kind === "DELIVERY_TASK") expectedExecution.add("BIMTECH-"+node.work_item_id);
      }
      const baseline = pkg.modules.financialBaseline;
      const nodes = pkg.modules.executionPlan?.nodes;
      if (!Array.isArray(nodes) || !baseline?.version?.approved_at ||
          baseline.version.currency_code !== input.data.identity.currency ||
          !Array.isArray(baseline.components) ||
          baseline.components.some((row: any) => row.delivery_stage_definition_id || row.delivery_task_definition_id) ||
          nodes.some((node: any) => ["DELIVERY_STAGE", "DELIVERY_TASK"].includes(node.node_kind) &&
            (node.budget_hours != null || node.mapped_hours != null))) continue;
      for (const source of projectBimtechDraft(null, pkg).data.scopeItems) {
        // A coordinator may retain the prior approved hours. Match the entire
        // saved line to one applied revision, never mix prices across versions.
        const saved = savedItems.get(source.id);
        if (!saved || importedBudgets.has(source.id) || source.name !== saved.name ||
            source.deliverableType !== saved.deliverableType ||
            source.plannedHours !== saved.plannedHours ||
            source.billingHourlyRate !== saved.billingHourlyRate) continue;
        const binding = packageExecution(pkg, source.id);
        if (binding) execution.set(source.id, binding);
        importedBudgets.set(source.id, source);
      }
    }
    for (const id of savedItems.keys()) {
      if (expectedExecution.has(id) && !execution.has(id))
        throw new FinancialControlError(409,"BIMTECH_EXECUTION_SOURCE_CHANGED",
          "Review the applied BIMTECH revision before activation. A saved work item no longer matches its approved workflow and budget.");
    }
  }
  for (const item of input.data.scopeItems) {
    const workItemId = uuid();
    const inserted = (
      await client.query(
        `INSERT INTO job_activation_work_items(id,intake_id,project_id,stable_scope_item_id,name,description,unit,planned_hours,workflow_template,billing_hourly_rate,planned_billable_value,apu_plan_version,budget_snapshot_line_id,project_cost_node_id,commercial_capabilities,created_by_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
      ON CONFLICT(intake_id,stable_scope_item_id) DO NOTHING RETURNING id`,
        [
          workItemId,
          input.intakeId,
          input.projectId,
          item.id,
          item.name,
          item.description,
          item.unit,
          item.plannedHours,
          item.workflowTemplate || input.data.delivery.workflowTemplate,
          input.capabilities.costValuePlanner ? item.billingHourlyRate : null,
          input.capabilities.costValuePlanner ? item.contractValue : null,
          input.capabilities.costValuePlanner ? item.apuPlanVersion : null,
          input.capabilities.budget ? item.budgetSnapshotLineId || null : null,
          input.capabilities.budget ? item.projectCostNodeId || null : null,
          JSON.stringify(input.capabilities),
          input.actorUserId,
        ],
      )
    ).rows[0];
    const actualWorkItemId =
      inserted?.id ??
      (
        await client.query(
          `SELECT id FROM job_activation_work_items WHERE intake_id=$1 AND stable_scope_item_id=$2`,
          [input.intakeId, item.id],
        )
      ).rows[0]?.id;
    if (!actualWorkItemId)
      throw new FinancialControlError(
        500,
        "JOB_ACTIVATION_WORK_ITEM_FAILED",
        "The operational work item could not be created.",
      );
    if (inserted) workItemsCreated += 1;
    const workflowBinding = await bindDeliveryWorkflowWithClient({
      client, companyId: input.companyId, projectId: input.projectId, workItemId: actualWorkItemId,
      actorUserId: input.actorUserId, deliverableType: item.deliverableType,
      selectedVersionId: item.deliveryWorkflowVersionId,
      packagePlan: execution.get(item.id),
      executeUserId: input.data.team.assignments.find((assignment: JobIntakeData["team"]["assignments"][number]) => assignment.scopeItemId === item.id && assignment.userId)?.userId ?? null,
      leaderUserId: input.data.team.projectLeaderUserId,
    });
    const workflowPhases = workflowBinding.definition?.phases ?? [];
    const economic = workflowBinding.definition?.economicAllocation;
    const allocation = economic ? await previewGovernedWorkflowAllocation({
      client, companyId: input.companyId, sourceVersionId: economic.sourceVersionId,
      proposal: economic.proposal, workflowPhases,
    }) : undefined;
    // Built-in delivery steps have no economic weights. Keep the verified, unsplit
    // source budget on one scope task. The runtime workflow and its gates remain bound.
    const source = importedBudgets.get(item.id);
    const scopeBudget = !economic && workflowPhases.length > 1 &&
      (execution.has(item.id) || workflowBinding.versionId === `bimlog:${item.deliverableType}:1`) &&
      !item.workPackages.length && source && source.name === item.name &&
      source.deliverableType === item.deliverableType && source.plannedHours === item.plannedHours &&
      source.billingHourlyRate && source.billingHourlyRate === item.billingHourlyRate;
    const phaseHours = scopeBudget ? [] : requireWorkflowPhaseHours(
      item.plannedHours,
      workflowPhases,
      allocation?.rows,
    );
    const needsScopeDeliveryTask =
      item.workPackages.length === 0 ||
      input.data.team.assignments.some(
        (assignment: JobIntakeData["team"]["assignments"][number]) =>
          assignment.scopeItemId === item.id && !assignment.workPackageId,
      );
    let actualTaskId: string | null = null;
    for (const [phaseIndex, phase] of phaseHours.entries()) {
      const phaseTask = (await client.query(`INSERT INTO job_activation_tasks(id,work_item_id,task_key,name_en,name_es,sequence,status,planned_hours,created_by_id,discipline_id,discipline_code,discipline_name,service_id,service_code,service_name,phase_id,phase_code,phase_name)
        VALUES($1,$2,$3,$4,$4,$5,'not_started',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT(work_item_id,task_key) DO UPDATE SET planned_hours=EXCLUDED.planned_hours,discipline_id=EXCLUDED.discipline_id,discipline_code=EXCLUDED.discipline_code,discipline_name=EXCLUDED.discipline_name,service_id=EXCLUDED.service_id,service_code=EXCLUDED.service_code,service_name=EXCLUDED.service_name,phase_id=EXCLUDED.phase_id,phase_code=EXCLUDED.phase_code,phase_name=EXCLUDED.phase_name RETURNING id`,
        [uuid(),actualWorkItemId,`workflow-phase:${phase.code}`,phase.name,phaseIndex+1,phase.plannedHours,input.actorUserId,item.classification.disciplineId||null,item.classification.disciplineCode||null,item.classification.disciplineName||null,item.classification.serviceId||null,item.classification.serviceCode||null,item.classification.serviceName||null,phase.id,phase.code,phase.name])).rows[0];
      if (!actualTaskId) actualTaskId = phaseTask.id;
      const phasePackageCode = `${item.id}-${phase.code}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
      const phasePackage = (await client.query(`INSERT INTO job_activation_work_packages(
          id,intake_id,project_id,work_item_id,package_code,title,description,package_type,status,created_by_id,
          discipline_id,discipline_code,discipline_name,service_id,service_code,service_name,phase_id,phase_code,phase_name)
        VALUES($1,$2,$3,$4,$5,$6,$7,'deliverable','draft',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
        ON CONFLICT(project_id,package_code) DO UPDATE SET
          title=EXCLUDED.title,description=EXCLUDED.description,discipline_id=EXCLUDED.discipline_id,
          discipline_code=EXCLUDED.discipline_code,discipline_name=EXCLUDED.discipline_name,
          service_id=EXCLUDED.service_id,service_code=EXCLUDED.service_code,service_name=EXCLUDED.service_name,phase_id=EXCLUDED.phase_id,
          phase_code=EXCLUDED.phase_code,phase_name=EXCLUDED.phase_name,updated_at=now()
        RETURNING id`, [
          uuid(), input.intakeId, input.projectId, actualWorkItemId, phasePackageCode,
          `${phase.code} — ${phase.name}`, `Verified workflow allocation: ${phase.plannedHours} hours`,
          input.actorUserId,item.classification.disciplineId||null,item.classification.disciplineCode||null,item.classification.disciplineName||null,item.classification.serviceId||null,item.classification.serviceCode||null,item.classification.serviceName||null,phase.id,phase.code,phase.name,
        ])).rows[0];
      await client.query(`INSERT INTO job_activation_work_package_tasks(package_id,task_id,linked_by_id)
        VALUES($1,$2,$3) ON CONFLICT(package_id,task_id) DO NOTHING`, [phasePackage.id,phaseTask.id,input.actorUserId]);
      tasksCreated += 1;
    }
    if (needsScopeDeliveryTask && phaseHours.length === 0) {
      const taskId = uuid();
      const taskInserted = (
        await client.query(
        `INSERT INTO job_activation_tasks(id,work_item_id,task_key,name_en,name_es,sequence,status,planned_hours,assignee_user_id,created_by_id,discipline_id,discipline_code,discipline_name,service_id,service_code,service_name,phase_id,phase_code,phase_name)
      VALUES($1,$2,'scope-delivery','Deliver scope item','Entregar partida de alcance',1,'not_started',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT(work_item_id,task_key) DO NOTHING RETURNING id`,
        [
          taskId,
          actualWorkItemId,
          item.plannedHours,
          input.data.team.projectLeaderUserId,
          input.actorUserId,
          input.data.classification.disciplineId || null,
          input.data.classification.disciplineCode || null,
          input.data.classification.disciplineName || null,
          // A project-wide legacy selection is not a Service/Phase assignment.
          // Only explicit package/task classifications may populate these fields.
          null,
          null,
          null,
          null,
          null,
          null,
        ],
        )
      ).rows[0];
      actualTaskId =
        taskInserted?.id ??
        (
          await client.query(
            `SELECT id FROM job_activation_tasks WHERE work_item_id=$1 AND task_key='scope-delivery'`,
            [actualWorkItemId],
          )
        ).rows[0]?.id;
      if (!actualTaskId)
        throw new FinancialControlError(
          500,
          "JOB_ACTIVATION_TASK_FAILED",
          "The operational delivery task could not be created.",
        );
      if (taskInserted) tasksCreated += 1;
    }
    workItemByScope.set(item.id, {
      id: actualWorkItemId,
      taskId: actualTaskId,
    });
    for (const workPackage of item.workPackages) {
      const packageClass = workPackage.classification;
      await client.query(`INSERT INTO job_activation_work_packages(id,intake_id,project_id,work_item_id,package_code,title,description,package_type,status,created_by_id,discipline_id,discipline_code,discipline_name,service_id,service_code,service_name,phase_id,phase_code,phase_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT(project_id,package_code) DO NOTHING`, [workPackage.id,input.intakeId,input.projectId,actualWorkItemId,workPackage.packageCode,workPackage.title || workPackage.dimensionValue,`${workPackage.dimensionType}: ${workPackage.dimensionValue}`,workPackage.packageType,input.actorUserId,packageClass.disciplineId||null,packageClass.disciplineCode||null,packageClass.disciplineName||null,packageClass.serviceId||null,packageClass.serviceCode||null,packageClass.serviceName||null,packageClass.phaseId||null,packageClass.phaseCode||null,packageClass.phaseName||null]);
      // An empty package groups existing work; it must not create a second,
      // unbudgeted task. Reuse the scope task when one already owns the hours.
      if (!workPackage.tasks.length && actualTaskId) {
        packageTaskById.set(workPackage.id, actualTaskId);
        packageTaskById.set(`${workPackage.id}:`, actualTaskId);
        await client.query(`INSERT INTO job_activation_work_package_tasks(package_id,task_id,linked_by_id)
          VALUES($1,$2,$3) ON CONFLICT(package_id,task_id) DO NOTHING`,[workPackage.id,actualTaskId,input.actorUserId]);
        continue;
      }
      const taskDefinitions = workPackage.tasks.length ? workPackage.tasks : [{ id: "", taskCode: "", name: workPackage.title || workPackage.dimensionValue, plannedHours: item.workPackages.length === 1 ? item.plannedHours : "0", classification: packageClass }];
      if (taskDefinitions.some((task: { plannedHours: string }) => Number(task.plannedHours) <= 0))
        throw new FinancialControlError(409,"JOB_INTAKE_TASK_HOURS_REQUIRED","Allocate positive planned hours to each operational task before activation.");
      for (const [taskIndex, taskDefinition] of taskDefinitions.entries()) {
        const packageTaskId = uuid();
        const taskKey = taskDefinition.id ? `package:${workPackage.id}:task:${taskDefinition.id}` : `package:${workPackage.id}`;
        const taskClass = taskDefinition.classification;
        const packageTask = (await client.query(`INSERT INTO job_activation_tasks(id,work_item_id,task_key,name_en,name_es,sequence,status,planned_hours,created_by_id,discipline_id,discipline_code,discipline_name,service_id,service_code,service_name,phase_id,phase_code,phase_name) VALUES($1,$2,$3,$4,$4,$5,'not_started',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(work_item_id,task_key) DO UPDATE SET name_en=EXCLUDED.name_en,name_es=EXCLUDED.name_es,planned_hours=EXCLUDED.planned_hours,discipline_id=EXCLUDED.discipline_id,discipline_code=EXCLUDED.discipline_code,discipline_name=EXCLUDED.discipline_name,service_id=EXCLUDED.service_id,service_code=EXCLUDED.service_code,service_name=EXCLUDED.service_name,phase_id=EXCLUDED.phase_id,phase_code=EXCLUDED.phase_code,phase_name=EXCLUDED.phase_name RETURNING id`, [packageTaskId,actualWorkItemId,taskKey,taskDefinition.name,item.workPackages.indexOf(workPackage)+2+taskIndex,taskDefinition.plannedHours,input.actorUserId,taskClass.disciplineId||null,taskClass.disciplineCode||null,taskClass.disciplineName||null,taskClass.serviceId||null,taskClass.serviceCode||null,taskClass.serviceName||null,taskClass.phaseId||null,taskClass.phaseCode||null,taskClass.phaseName||null])).rows[0];
        packageTaskById.set(`${workPackage.id}:${taskDefinition.id}`, packageTask.id);
        if (!taskDefinition.id) packageTaskById.set(workPackage.id, packageTask.id);
        if (taskDefinitions.length === 1) packageTaskById.set(workPackage.id, packageTask.id);
        await client.query(`INSERT INTO job_activation_work_package_tasks(package_id,task_id,linked_by_id) SELECT $1,$2,$3 WHERE EXISTS(SELECT 1 FROM job_activation_work_packages WHERE id=$1) ON CONFLICT(package_id,task_id) DO NOTHING`, [workPackage.id,packageTask.id,input.actorUserId]);
        tasksCreated += 1;
      }
    }
  }
  for (const assignment of input.data.team.assignments) {
    // Generic Intake demand remains in the immutable Intake plan. It is not a
    // person assignment and must never create an "Unassigned resource" row.
    if (!isNamedResourceAssignment(assignment)) continue;
    const linked = workItemByScope.get(assignment.scopeItemId);
    if (!linked)
      throw new FinancialControlError(
        400,
        "JOB_ACTIVATION_ASSIGNMENT_SCOPE_INVALID",
        "Every resource assignment must reference an activated scope item.",
      );
    const item = input.data.scopeItems.find(
      (candidate) => candidate.id === assignment.scopeItemId,
    )!;
    // A price per drawing/floor is not an hourly billing rate. Do not fabricate
    // resource revenue by multiplying labor hours by a non-hour unit price.
    const hourlyBilling = new Set(["h", "hr", "hrs", "hour", "hours", "hora", "horas"]).has(item.unit.trim().toLowerCase());
    const scopedTaskId = assignment.workPackageId ? packageTaskById.get(assignment.workPackageTaskId ? `${assignment.workPackageId}:${assignment.workPackageTaskId}` : assignment.workPackageId) : linked.taskId;
    if (!scopedTaskId) throw new FinancialControlError(400, "JOB_ACTIVATION_ASSIGNMENT_PACKAGE_INVALID", "The assignment Work Package was not activated for its Contract Item.");
    const inserted = (
      await client.query(
        `INSERT INTO job_activation_resource_assignments(id,intake_id,work_item_id,task_id,source_assignment_id,user_id,person_name,role,employment_type,planned_hours,internal_hourly_rate,billing_hourly_rate,planned_internal_cost,planned_billable_value,created_by_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      ON CONFLICT(intake_id,source_assignment_id) DO NOTHING RETURNING id`,
        [
          uuid(),
          input.intakeId,
          linked.id,
          scopedTaskId,
          assignment.id,
          assignment.userId,
          assignment.personName || "Assigned project member",
          assignment.role,
          assignment.employmentType,
          assignment.plannedHours,
          input.capabilities.budget ? assignment.internalHourlyRate : null,
          input.capabilities.costValuePlanner && hourlyBilling ? item.billingHourlyRate : null,
          input.capabilities.budget ? assignment.plannedLaborCost : null,
          input.capabilities.costValuePlanner && hourlyBilling
            ? decimalProduct(assignment.plannedHours, item.billingHourlyRate)
            : null,
          input.actorUserId,
        ],
      )
    ).rows[0];
    if (inserted) assignmentsCreated += 1;
  }
  return {
    workItemsCreated,
    tasksCreated,
    assignmentsCreated,
    workItemByScope,
    packageLocations: Object.fromEntries([...execution].map(([id, value]) => [id,value.snapshot])),
  };
}

function decimalProduct(left: string, right: string) {
  return decimalFromScaled(
    (scaledSignedDecimal(left) * scaledSignedDecimal(right) + 500_000n) /
      1_000_000n,
  );
}

export async function activateJobIntake(input: {
  actorUserId: number;
  projectId: unknown;
  expectedRevision: unknown;
  confirmationFingerprint: unknown;
  requireCommercial?: unknown;
}) {
  await waitForJobIntakeMigration();
  await ensureDeliveryWorkflowRuntimeSchema();
  const projectId = positiveId(input.projectId, "projectId");
  const projectAccess = await scope(input.actorUserId, projectId);
  const capabilities = await capabilitiesFor(input.actorUserId);
  if (input.requireCommercial !== undefined && typeof input.requireCommercial !== "boolean")
    throw new FinancialControlError(400, "JOB_INTAKE_INVALID_ACTIVATION_MODE", "Commercial activation selection must be true or false.");
  if (input.requireCommercial === true && !capabilities.fullCommercialActivation)
    throw new FinancialControlError(403, "JOB_INTAKE_COMMERCIAL_UNAVAILABLE", "Commercial activation is not available for this account.");
  if (capabilities.fullCommercialActivation)
    await Promise.all([
      waitForFinancialContractMigration(),
      waitForContractItemWorkflowMigration(),
    ]);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const intake = (
      await client.query(
        `SELECT * FROM job_intakes WHERE project_id=$1 FOR UPDATE`,
        [projectId],
      )
    ).rows[0];
    if (!intake)
      throw new FinancialControlError(
        404,
        "JOB_INTAKE_NOT_FOUND",
        "Job intake not found.",
      );
    if (intake.status === "activated" && intake.activated_contract_id) {
      const lineage = activatedLineageReceipt(intake.activation_summary, intake.activated_contract_id);
      await client.query("COMMIT");
      return {
        intakeId: intake.id,
        contractId: intake.activated_contract_id,
        contractIds: lineage.contractIds,
        contractVersionIds: lineage.contractVersionIds,
        contracts: lineage.contracts,
        status: "activated",
        activationMode: "commercial",
        idempotent: true,
      };
    }
    if (
      intake.status === "activated" &&
      (!capabilities.fullCommercialActivation || input.requireCommercial !== true)
    ) {
      await client.query("COMMIT");
      return {
        intakeId: intake.id,
        contractId: null,
        status: "activated",
        activationMode: "core",
        idempotent: true,
      };
    }
    if (Number(intake.revision) !== Number(input.expectedRevision))
      throw new FinancialControlError(
        409,
        "JOB_INTAKE_STALE",
        "Reload this intake before activation.",
      );
    const docs = await documents(intake.id, client),
      data = normalizeJobIntakeData(intake.data),
      missingEdt = await missingEdtSources(client,intake,data),
      completion = jobIntakeCompletion(data, docs, capabilities, missingEdt);
    if (missingEdt.length) throw new FinancialControlError(409,"JOB_INTAKE_EDT_SOURCE_REQUIRED",
      "Supply a floor or area, trade and delivery workflow for: " + missingEdt.join(", "));
    assertJobIntakeActivationConfirmation(completion, input.confirmationFingerprint);
    const budgetLinkRequested =
      capabilities.budget && jobIntakeBudgetLinkRequested(data);
    if (input.requireCommercial === true && !budgetLinkRequested)
      throw new FinancialControlError(409, "JOB_INTAKE_COMMERCIAL_BUDGET_REQUIRED",
        "Select an approved budget snapshot and map the Contract Items before creating Commercial records. Existing operational work is unchanged.");
    if (data.commercial.contracts.some((contract: any) => contract.pricingTemplateVersionId) &&
      !(capabilities.fullCommercialActivation && budgetLinkRequested))
      throw new FinancialControlError(409, "PRICING_TEMPLATE_CONTRACT_ACTIVATION_REQUIRED", "A referenced pricing template requires a governed Commercial contract activation and approved budget snapshot.");
    if (budgetLinkRequested) {
      const snapshot = (await client.query(
        `SELECT id,project_id "projectId",currency FROM approved_budget_snapshots WHERE id=$1 AND project_id=$2`,
        [data.commercial.budgetSnapshotId, projectId],
      )).rows[0] ?? null;
      const lines = snapshot ? (await client.query(
        `SELECT id,project_cost_node_id "projectCostNodeId" FROM approved_budget_snapshot_lines WHERE snapshot_id=$1`,
        [snapshot.id],
      )).rows : [];
      assertAuthoritativeBudgetAssociations(data, snapshot, lines, projectId);
    }
    const core = await createCoreActivationWithClient(
      {
        actorUserId: input.actorUserId,
        projectId,
        companyId: projectAccess.companyId,
        intakeId: intake.id,
        data,
        capabilities,
      },
      client,
    );
    const drafts: Array<{
      profileId: string;
      contractId: string;
      contractVersionId: string;
      contractItems: number;
      contractValue: string;
      pricingTemplateBinding: Awaited<ReturnType<typeof resolveCompanyPricingTemplateBinding>>;
    }> = [];
    let workflowBaseline = { requested: data.scopeItems.length, created: 0 };
    if (capabilities.fullCommercialActivation && budgetLinkRequested) {
      const grants: Array<{ userId: number; permission: string }> =
        data.team.assignments
          .filter((assignment: any) => assignment.userId != null)
          .map((assignment: any) => ({
            userId: assignment.userId,
            permission: "view",
          }));
      if (data.team.projectLeaderUserId)
        grants.push({
          userId: data.team.projectLeaderUserId,
          permission: "manage",
        });
      workflowBaseline = { requested: data.scopeItems.length, created: 0 };
      for (const contract of data.commercial.contracts) {
        const contractItems = data.scopeItems.filter(
          (item) => item.contractId === contract.id,
        );
        const contractValue = decimalFromScaled(
          contractItems.reduce(
            (sum, item) => sum + scaledSignedDecimal(item.contractValue),
            0n,
          ),
        );
        const draft = await createContractDraftWithClient(
          {
            actorUserId: input.actorUserId,
            projectId,
            legalNumber: contract.contractNumber,
            perspective: contract.perspective,
            contractType: contract.contractType,
            counterpartyName: contract.counterpartyName,
            title: contract.title,
            currency: data.identity.currency,
            originalValue: contractValue,
            budgetSnapshotId: data.commercial.budgetSnapshotId,
            effectiveDate: contract.effectiveDate || undefined,
            completionDate: contract.completionDate || undefined,
            paymentTerms: contract.paymentTerms || undefined,
            commercialMetadata: {
              intakeId: intake.id,
              contractProfileId: contract.id,
              quotationNumber: contract.quotationNumber,
              reportingType: contract.reportingType,
              reportingStatus: contract.reportingStatus,
              lifecycleStatus: contract.lifecycleStatus,
              parentContractProfileId: contract.parentContractId,
              jobName: data.identity.jobName,
              jobCode: data.identity.jobCode,
              clientCompanyId: data.identity.clientCompanyId,
              clientCompany: data.identity.clientCompany,
              contractItems: contractItems.length,
              contractItemSource: canonicalIntakeContractItemSource(intake.id, contractItems),
              apuPlanVersions: [...new Set(contractItems.map((item) => item.apuPlanVersion).filter((version): version is number => Number.isSafeInteger(version)))],
              plannedHours: decimalFromScaled(
                contractItems.reduce(
                  (sum, item) => sum + scaledSignedDecimal(item.plannedHours),
                  0n,
                ),
              ),
            },
            pricingTemplateVersionId: contract.pricingTemplateVersionId,
            initialGrants: grants,
            lines: contractItems.map((item, index) => ({
              stableLineId: item.id,
              budgetSnapshotLineId: item.budgetSnapshotLineId,
              projectCostNodeId: item.projectCostNodeId,
              scheduleItemPlacementId: item.scheduleItemPlacementId,
              description: item.name,
              amount: item.contractValue,
              sortOrder: index,
              contractItem: {
                displayName: item.name,
                quantity: item.quantity,
                unit: item.unit,
                unitRate: item.billingHourlyRate,
                rateSource: item.rateSource,
                ...(item.productionAllocation === undefined ? {} : {productionAllocation:item.productionAllocation}),
                apuPlanVersion: item.apuPlanVersion,
                workflowTemplate:
                  item.workflowTemplate || data.delivery.workflowTemplate,
                industryTemplate: "bim-services",
                sourceProvenance: item.provenance,
              },
            })),
          },
          client,
        );
        assertIntakeProductionAllocation(contractItems, draft.pricingTemplateBinding);
        // Link the already activated, frozen workflow before compatibility initialization.
        // This prevents a second generic phase tree for the same Contract Item.
        await client.query(
          `UPDATE job_activation_work_items SET contract_id=$2,contract_version_id=$3,updated_at=now() WHERE intake_id=$1 AND stable_scope_item_id=ANY($4::text[])`,
          [intake.id, draft.id, draft.versionId, contractItems.map((item) => item.id)],
        );
        const initialized = await initializeContractItemWorkflowsWithClient(
          {
            actorUserId: input.actorUserId,
            projectId,
            contractId: draft.id,
            contractVersionId: draft.versionId,
            items: contractItems.map((item) => ({
              stableLineId: item.id,
              displayName: item.name,
              templateKey:
                item.workflowTemplate || data.delivery.workflowTemplate,
            })),
          },
          client,
        );
        workflowBaseline.created += initialized.created + initialized.linked;
        drafts.push({
          profileId: contract.id,
          contractId: draft.id,
          contractVersionId: draft.versionId,
          contractItems: contractItems.length,
          contractValue,
          pricingTemplateBinding: draft.pricingTemplateBinding,
        });
      }
    }
    const draft = drafts[0] ?? null;
    const activationMode = draft ? "commercial" : "core";
    const commercialBaseline = draft ? buildActivatedCommercialBaseline({
      intakeId: intake.id,
      projectId,
      currency: data.identity.currency,
      contracts: data.commercial.contracts.map((contract: any) => {
        const activated = drafts.find((candidate) => candidate.profileId === contract.id);
        if (!activated) throw new FinancialControlError(409, "ACTIVATION_CONTRACT_BASELINE_MISSING", "Every activated contract requires an immutable commercial baseline.");
        return {
          profileId: contract.id,
          contractId: activated.contractId,
          contractVersionId: activated.contractVersionId,
          contractNumber: contract.contractNumber,
          currency: data.identity.currency,
          items: data.scopeItems.filter((item) => item.contractId === contract.id).map((item) => ({
            stableLineId: item.id,
            displayName: item.name,
            projectCostNodeId: item.projectCostNodeId,
            budgetSnapshotLineId: item.budgetSnapshotLineId,
            quantity: item.quantity,
            unit: item.unit,
            unitRate: item.billingHourlyRate,
            contractValue: item.contractValue,
            ...(item.productionAllocation === undefined ? {} : {productionAllocation:item.productionAllocation}),
            apuPlanVersion: item.apuPlanVersion,
            rateSource: item.rateSource,
            workflowTemplate: item.workflowTemplate || data.delivery.workflowTemplate,
          })),
        };
      }),
      workflowInstances: workflowBaseline.created,
      workItems: data.scopeItems.length,
      tasks: data.scopeItems.reduce((total, item) => total + 1 + item.workPackages.reduce((packageTotal: number, workPackage: any) => packageTotal + Math.max(1, workPackage.tasks.length), 0), 0),
      resourceAssignments: data.team.assignments.length,
    }) : null;
    if (commercialBaseline) await persistActivatedCommercialBaselineWithClient(client, commercialBaseline, input.actorUserId);
    const activationSummary = {
      // Preserve the execution policy of already active jobs during a commercial overlay.
      ...(intake.status !== "activated" || intake.activation_summary?.directorApprovalRequired === true
        ? {directorApprovalRequired: true} : {}),
      ...(Object.keys(core.packageLocations).length ? {packageLocations: core.packageLocations} : {}),
      activationMode,
      configurationSnapshot: {
        deliveryMethod: data.delivery.workflowTemplate,
        budgetGovernancePolicy: data.governance.budgetPolicy,
        policySource: (await intakePolicy(input.actorUserId, projectAccess)).source,
        enforcementMode: (await intakePolicy(input.actorUserId, projectAccess)).enforcementMode,
        capturedFrom: "job_intake",
      },
      capabilities,
      workItems: data.scopeItems.length,
      tasks: data.scopeItems.reduce((total, item) => total + 1 + item.workPackages.reduce((packageTotal: number, workPackage: any) => packageTotal + Math.max(1, workPackage.tasks.length), 0), 0),
      resourceAssignments: data.team.assignments.length,
      contractCreated: Boolean(draft),
      contractId: draft?.contractId ?? null,
      contracts: drafts,
      commercialWorkflowInstances: workflowBaseline.created,
      projectBudget: commercialBaseline?.projectBudget ?? null,
      budgetAccounts: commercialBaseline?.budgetAccounts ?? [],
      commercialBaselineFingerprint: commercialBaseline?.contentFingerprint ?? null,
    };
    const revision = Number(intake.revision) + 1;
    await client.query(
      `UPDATE job_intakes SET status='activated',revision=$2,activated_contract_id=$3,activation_mode=$4,activation_summary=$5::jsonb,activated_at=COALESCE(activated_at,now()),updated_by_id=$6,updated_at=now() WHERE id=$1`,
      [
        intake.id,
        revision,
        draft?.contractId ?? null,
        activationMode,
        JSON.stringify(activationSummary),
        input.actorUserId,
      ],
    );
    if (intake.status !== "activated") {
      try {
        await loadEdtActivationCandidate(client, {companyId: projectAccess.companyId, projectId, intakeId:intake.id});
      } catch (error) {
        if (error instanceof EdtEngineConflict) throw new FinancialControlError(409,error.code,error.message);
        throw error;
      }
    }
    await client.query(
      `UPDATE projects SET client_name=$2,client_company=$3,location=$4,contract_value=CASE WHEN $8::boolean THEN $5 ELSE contract_value END,start_date=$6,expected_end_date=$7,entry_type='job_intake',updated_at=now() WHERE id=$1`,
      [
        projectId,
        data.identity.clientName,
        data.identity.clientCompany || data.commercial.counterpartyName || null,
        data.identity.location || null,
        completion.totals.contractValue,
        data.identity.startDate || null,
        data.identity.targetCompletionDate || null,
        Boolean(draft),
      ],
    );
    await event(client, {
      intakeId: intake.id,
      projectId,
      actorUserId: input.actorUserId,
      eventType:
        intake.status === "activated"
          ? "commercial_overlay_activated"
          : "job_activated",
      beforeRevision: Number(intake.revision),
      afterRevision: revision,
      evidence: {
        ...activationSummary,
        contractVersionId: draft?.contractVersionId ?? null,
        contractIds: drafts.map((contract) => contract.contractId),
        coreWorkItemsCreated: core.workItemsCreated,
        coreTasksCreated: core.tasksCreated,
        resourceAssignmentsCreated: core.assignmentsCreated,
        completionFingerprint: completion.fingerprint,
        plannedHours: completion.totals.plannedHours,
        plannedLaborCost: capabilities.budget
          ? completion.totals.plannedLaborCost
          : null,
      },
    });
    await client.query("COMMIT");
    return {
      intakeId: intake.id,
      contractId: draft?.contractId ?? null,
      contractIds: drafts.map((contract) => contract.contractId),
      contractVersionId: draft?.contractVersionId ?? null,
      contractVersionIds: drafts.map((contract) => contract.contractVersionId),
      status: "activated",
      activationMode,
      activationSummary,
      idempotent: false,
    };
  } catch (error) {
    await rollbackWithOperationalEvidence(client, "JOB_INTAKE_ACTIVATION_ROLLBACK_FAILED");
    throw error;
  } finally {
    client.release();
  }
}
