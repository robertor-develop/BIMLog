import crypto from "node:crypto";
import { DEFAULT_DELIVERY_METHOD, normalizeBudgetGovernancePolicy } from "./job-intake-configuration";
import { FinancialControlError } from "./financial-control-contract";
import {
  boundedText,
  decimalFromScaled,
  scaledSignedDecimal,
} from "./financial-budget-contract";
import {
  contractCurrency,
  exactPositiveAmount,
} from "./financial-contract-contract";
import { normalizeProjectDisciplines, normalizeProjectLocationRef, normalizeProjectLocations, primaryDiscipline } from "./project-scope-structure";

export const JOB_INTAKE_STAGES = [
  "documents",
  "identity",
  "scope",
  "pricing",
  "contract",
  "delivery",
  "team",
  "review",
] as const;
export type JobIntakeStage = (typeof JOB_INTAKE_STAGES)[number];

const optionalText = (value: unknown, field: string, max = 1000) =>
  value == null || String(value).trim() === ""
    ? ""
    : boundedText(value, field, 1, max);
const optionalId = (value: unknown, field: string) => {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_ID_INVALID",
      `${field} must be a positive identifier.`,
    );
  return parsed;
};
const bool = (value: unknown) => value === true;
const exact = (value: unknown, field: string) =>
  value == null || value === ""
    ? "0"
    : exactPositiveAmount(String(value), field);
const positive = (value: string) => scaledSignedDecimal(value) > 0n;

export type JobIntakeData = ReturnType<typeof normalizeJobIntakeData>;

const participantRoles = new Set(["owner", "general_contractor", "customer", "service_provider", "trade_contractor", "consultant", "vendor", "other"]);

export type SmartIntakeMappingPreview = ReturnType<
  typeof previewSmartIntakeMapping
>;

function spreadsheetColumnLabel(index: number) {
  let value = index + 1;
  let label = "";
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return label;
}

export function previewSmartIntakeMapping(input: {
  documentId: unknown;
  sourceHash: unknown;
  fileName: unknown;
  sheets: unknown;
  sheetsTruncated?: unknown;
  sheetName: unknown;
  headerRow: unknown;
  nameColumn: unknown;
  quantityColumn: unknown;
}) {
  const sheets = Array.isArray(input.sheets) ? input.sheets : [];
  const sheetName = boundedText(input.sheetName, "sheetName", 1, 200);
  const sheet = sheets.find(
    (entry: any) => entry && String(entry.name) === sheetName,
  ) as any;
  if (!sheet || !Array.isArray(sheet.rows))
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_MAPPING_SHEET_INVALID",
      "Choose a worksheet from the preserved source preview.",
    );
  const headerRow = Number(input.headerRow);
  const nameColumn = Number(input.nameColumn);
  const quantityColumn = Number(input.quantityColumn);
  if (
    !Number.isSafeInteger(headerRow) ||
    headerRow < 1 ||
    headerRow > sheet.rows.length
  )
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_MAPPING_HEADER_INVALID",
      "Choose a valid header row.",
    );
  if (
    !Number.isSafeInteger(nameColumn) ||
    nameColumn < 0 ||
    !Number.isSafeInteger(quantityColumn) ||
    quantityColumn < 0 ||
    nameColumn === quantityColumn
  )
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_MAPPING_COLUMNS_INVALID",
      "Map Contract Item Name and Quantity to two different columns.",
    );
  const headers = Array.isArray(sheet.rows[headerRow - 1])
    ? sheet.rows[headerRow - 1]
    : [];
  const maxColumn = Math.max(nameColumn, quantityColumn);
  if (maxColumn >= Math.max(Number(sheet.columnCount) || 0, headers.length))
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_MAPPING_COLUMNS_INVALID",
      "The selected mapping column is outside this worksheet.",
    );
  const documentId = boundedText(input.documentId, "documentId", 1, 100);
  const sourceHash = boundedText(input.sourceHash, "sourceHash", 16, 128);
  const fileName = boundedText(input.fileName, "fileName", 1, 255);
  const rows: Array<Record<string, unknown>> = [];
  const issues: Array<{
    sourceRow: number;
    code: string;
    en: string;
    es: string;
  }> = [];
  let blankRows = 0;
  for (let index = headerRow; index < sheet.rows.length; index += 1) {
    const source = Array.isArray(sheet.rows[index]) ? sheet.rows[index] : [];
    const rawName = String(source[nameColumn] ?? "").trim();
    const rawQuantity = String(source[quantityColumn] ?? "").trim();
    const sourceRow = index + 1;
    if (!rawName && !rawQuantity) {
      blankRows += 1;
      continue;
    }
    if (!rawName) {
      issues.push({
        sourceRow,
        code: "name_required",
        en: "Contract Item Name is empty.",
        es: "El Nombre de la Partida de Contrato está vacío.",
      });
      continue;
    }
    if (!rawQuantity || rawQuantity.includes(",")) {
      issues.push({
        sourceRow,
        code: "quantity_invalid",
        en: "Quantity must be an unambiguous positive number.",
        es: "La Cantidad debe ser un número positivo sin ambigüedad.",
      });
      continue;
    }
    let quantity = "";
    try {
      quantity = exactPositiveAmount(rawQuantity, "quantity");
      if (!positive(quantity)) throw new Error("quantity must be positive");
    } catch {
      issues.push({
        sourceRow,
        code: "quantity_invalid",
        en: "Quantity must be an unambiguous positive number.",
        es: "La Cantidad debe ser un número positivo sin ambigüedad.",
      });
      continue;
    }
    const id = `CI-${crypto
      .createHash("sha256")
      .update(`${documentId}:${sourceHash}:${sheetName}:${sourceRow}`)
      .digest("hex")
      .slice(0, 20)}`;
    rows.push({
      id,
      name: boundedText(rawName, "name", 1, 300),
      quantity,
      provenance: {
        sourceDocumentId: documentId,
        sourceHash,
        fileName,
        sheetName,
        headerRow,
        sourceRow,
        nameColumn,
        quantityColumn,
      },
    });
  }
  if (sheet.truncated)
    issues.push({
      sourceRow: sheet.rows.length + 1,
      code: "preview_truncated",
      en: "This worksheet exceeds the bounded 500-row or 100-column mapping preview.",
      es: "Esta hoja supera la vista de mapeo limitada a 500 filas o 100 columnas.",
    });
  if (input.sheetsTruncated === true)
    issues.push({
      sourceRow: 0,
      code: "workbook_sheets_truncated",
      en: "This workbook has more than 25 sheets. Export the intended sheet to a separate workbook before importing.",
      es: "Este libro tiene más de 25 hojas. Exporte la hoja deseada a un libro separado antes de importar.",
    });
  const result = {
    documentId,
    sourceHash,
    fileName,
    sheetName,
    headerRow,
    columns: Array.from(
      { length: Math.max(Number(sheet.columnCount) || 0, headers.length) },
      (_, index) => ({
        index,
        label:
          String(headers[index] ?? "").trim() ||
          `Column ${spreadsheetColumnLabel(index)}`,
      }),
    ),
    nameColumn,
    quantityColumn,
    rows,
    issues,
    blankRows,
    sourceRowCount: Number(sheet.rowCount) || sheet.rows.length,
  };
  return {
    ...result,
    mappingFingerprint: crypto
      .createHash("sha256")
      .update(JSON.stringify(result))
      .digest("hex"),
  };
}

export function normalizeJobIntakeData(raw: unknown) {
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, any>)
      : {};
  const identity =
    input.identity && typeof input.identity === "object" ? input.identity : {};
  const commercial =
    input.commercial && typeof input.commercial === "object"
      ? input.commercial
      : {};
  const classification = input.classification && typeof input.classification === "object" && !Array.isArray(input.classification) ? input.classification : {};
  const projectDisciplines = normalizeProjectDisciplines(input.projectDisciplines, classification);
  const primaryProjectDiscipline = primaryDiscipline(projectDisciplines, classification);
  const scopeStructure = normalizeProjectLocations(input.scopeStructure ?? {});
  const classificationSnapshot = (source: any = {}) => ({
    disciplineId: optionalText(source.disciplineId ?? classification.disciplineId, "classification.disciplineId", 100),
    disciplineCode: optionalText(source.disciplineCode ?? classification.disciplineCode, "classification.disciplineCode", 64),
    disciplineName: optionalText(source.disciplineName ?? classification.disciplineName, "classification.disciplineName", 200),
    serviceId: optionalText(source.serviceId, "classification.serviceId", 100),
    serviceCode: optionalText(source.serviceCode, "classification.serviceCode", 64),
    serviceName: optionalText(source.serviceName, "classification.serviceName", 200),
    phaseId: optionalText(source.phaseId, "classification.phaseId", 100),
    phaseCode: optionalText(source.phaseCode, "classification.phaseCode", 64),
    phaseName: optionalText(source.phaseName, "classification.phaseName", 200),
  });
  const delivery =
    input.delivery && typeof input.delivery === "object" ? input.delivery : {};
  const governance =
    input.governance && typeof input.governance === "object" ? input.governance : {};
  const team = input.team && typeof input.team === "object" ? input.team : {};
  const review =
    input.review && typeof input.review === "object" ? input.review : {};
  const scopeItems = Array.isArray(input.scopeItems) ? input.scopeItems : [];
  const assignments = Array.isArray(team.assignments) ? team.assignments : [];
  const contractInputs = Array.isArray(commercial.contracts)
    ? commercial.contracts
    : [];
  if (scopeItems.length > 500)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_SCOPE_LIMIT",
      "No more than 500 scope items are accepted.",
    );
  if (assignments.length > 500)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_ASSIGNMENT_LIMIT",
      "No more than 500 assignments are accepted.",
    );
  if (contractInputs.length > 50)
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_CONTRACT_LIMIT",
      "No more than 50 contract profiles are accepted.",
    );
  const contractIds = new Set<string>();
  const normalizedContracts = (
    contractInputs.length
      ? contractInputs
      : [
          {
            id: "PRIMARY",
            title: commercial.title,
            quotationNumber: commercial.quotationNumber,
            contractNumber: commercial.contractNumber,
            counterpartyName: commercial.counterpartyName,
            perspective: commercial.perspective,
            contractType: commercial.contractType,
            paymentTerms: commercial.paymentTerms,
            effectiveDate: commercial.effectiveDate,
            completionDate: commercial.completionDate,
          },
        ]
  ).map((rawContract: any, index: number) => {
    const contract =
      rawContract && typeof rawContract === "object" ? rawContract : {};
    const id =
      optionalText(contract.id, `commercial.contracts[${index}].id`, 100) ||
      `CONTRACT-${index + 1}`;
    if (contractIds.has(id))
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_CONTRACT_ID_DUPLICATE",
        "Contract profile IDs must be unique within the Intake.",
      );
    contractIds.add(id);
    return {
      id,
      title: optionalText(
        contract.title,
        `commercial.contracts[${index}].title`,
        300,
      ),
      quotationNumber: optionalText(
        contract.quotationNumber,
        `commercial.contracts[${index}].quotationNumber`,
        100,
      ),
      contractNumber: optionalText(
        contract.contractNumber,
        `commercial.contracts[${index}].contractNumber`,
        100,
      ),
      counterpartyName: optionalText(
        contract.counterpartyName,
        `commercial.contracts[${index}].counterpartyName`,
        200,
      ),
      perspective: ["upstream", "downstream"].includes(
        String(contract.perspective),
      )
        ? String(contract.perspective)
        : "downstream",
      contractType: [
        "owner_prime",
        "subcontract",
        "purchase_order",
        "consultant_agreement",
        "other_commitment",
      ].includes(String(contract.contractType))
        ? String(contract.contractType)
        : "subcontract",
      reportingType: ["base_contract", "change_order", "additional"].includes(
        String(contract.reportingType),
      )
        ? String(contract.reportingType)
        : index === 0
          ? "base_contract"
          : "additional",
      reportingStatus: ["work_in_progress", "closed"].includes(
        String(contract.reportingStatus),
      )
        ? String(contract.reportingStatus)
          : "work_in_progress",
      lifecycleStatus: ["draft", "executed", "superseded", "terminated", "completed"].includes(String(contract.lifecycleStatus))
        ? String(contract.lifecycleStatus)
        : "draft",
      parentContractId: optionalText(contract.parentContractId, `commercial.contracts[${index}].parentContractId`, 100),
      engagementId: optionalText(contract.engagementId, `commercial.contracts[${index}].engagementId`, 100),
      existingContractId: optionalText(contract.existingContractId, `commercial.contracts[${index}].existingContractId`, 100),
      existingContractVersionId: optionalText(contract.existingContractVersionId, `commercial.contracts[${index}].existingContractVersionId`, 100),
      existingContractFingerprint: optionalText(contract.existingContractFingerprint, `commercial.contracts[${index}].existingContractFingerprint`, 64),
      pricingTemplateVersionId: optionalText(contract.pricingTemplateVersionId, `commercial.contracts[${index}].pricingTemplateVersionId`, 36),
      paymentTerms: optionalText(
        contract.paymentTerms,
        `commercial.contracts[${index}].paymentTerms`,
        1000,
      ),
      effectiveDate: optionalText(
        contract.effectiveDate,
        `commercial.contracts[${index}].effectiveDate`,
        20,
      ),
      completionDate: optionalText(
        contract.completionDate,
        `commercial.contracts[${index}].completionDate`,
        20,
      ),
    };
  });
  const contractLegalKeys = new Set<string>();
  for (const contract of normalizedContracts) {
    if (Boolean(contract.existingContractId) !== Boolean(contract.existingContractVersionId) || Boolean(contract.existingContractId) !== Boolean(contract.existingContractFingerprint))
      throw new FinancialControlError(400, "JOB_INTAKE_EXISTING_CONTRACT_INCOMPLETE", "An existing Contract selection requires its exact Contract, version, and fingerprint together.");
    if (contract.existingContractFingerprint && !/^[a-f0-9]{64}$/.test(contract.existingContractFingerprint))
      throw new FinancialControlError(400, "JOB_INTAKE_EXISTING_CONTRACT_FINGERPRINT_INVALID", "The selected existing Contract fingerprint is invalid.");
    if (contract.parentContractId && (!contractIds.has(contract.parentContractId) || contract.parentContractId === contract.id))
      throw new FinancialControlError(400, "JOB_INTAKE_CONTRACT_PARENT_INVALID", "A parent agreement must reference a different agreement in this Intake.");
    if (contract.reportingType === "change_order" && !contract.parentContractId)
      throw new FinancialControlError(400, "JOB_INTAKE_CHANGE_ORDER_PARENT_REQUIRED", "Every change order must identify its parent base agreement.");
    if (!contract.contractNumber) continue;
    const legalKey = `${contract.perspective}:${contract.contractNumber.toLowerCase()}`;
    if (contractLegalKeys.has(legalKey))
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_CONTRACT_LEGAL_ID_DUPLICATE",
        "Contract profiles must use unique numbers within each perspective.",
      );
    contractLegalKeys.add(legalKey);
  }
  const primaryContract = normalizedContracts[0];
  const scopeItemIds = new Set<string>();
  const normalizedItems = scopeItems.map((rawItem: any, index: number) => {
    const item = rawItem && typeof rawItem === "object" ? rawItem : {};
    const quantity = exact(item.quantity ?? item.plannedHours, `scopeItems[${index}].quantity`);
    // Quantity is the canonical work amount. Preserve the legacy field in the
    // stored contract for compatibility, but derive it instead of accepting a
    // second contradictory user value.
    const plannedHours = quantity;
    const billingHourlyRate = exact(
      item.billingHourlyRate,
      `scopeItems[${index}].billingHourlyRate`,
    );
    const rawRateSource = item.rateSource && typeof item.rateSource === "object" && !Array.isArray(item.rateSource) ? item.rateSource : null;
    const rateSource = rawRateSource ? {
      kind: ["manual_contract_rate", "saved_apu_rate"].includes(String(rawRateSource.kind)) ? String(rawRateSource.kind) : "manual_contract_rate",
      sourceId: optionalText(rawRateSource.sourceId, `scopeItems[${index}].rateSource.sourceId`, 100),
      sourceLabel: optionalText(rawRateSource.sourceLabel, `scopeItems[${index}].rateSource.sourceLabel`, 200),
      unitRate: exact(rawRateSource.unitRate, `scopeItems[${index}].rateSource.unitRate`),
      unit: optionalText(rawRateSource.unit, `scopeItems[${index}].rateSource.unit`, 40) || "Hours",
      currency: contractCurrency(rawRateSource.currency || identity.currency),
      apuPlanVersion: optionalId(rawRateSource.apuPlanVersion, `scopeItems[${index}].rateSource.apuPlanVersion`),
      apuFingerprint: optionalText(rawRateSource.apuFingerprint, `scopeItems[${index}].rateSource.apuFingerprint`, 128) || null,
    } : null;
    if (rateSource && scaledSignedDecimal(rateSource.unitRate) !== scaledSignedDecimal(billingHourlyRate))
      throw new FinancialControlError(400, "JOB_INTAKE_RATE_SOURCE_MISMATCH", "The selected rate source must match the Contract Item unit rate.");
    const id = optionalText(item.id, `scopeItems[${index}].id`, 100);
    if (!id)
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_SCOPE_ID_REQUIRED",
        "Every Contract Item requires an automatically generated stable ID.",
      );
    if (scopeItemIds.has(id))
      throw new FinancialControlError(
        400,
        "JOB_INTAKE_SCOPE_ID_DUPLICATE",
        "Contract Item IDs must be unique within the Intake.",
      );
    scopeItemIds.add(id);
    const packageIds = new Set<string>();
    const workPackages = (Array.isArray(item.workPackages) ? item.workPackages : []).map((entry: any, packageIndex: number) => {
      const packageId = optionalText(entry?.id, `scopeItems[${index}].workPackages[${packageIndex}].id`, 100) || `WP-${id}-${packageIndex + 1}`;
      if (packageIds.has(packageId)) throw new FinancialControlError(400, "JOB_INTAKE_WORK_PACKAGE_DUPLICATE", "Work Package IDs must be unique within a Contract Item.");
      packageIds.add(packageId);
      const dimensionType = ["building", "floor", "zone", "discipline", "system", "phase", "deliverable", "task", "milestone"].includes(String(entry?.dimensionType)) ? String(entry.dimensionType) : "deliverable";
      const packageType = ["shop_drawing", "submittal", "mixed", "deliverable"].includes(String(entry?.packageType)) ? String(entry.packageType) : "deliverable";
      const taskIds = new Set<string>();
      const tasks = (Array.isArray(entry?.tasks) ? entry.tasks : []).map((rawTask: any, taskIndex: number) => {
        const taskId = optionalText(rawTask?.id, `scopeItems[${index}].workPackages[${packageIndex}].tasks[${taskIndex}].id`, 100) || `TASK-${packageId}-${taskIndex + 1}`;
        if (taskIds.has(taskId)) throw new FinancialControlError(400, "JOB_INTAKE_WORK_PACKAGE_TASK_DUPLICATE", "Task IDs must be unique within a Work Package.");
        taskIds.add(taskId);
        const name = optionalText(rawTask?.name, `scopeItems[${index}].workPackages[${packageIndex}].tasks[${taskIndex}].name`, 160);
        if (!name) throw new FinancialControlError(400, "JOB_INTAKE_WORK_PACKAGE_TASK_NAME_REQUIRED", "Every Work Package task requires a name.");
        return { id: taskId, taskCode: optionalText(rawTask?.taskCode, `scopeItems[${index}].workPackages[${packageIndex}].tasks[${taskIndex}].taskCode`, 80) || taskId, name, plannedHours: exact(rawTask?.plannedHours ?? "0", `scopeItems[${index}].workPackages[${packageIndex}].tasks[${taskIndex}].plannedHours`), classification: classificationSnapshot(rawTask?.classification ?? entry?.classification) };
      });
      if (tasks.length > 100) throw new FinancialControlError(400, "JOB_INTAKE_WORK_PACKAGE_TASKS_LIMIT", "A Work Package supports at most 100 task definitions.");
      const location = normalizeProjectLocationRef(entry?.location, scopeStructure);
      return { id: packageId, packageCode: optionalText(entry?.packageCode, `scopeItems[${index}].workPackages[${packageIndex}].packageCode`, 50) || packageId, title: optionalText(entry?.title, `scopeItems[${index}].workPackages[${packageIndex}].title`, 160), dimensionType, dimensionValue: optionalText(entry?.dimensionValue ?? location?.levelName, `scopeItems[${index}].workPackages[${packageIndex}].dimensionValue`, 160), location, packageType, classification: classificationSnapshot(entry?.classification), tasks };
    });
    if (workPackages.length > 100) throw new FinancialControlError(400, "JOB_INTAKE_WORK_PACKAGES_LIMIT", "A Contract Item supports at most 100 Work Packages.");
    return {
      id,
      name: optionalText(item.name, `scopeItems[${index}].name`, 300),
      description: optionalText(
        item.description,
        `scopeItems[${index}].description`,
        2000,
      ),
      plannedHours,
      quantity,
      billingHourlyRate,
      rateSource,
      rateHistory: (Array.isArray(item.rateHistory) ? item.rateHistory : []).slice(-50).map((entry: any, historyIndex: number) => ({
        changedAt: optionalText(entry?.changedAt, `scopeItems[${index}].rateHistory[${historyIndex}].changedAt`, 40),
        before: entry?.before && typeof entry.before === "object" ? entry.before : null,
        after: entry?.after && typeof entry.after === "object" ? entry.after : null,
      })),
      ...(item.productionAllocation == null || item.productionAllocation === "" ? {} : {
        productionAllocation: exact(item.productionAllocation, `scopeItems[${index}].productionAllocation`),
      }),
      contractValue: decimalFromScaled(
        (scaledSignedDecimal(quantity) *
          scaledSignedDecimal(billingHourlyRate) +
          500_000n) /
          1_000_000n,
      ),
      unit: optionalText(item.unit, `scopeItems[${index}].unit`, 40) || "Hours",
      classification: classificationSnapshot(item.classification),
      apuPlanVersion: optionalId(
        item.apuPlanVersion,
        `scopeItems[${index}].apuPlanVersion`,
      ),
      budgetSnapshotLineId: optionalText(
        item.budgetSnapshotLineId,
        `scopeItems[${index}].budgetSnapshotLineId`,
        100,
      ),
      projectCostNodeId: optionalText(
        item.projectCostNodeId,
        `scopeItems[${index}].projectCostNodeId`,
        100,
      ),
      scheduleItemPlacementId: optionalId(
        item.scheduleItemPlacementId,
        `scopeItems[${index}].scheduleItemPlacementId`,
      ),
      assumptions: optionalText(
        item.assumptions,
        `scopeItems[${index}].assumptions`,
        2000,
      ),
      exclusions: optionalText(
        item.exclusions,
        `scopeItems[${index}].exclusions`,
        2000,
      ),
      workflowTemplate: optionalText(
        item.workflowTemplate,
        `scopeItems[${index}].workflowTemplate`,
        100,
      ),
      deliverableType: (() => {
        const type = String(item.deliverableType ?? "GENERAL").trim().toUpperCase();
        if (!["GENERAL","SHOP_DRAWING","SLEEVE"].includes(type))
          throw new FinancialControlError(400,"DELIVERY_WORKFLOW_TYPE_INVALID",`scopeItems[${index}].deliverableType is invalid.`);
        return type;
      })(),
      // Preserve the provenance used by the delivery editor across autosaves.
      // Older records without provenance keep their original fingerprint.
      ...(item.deliveryWorkflowVersionId && (item.deliveryWorkflowSelectionSource === "automatic" || item.deliveryWorkflowSelectionSource === "explicit")
        ? { deliveryWorkflowSelectionSource: item.deliveryWorkflowSelectionSource } : {}),
      deliveryWorkflowVersionId: optionalText(item.deliveryWorkflowVersionId,`scopeItems[${index}].deliveryWorkflowVersionId`,100),
      submittalStrategy: optionalText(item.submittalStrategy, `scopeItems[${index}].submittalStrategy`, 4000),
      milestoneSummary: optionalText(item.milestoneSummary, `scopeItems[${index}].milestoneSummary`, 4000),
      deliveryWorkflowDerivedFromVersionId: optionalText(item.deliveryWorkflowDerivedFromVersionId, `scopeItems[${index}].deliveryWorkflowDerivedFromVersionId`, 100),
      deliveryWorkflowGeneratedStrategy: optionalText(item.deliveryWorkflowGeneratedStrategy, `scopeItems[${index}].deliveryWorkflowGeneratedStrategy`, 4000),
      deliveryWorkflowGeneratedMilestones: optionalText(item.deliveryWorkflowGeneratedMilestones, `scopeItems[${index}].deliveryWorkflowGeneratedMilestones`, 4000),
      contractId:
        optionalText(item.contractId, `scopeItems[${index}].contractId`, 100) ||
        primaryContract.id,
      responsibleParticipantId: optionalText(item.responsibleParticipantId, `scopeItems[${index}].responsibleParticipantId`, 100),
      workPackages,
      provenance:
        item.provenance &&
        typeof item.provenance === "object" &&
        !Array.isArray(item.provenance)
          ? {
              sourceDocumentId: optionalText(
                item.provenance.sourceDocumentId,
                `scopeItems[${index}].provenance.sourceDocumentId`,
                100,
              ),
              source: optionalText(
                item.provenance.source,
                `scopeItems[${index}].provenance.source`,
                40,
              ),
              sourceHash: optionalText(
                item.provenance.sourceHash,
                `scopeItems[${index}].provenance.sourceHash`,
                128,
              ),
              fileName: optionalText(
                item.provenance.fileName,
                `scopeItems[${index}].provenance.fileName`,
                255,
              ),
              sheetName: optionalText(
                item.provenance.sheetName,
                `scopeItems[${index}].provenance.sheetName`,
                200,
              ),
              headerRow: optionalId(
                item.provenance.headerRow,
                `scopeItems[${index}].provenance.headerRow`,
              ),
              sourceRow: optionalId(
                item.provenance.sourceRow,
                `scopeItems[${index}].provenance.sourceRow`,
              ),
              nameColumn: Number.isSafeInteger(
                Number(item.provenance.nameColumn),
              )
                ? Number(item.provenance.nameColumn)
                : null,
              quantityColumn: Number.isSafeInteger(
                Number(item.provenance.quantityColumn),
              )
                ? Number(item.provenance.quantityColumn)
                : null,
            }
          : null,
    };
  });
  if (normalizedItems.some((item) => !contractIds.has(item.contractId)))
    throw new FinancialControlError(
      400,
      "JOB_INTAKE_CONTRACT_ITEM_PROFILE_INVALID",
      "Every Contract Item must reference a contract profile in this Intake.",
    );
  const normalizedAssignments = assignments.map(
    (rawAssignment: any, index: number) => {
      const assignment =
        rawAssignment && typeof rawAssignment === "object" ? rawAssignment : {};
      const plannedHours = exact(
        assignment.plannedHours,
        `assignments[${index}].plannedHours`,
      );
      const internalHourlyRate = exact(
        assignment.internalHourlyRate,
        `assignments[${index}].internalHourlyRate`,
      );
      const incentiveAmount = exact(assignment.incentiveAmount, `assignments[${index}].incentiveAmount`);
      const resourceCount = Number(assignment.resourceCount ?? 1);
      if (!Number.isSafeInteger(resourceCount) || resourceCount < 1 || resourceCount > 100)
        throw new FinancialControlError(400, "JOB_INTAKE_RESOURCE_COUNT_INVALID", "Resource quantity must be between 1 and 100.");
      const scopeItemId = optionalText(
        assignment.scopeItemId,
        `assignments[${index}].scopeItemId`,
        100,
      );
      const scopeContractId = normalizedItems.find(
        (item) => item.id === scopeItemId,
      )?.contractId;
      const selectedScopeItem = normalizedItems.find((item) => item.id === scopeItemId);
      const workPackageId = optionalText(assignment.workPackageId, `assignments[${index}].workPackageId`, 100);
      const workPackageTaskId = optionalText(assignment.workPackageTaskId, `assignments[${index}].workPackageTaskId`, 100);
      const assignmentTargetType =
        optionalText(
          assignment.assignmentTargetType,
          `assignments[${index}].assignmentTargetType`,
          30,
        ) || (workPackageId ? "work_package" : "contract_item");
      if (!new Set(["contract_item", "work_package"]).has(assignmentTargetType))
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_TARGET_INVALID", "Choose either the Contract Item delivery task or a Work Package.");
      if (assignmentTargetType === "work_package" && !workPackageId)
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_PACKAGE_REQUIRED", "Select or create a Work Package for this assignment.");
      if (assignmentTargetType === "contract_item" && workPackageId)
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_TARGET_CONFLICT", "A Contract Item assignment cannot also reference a Work Package.");
      if (workPackageId && !selectedScopeItem?.workPackages.some((workPackage: any) => workPackage.id === workPackageId))
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_PACKAGE_MISMATCH", "The selected Work Package must belong to the assignment's Contract Item.");
      const selectedWorkPackage = selectedScopeItem?.workPackages.find((workPackage: any) => workPackage.id === workPackageId);
      if (workPackageTaskId && !selectedWorkPackage?.tasks.some((task: any) => task.id === workPackageTaskId))
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_PACKAGE_TASK_MISMATCH", "The selected task must belong to the assignment's Work Package.");
      if ((selectedWorkPackage?.tasks.length || 0) > 1 && !workPackageTaskId)
        throw new FinancialControlError(400, "JOB_INTAKE_ASSIGNMENT_PACKAGE_TASK_REQUIRED", "Select the exact task for a Work Package with multiple tasks.");
      const requestedContractId = optionalText(
        assignment.contractId,
        `assignments[${index}].contractId`,
        100,
      );
      const contractId =
        (requestedContractId && contractIds.has(requestedContractId)
          ? requestedContractId
          : scopeContractId) || primaryContract.id;
      if (!contractIds.has(contractId))
        throw new FinancialControlError(
          400,
          "JOB_INTAKE_ASSIGNMENT_CONTRACT_INVALID",
          "Every resource assignment must reference a contract profile in this Intake.",
        );
      if (scopeContractId && scopeContractId !== contractId)
        throw new FinancialControlError(
          400,
          "JOB_INTAKE_ASSIGNMENT_SCOPE_CONTRACT_MISMATCH",
          "The selected Contract Item must belong to the assignment's contract profile.",
        );
      return {
        id:
          optionalText(assignment.id, `assignments[${index}].id`, 100) ||
          `ASSIGN-${index + 1}`,
        userId: optionalId(assignment.userId, `assignments[${index}].userId`),
        personName: optionalText(
          assignment.personName,
          `assignments[${index}].personName`,
          200,
        ),
        role: optionalText(assignment.role, `assignments[${index}].role`, 100),
        locationLabel: optionalText(assignment.locationLabel, `assignments[${index}].locationLabel`, 200),
        resourceCount,
        contractId,
        employmentType:
          optionalText(
            assignment.employmentType,
            `assignments[${index}].employmentType`,
            50,
          ) || "employee",
        scopeItemId,
        assignmentTargetType,
        workPackageId,
        workPackageTaskId,
        apuPlanVersion: selectedScopeItem?.apuPlanVersion ?? null,
        engagementId: "",
        plannedHours,
        internalHourlyRate,
        customerHourlyRate: selectedScopeItem?.billingHourlyRate ?? "0",
        apuCalculationRate: selectedScopeItem?.billingHourlyRate ?? "0",
        budgetedHours: plannedHours,
        incentiveAmount,
        rateProvenance: { internal: "assignment", customer: "contract_item", apu: selectedScopeItem?.apuPlanVersion ? `apu_version:${selectedScopeItem.apuPlanVersion}` : "unlinked" },
        plannedLaborCost: decimalFromScaled(
          (scaledSignedDecimal(plannedHours) *
            scaledSignedDecimal(internalHourlyRate) * BigInt(resourceCount) +
            500_000n) /
            1_000_000n,
        ),
      };
    },
  );
  const relationships = input.relationships && typeof input.relationships === "object" ? input.relationships as any : {};
  const participantIds = new Set<string>();
  const participants = (Array.isArray(relationships.participants) ? relationships.participants : []).map((entry: any, index: number) => {
    const id = optionalText(entry?.id, `relationships.participants[${index}].id`, 100) || `PARTICIPANT-${index + 1}`;
    if (participantIds.has(id)) throw new FinancialControlError(400, "JOB_INTAKE_PARTICIPANT_DUPLICATE", "Each participating company must have a unique stable identifier.");
    participantIds.add(id);
    const role = optionalText(entry?.role, `relationships.participants[${index}].role`, 50) || "other";
    if (!participantRoles.has(role)) throw new FinancialControlError(400, "JOB_INTAKE_PARTICIPANT_ROLE_INVALID", "Choose a supported participating-company role.");
    return { id, companyId: optionalId(entry?.companyId, `relationships.participants[${index}].companyId`), companyName: optionalText(entry?.companyName, `relationships.participants[${index}].companyName`, 200), role, primary: bool(entry?.primary) };
  });
  if (participants.length > 50) throw new FinancialControlError(400, "JOB_INTAKE_PARTICIPANTS_LIMIT", "A job intake supports at most 50 participating companies.");
  const engagementIds = new Set<string>();
  const engagements = (Array.isArray(relationships.engagements) ? relationships.engagements : []).map((entry: any, index: number) => {
    const id = optionalText(entry?.id, `relationships.engagements[${index}].id`, 100) || `ENGAGEMENT-${index + 1}`;
    if (engagementIds.has(id)) throw new FinancialControlError(400, "JOB_INTAKE_ENGAGEMENT_DUPLICATE", "Each company engagement must have a unique stable identifier.");
    engagementIds.add(id);
    const providerParticipantId = optionalText(entry?.providerParticipantId, `relationships.engagements[${index}].providerParticipantId`, 100);
    const customerParticipantId = optionalText(entry?.customerParticipantId, `relationships.engagements[${index}].customerParticipantId`, 100);
    if (!participantIds.has(providerParticipantId) || !participantIds.has(customerParticipantId) || providerParticipantId === customerParticipantId)
      throw new FinancialControlError(400, "JOB_INTAKE_ENGAGEMENT_PARTICIPANT_INVALID", "Every engagement must connect two different participating companies in this Intake.");
    return { id, providerParticipantId, customerParticipantId, providerContactId: optionalId(entry?.providerContactId, `relationships.engagements[${index}].providerContactId`), customerContactId: optionalId(entry?.customerContactId, `relationships.engagements[${index}].customerContactId`), description: optionalText(entry?.description, `relationships.engagements[${index}].description`, 500) };
  });
  if (engagements.length > 100) throw new FinancialControlError(400, "JOB_INTAKE_ENGAGEMENTS_LIMIT", "A job intake supports at most 100 company engagements.");
  for (const contract of normalizedContracts) {
    if (contract.engagementId && !engagementIds.has(contract.engagementId))
      throw new FinancialControlError(400, "JOB_INTAKE_CONTRACT_ENGAGEMENT_INVALID", "Every agreement relationship must reference an engagement in this Intake.");
  }
  for (const item of normalizedItems) {
    if (item.responsibleParticipantId && !participantIds.has(item.responsibleParticipantId))
      throw new FinancialControlError(400, "JOB_INTAKE_SCOPE_OWNER_INVALID", "Every Contract Item owner must be a participating company in this Intake.");
    const contract = normalizedContracts.find((candidate: any) => candidate.id === item.contractId);
    const engagement = contract?.engagementId ? engagements.find((candidate: any) => candidate.id === contract.engagementId) : null;
    if (item.responsibleParticipantId && engagement && ![engagement.providerParticipantId, engagement.customerParticipantId].includes(item.responsibleParticipantId))
      throw new FinancialControlError(400, "JOB_INTAKE_SCOPE_OWNER_ENGAGEMENT_MISMATCH", "The Contract Item owner must participate in its agreement's company engagement.");
  }
  for (const assignment of normalizedAssignments) {
    const contract = normalizedContracts.find((candidate: any) => candidate.id === assignment.contractId);
    assignment.engagementId = contract?.engagementId || "";
  }
  return {
    classification: {
      disciplineId: optionalText(primaryProjectDiscipline.id, "classification.disciplineId", 100),
      disciplineCode: optionalText(primaryProjectDiscipline.code, "classification.disciplineCode", 64),
      disciplineName: optionalText(primaryProjectDiscipline.name, "classification.disciplineName", 200),
      serviceId: optionalText(classification.serviceId, "classification.serviceId", 100),
      serviceCode: optionalText(classification.serviceCode, "classification.serviceCode", 64),
      serviceName: optionalText(classification.serviceName, "classification.serviceName", 200),
      phaseId: optionalText(classification.phaseId, "classification.phaseId", 100),
      phaseCode: optionalText(classification.phaseCode, "classification.phaseCode", 64),
      phaseName: optionalText(classification.phaseName, "classification.phaseName", 200),
    },
    projectDisciplines,
    scopeStructure,
    identity: {
      jobName: optionalText(identity.jobName, "identity.jobName", 300),
      jobCode: optionalText(identity.jobCode, "identity.jobCode", 60),
      clientName: optionalText(identity.clientName, "identity.clientName", 200),
      clientCompany: optionalText(
        identity.clientCompany,
        "identity.clientCompany",
        200,
      ),
      clientCompanyId: optionalId(identity.clientCompanyId, "identity.clientCompanyId"),
      location: optionalText(identity.location, "identity.location", 500),
      currency: identity.currency ? contractCurrency(identity.currency) : "USD",
      primaryContact: optionalText(
        identity.primaryContact,
        "identity.primaryContact",
        200,
      ),
      primaryContactId: optionalId(identity.primaryContactId, "identity.primaryContactId"),
      startDate: optionalText(identity.startDate, "identity.startDate", 20),
      targetCompletionDate: optionalText(
        identity.targetCompletionDate,
        "identity.targetCompletionDate",
        20,
      ),
    },
    relationships: { participants, engagements },
    scopeItems: normalizedItems,
    commercial: {
      contracts: normalizedContracts,
      title: optionalText(primaryContract.title, "commercial.title", 300),
      quotationNumber: optionalText(
        primaryContract.quotationNumber,
        "commercial.quotationNumber",
        100,
      ),
      contractNumber: optionalText(
        primaryContract.contractNumber,
        "commercial.contractNumber",
        100,
      ),
      counterpartyName: optionalText(
        primaryContract.counterpartyName,
        "commercial.counterpartyName",
        200,
      ),
      perspective: primaryContract.perspective,
      contractType: primaryContract.contractType,
      budgetSnapshotId: optionalText(
        commercial.budgetSnapshotId,
        "commercial.budgetSnapshotId",
        100,
      ),
      paymentTerms: optionalText(
        primaryContract.paymentTerms,
        "commercial.paymentTerms",
        1000,
      ),
      effectiveDate: optionalText(
        primaryContract.effectiveDate,
        "commercial.effectiveDate",
        20,
      ),
      completionDate: optionalText(
        primaryContract.completionDate,
        "commercial.completionDate",
        20,
      ),
    },
    delivery: {
      workflowTemplate:
        optionalText(
          delivery.workflowTemplate,
          "delivery.workflowTemplate",
          100,
        ) || DEFAULT_DELIVERY_METHOD,
      submittalStrategy: optionalText(
        delivery.submittalStrategy,
        "delivery.submittalStrategy",
        2000,
      ),
      milestoneSummary: optionalText(
        delivery.milestoneSummary,
        "delivery.milestoneSummary",
        2000,
      ),
    },
    governance: {
      budgetPolicy: normalizeBudgetGovernancePolicy(governance.budgetPolicy),
    },
    team: {
      projectLeaderUserId: optionalId(
        team.projectLeaderUserId,
        "team.projectLeaderUserId",
      ),
      assignments: normalizedAssignments,
    },
    review: {
      sourceConfirmed: bool(review.sourceConfirmed),
      scopeConfirmed: bool(review.scopeConfirmed),
      pricingConfirmed: bool(review.pricingConfirmed),
      contractConfirmed: bool(review.contractConfirmed),
      deliveryConfirmed: bool(review.deliveryConfirmed),
      teamConfirmed: bool(review.teamConfirmed),
    },
  };
}

const ratio = (checks: boolean[]) =>
  checks.length ? checks.filter(Boolean).length / checks.length : 0;
export type JobIntakeCapabilities = {
  package: boolean;
  budget: boolean;
  contracts: boolean;
  costValuePlanner: boolean;
  anyCommercial: boolean;
  fullCommercialActivation: boolean;
};

export const FULL_JOB_INTAKE_CAPABILITIES: JobIntakeCapabilities = {
  package: true,
  budget: true,
  contracts: true,
  costValuePlanner: true,
  anyCommercial: true,
  fullCommercialActivation: true,
};

/** Explicit reviewed amounts, never commercial value or hours used as inferred weights. */
export function assertIntakeProductionAllocation(items: Array<{productionAllocation?: string}>,
  binding: {economicPools?: {directProduction: string}} | null) {
  if (!binding?.economicPools) {
    if (items.some(item => item.productionAllocation !== undefined))
      throw new FinancialControlError(409,"INTAKE_PRODUCTION_APU_REQUIRED","Production allocation requires a published APU with classified economic pools.");
    return;
  }
  if (!items.length || items.some(item => item.productionAllocation === undefined))
    throw new FinancialControlError(409,"INTAKE_PRODUCTION_ALLOCATION_REQUIRED","Enter an explicit production amount for every Work Item, including zero where applicable.");
  const total = items.reduce((sum,item)=>sum+scaledSignedDecimal(exact(item.productionAllocation,"productionAllocation")),0n);
  if (total !== scaledSignedDecimal(binding.economicPools.directProduction))
    throw new FinancialControlError(409,"INTAKE_PRODUCTION_ALLOCATION_TOTAL","Work Item production allocations must equal the contract APU production pool; administration is separate.");
}

export function jobIntakeBudgetLinkRequested(data: JobIntakeData) {
  return Boolean(
    data.commercial.budgetSnapshotId ||
      data.scopeItems.some(
        (item) => item.budgetSnapshotLineId || item.projectCostNodeId,
      ),
  );
}

export function jobIntakeCoreFingerprint(data: JobIntakeData) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        identity: data.identity,
        scopeItems: data.scopeItems.map(
          ({
            billingHourlyRate: _billingHourlyRate,
            apuPlanVersion: _apuPlanVersion,
            budgetSnapshotLineId: _budgetSnapshotLineId,
            projectCostNodeId: _projectCostNodeId,
            contractValue: _contractValue,
            contractId: _contractId,
            ...item
          }) => item,
        ),
        delivery: data.delivery,
        team: {
          projectLeaderUserId: data.team.projectLeaderUserId,
          assignments: data.team.assignments.map(
            (entry: (typeof data.team.assignments)[number]) => {
              const {
                internalHourlyRate: _internalHourlyRate,
                plannedLaborCost: _plannedLaborCost,
                // Derived commercial mirrors change when a saved APU is linked.
                // They are not operational scope, assignment identity, or hours.
                apuPlanVersion: _assignmentApuPlanVersion,
                customerHourlyRate: _customerHourlyRate,
                apuCalculationRate: _apuCalculationRate,
                rateProvenance: _rateProvenance,
                ...assignment
              } = entry;
              return assignment;
            },
          ),
        },
      }),
    )
    .digest("hex");
}

export function assertAuthoritativeBudgetAssociations(
  data: JobIntakeData,
  snapshot: { id: string; projectId: number; currency: string } | null,
  lines: Array<{ id: string; projectCostNodeId: string }>,
  projectId: number,
) {
  if (!snapshot || snapshot.id !== data.commercial.budgetSnapshotId || snapshot.projectId !== projectId)
    throw new FinancialControlError(409, "JOB_INTAKE_BUDGET_SNAPSHOT_INVALID", "The selected approved budget snapshot does not belong to this project.");
  if (snapshot.currency !== data.identity.currency)
    throw new FinancialControlError(409, "JOB_INTAKE_BUDGET_CURRENCY_MISMATCH", "The approved budget snapshot currency must match the Job Intake currency.");
  const authoritativeLines = new Map(lines.map((line) => [line.id, line.projectCostNodeId]));
  for (const item of data.scopeItems) {
    const authoritativeNode = authoritativeLines.get(item.budgetSnapshotLineId);
    if (!authoritativeNode)
      throw new FinancialControlError(409, "JOB_INTAKE_BUDGET_LINE_INVALID", "Every Contract Item must reference a line in the selected approved budget snapshot.");
    if (authoritativeNode !== item.projectCostNodeId)
      throw new FinancialControlError(409, "JOB_INTAKE_BUDGET_NODE_MISMATCH", "A Contract Item budget line and project cost node must match the approved budget snapshot.");
  }
}

export function jobIntakeCompletion(
  data: JobIntakeData,
  documents: Array<{ category: string; removedAt?: unknown }>,
  capabilities: JobIntakeCapabilities = FULL_JOB_INTAKE_CAPABILITIES,
  missingEdtItems: string[] = [],
) {
  const activeDocuments = documents.filter((document) => !document.removedAt);
  const scopeReady =
    data.scopeItems.length > 0 &&
    data.scopeItems.every((item) => item.name && positive(item.quantity) && positive(item.plannedHours));
  // Strategy/milestone prose was removed from the approved Intake UX. Delivery
  // readiness is governed by the selected immutable workflow, not hidden prose.
  const deliveryGuidanceReady = data.scopeItems.length > 0;
  // Commercial activation promises an EDT-backed Work Item. Its floor/area and
  // permanent trade identity must therefore exist before Intake says "ready".
  const edtSourceRequired = capabilities.fullCommercialActivation && jobIntakeBudgetLinkRequested(data);
  const edtSourceReady = missingEdtItems.length === 0 && (!edtSourceRequired || data.scopeItems.every((item) =>
    !!item.deliverableType && item.workPackages.length === 1 &&
    ["floor", "zone"].includes(item.workPackages[0]!.dimensionType) &&
    !!item.workPackages[0]!.dimensionValue &&
    !!item.workPackages[0]!.classification.disciplineId &&
    !!item.workPackages[0]!.classification.disciplineCode,
  ));
  const pricingReady =
    data.scopeItems.length > 0 &&
    data.scopeItems.every((item) => positive(item.billingHourlyRate));
  const contractItemsReady =
    data.scopeItems.length > 0 &&
    data.scopeItems.every(
      (item) => item.budgetSnapshotLineId && item.projectCostNodeId,
    );
  const plannedHours = data.scopeItems.reduce(
    (sum, item) => sum + scaledSignedDecimal(item.plannedHours),
    0n,
  );
  const assignedHours = data.team.assignments.filter((assignment: any) => assignment.userId != null || assignment.personName).reduce(
    (sum: bigint, assignment: any) =>
      sum + scaledSignedDecimal(assignment.plannedHours),
    0n,
  );
  const teamReady =
    data.team.assignments.every(
      (assignment: any) =>
        assignment.role &&
        assignment.scopeItemId &&
        data.scopeItems.some((item) => item.id === assignment.scopeItemId) &&
        positive(assignment.plannedHours),
    );
  const teamRatesReady =
    teamReady &&
    data.team.assignments.every((assignment: any) =>
      positive(assignment.internalHourlyRate),
    );
  const assignedContractIds = new Set(
    data.scopeItems.map((item) => item.contractId),
  );
  const contractTermsReady =
    data.commercial.contracts.length > 0 &&
    data.commercial.contracts.every(
      (contract: any) =>
        contract.title &&
        contract.contractNumber &&
        contract.counterpartyName &&
        assignedContractIds.has(contract.id),
    );
  const budgetLinkRequested = jobIntakeBudgetLinkRequested(data);
  const budgetReady =
    !budgetLinkRequested ||
    (!!data.commercial.budgetSnapshotId && contractItemsReady);
  const stageChecks: Record<JobIntakeStage, boolean[]> = {
    documents: activeDocuments.length ? [data.review.sourceConfirmed] : [],
    identity: [
      !!data.identity.jobName,
      !!data.identity.jobCode,
      !!data.identity.clientName,
      !!data.identity.currency,
    ],
    scope: [data.scopeItems.length > 0, scopeReady, edtSourceReady, data.review.scopeConfirmed],
    pricing: capabilities.costValuePlanner
      ? [pricingReady, data.review.pricingConfirmed]
      : [],
    contract: [
      ...(capabilities.contracts
        ? [contractTermsReady, data.review.contractConfirmed]
        : []),
      ...(capabilities.budget && budgetLinkRequested ? [budgetReady] : []),
    ],
    delivery: [
      deliveryGuidanceReady,
      data.review.deliveryConfirmed,
    ],
    team: [
      teamReady,
      ...(capabilities.budget ? [teamRatesReady] : []),
      data.review.teamConfirmed,
    ],
    review: [
      ...(activeDocuments.length ? [data.review.sourceConfirmed] : []),
      data.review.scopeConfirmed,
      ...(capabilities.costValuePlanner ? [data.review.pricingConfirmed] : []),
      ...(capabilities.contracts ? [data.review.contractConfirmed] : []),
      data.review.deliveryConfirmed,
      data.review.teamConfirmed,
    ],
  };
  const baseWeights: Record<JobIntakeStage, number> = {
    documents: 10,
    identity: 10,
    scope: 20,
    pricing: 20,
    contract: 15,
    delivery: 10,
    team: 10,
    review: 5,
  };
  const requiredWeight = JOB_INTAKE_STAGES.reduce(
    (sum, key) => sum + (stageChecks[key].length ? baseWeights[key] : 0),
    0,
  );
  const stages = JOB_INTAKE_STAGES.map((key) => {
    const required = stageChecks[key].length > 0;
    const progress = Math.round(ratio(stageChecks[key]) * 100);
    return {
      key,
      required,
      weight: required ? baseWeights[key] : 0,
      progress: required ? progress : 100,
      status: required
        ? progress === 100
          ? "complete"
          : progress === 0
            ? "not_started"
            : "in_progress"
        : "optional",
    };
  });
  const percent = requiredWeight
    ? Math.round(
        (stages.reduce(
          (sum, stage) => sum + (stage.weight * stage.progress) / 100,
          0,
        ) *
          100) /
          requiredWeight,
      )
    : 100;
  const missingItems = [
    !data.identity.jobName && {
      code: "job_name",
      en: "Enter the job name.",
      es: "Ingrese el nombre del trabajo.",
    },
    !data.identity.jobCode && {
      code: "job_code",
      en: "Enter the job code.",
      es: "Ingrese el código del trabajo.",
    },
    !data.identity.clientName && {
      code: "client",
      en: "Enter the client.",
      es: "Ingrese el cliente.",
    },
    !scopeReady && {
      code: "scope",
      en: "Give each Contract Item a name and positive Quantity.",
      es: "Complete cada Partida de Contrato con nombre y Cantidad positiva.",
    },
    !edtSourceReady && {
      code: "edt_source",
      en: missingEdtItems.length ? "Supply a floor or area, trade and delivery workflow for: " + missingEdtItems.join(", ") : "Give every Contract Item one floor or area Work Package with an approved discipline and deliverable type before activation.",
      es: missingEdtItems.length ? "Indique piso o zona, disciplina y flujo de entrega para: " + missingEdtItems.join(", ") : "Antes de activar, asigne a cada Partida de Contrato un Paquete de Trabajo de piso o zona con disciplina aprobada y tipo de entregable.",
    },
    capabilities.costValuePlanner &&
      !pricingReady && {
        code: "pricing",
      en: "Enter a positive unit rate for every scope item.",
        es: "Ingrese una tarifa facturable positiva para cada partida.",
      },
    capabilities.budget &&
      budgetLinkRequested &&
      !contractItemsReady && {
        code: "budget_mapping",
        en: "Map every scope item to an approved budget line.",
        es: "Vincule cada partida con una línea de presupuesto aprobada.",
      },
    capabilities.contracts &&
      data.commercial.contracts.some((contract: any) => !contract.title) && {
        code: "contract_title",
        en: "Enter a name for every contract or quote.",
        es: "Ingrese un nombre para cada contrato o cotización.",
      },
    capabilities.contracts &&
      data.commercial.contracts.some(
        (contract: any) => !contract.contractNumber,
      ) && {
        code: "contract_number",
        en: "Enter the negotiated number for every contract profile.",
        es: "Ingrese el número de contrato negociado.",
      },
    capabilities.contracts &&
      data.commercial.contracts.some(
        (contract: any) => !contract.counterpartyName,
      ) && {
        code: "counterparty",
        en: "Enter the counterparty for every contract profile.",
        es: "Ingrese la contraparte contractual.",
      },
    capabilities.contracts &&
      data.commercial.contracts.some(
        (contract: any) => !assignedContractIds.has(contract.id),
      ) && {
        code: "contract_assignment",
        en: "Assign at least one Contract Item to every contract profile.",
        es: "Asigne al menos una Partida de Contrato a cada perfil de contrato.",
      },
    capabilities.budget &&
      budgetLinkRequested &&
      !data.commercial.budgetSnapshotId && {
        code: "budget_snapshot",
        en: "Select the approved budget snapshot.",
        es: "Seleccione el presupuesto aprobado.",
      },
    !teamReady && {
      code: "team",
      en: "Complete each resource plan row with a role, scope item and planned hours, or remove it.",
      es: "Complete cada fila del plan con rol, partida y horas previstas, o elimínela.",
    },
    capabilities.budget &&
      !teamRatesReady && {
        code: "internal_rates",
        en: "Enter internal hourly costs for the resource plan.",
        es: "Ingrese los costos horarios internos del plan de recursos.",
      },
    !(
      (!activeDocuments.length || data.review.sourceConfirmed) &&
      data.review.scopeConfirmed &&
      data.review.deliveryConfirmed &&
      data.review.teamConfirmed &&
      (!capabilities.costValuePlanner || data.review.pricingConfirmed) &&
      (!capabilities.contracts || data.review.contractConfirmed)
    ) && {
      code: "confirmations",
      en: "Complete the required final confirmations.",
      es: "Complete las confirmaciones finales requeridas.",
    },
  ].filter(Boolean) as Array<{ code: string; en: string; es: string }>;
  const missing = missingItems.map((item) => item.en);
  const totals = {
    plannedHours: decimalFromScaled(plannedHours),
    assignedHours: decimalFromScaled(assignedHours),
    unassignedHours: decimalFromScaled(
      plannedHours > assignedHours ? plannedHours - assignedHours : 0n,
    ),
    contractValue: decimalFromScaled(
      data.scopeItems.reduce(
        (sum, item) => sum + scaledSignedDecimal(item.contractValue),
        0n,
      ),
    ),
    plannedLaborCost: decimalFromScaled(
      data.team.assignments.reduce(
        (sum: bigint, item: any) =>
          sum + scaledSignedDecimal(item.plannedLaborCost),
        0n,
      ),
    ),
  };
  const overlayReadiness = {
    costValuePlanner: !capabilities.costValuePlanner
      ? "not_entitled"
      : pricingReady
        ? "ready"
        : "requires_input",
    budget: !capabilities.budget
      ? "not_entitled"
      : budgetReady
        ? "ready"
        : "requires_input",
    contracts: !capabilities.contracts
      ? "not_entitled"
      : contractTermsReady
        ? "ready"
        : "requires_input",
    automaticCommercialActivation: !capabilities.fullCommercialActivation
      ? "not_entitled"
      : budgetLinkRequested && pricingReady && budgetReady && contractTermsReady
        ? "ready"
        : "requires_input",
  };
  const optionalItems = [
    !activeDocuments.length && { code: "source_document", en: "Source document", es: "Documento fuente" },
    !data.identity.location && { code: "location", en: "Job location", es: "Ubicación del trabajo" },
    !data.identity.primaryContactId && !data.identity.primaryContact && { code: "primary_contact", en: "Primary contact", es: "Contacto principal" },
    (!data.identity.startDate || !data.identity.targetCompletionDate) && { code: "schedule_dates", en: "Start and target completion dates", es: "Fechas de inicio y terminación prevista" },
    !data.delivery.milestoneSummary && { code: "milestones", en: "Milestone summary", es: "Resumen de hitos" },
    capabilities.contracts && data.commercial.contracts.some((contract: any) => !contract.paymentTerms) && { code: "payment_terms", en: "Contract payment terms", es: "Condiciones de pago contractuales" },
  ].filter(Boolean) as Array<{ code: string; en: string; es: string }>;
  const assignmentCoveragePercent = plannedHours > 0n
    ? Math.min(100, Number((assignedHours * 10000n) / plannedHours) / 100)
    : 0;
  const financialChecks = data.scopeItems.flatMap((item) => [
    ...(!capabilities.costValuePlanner ? [] : [positive(item.billingHourlyRate)]),
    ...(!capabilities.budget || !budgetLinkRequested ? [] : [!!item.budgetSnapshotLineId, !!item.projectCostNodeId]),
  ]);
  const financialSetupPercent = financialChecks.length ? Math.round(ratio(financialChecks) * 100) : null;
  return {
    percent,
    stages,
    missing,
    missingItems,
    ready: percent === 100 && missing.length === 0,
    totals,
    capabilities,
    overlayReadiness,
    readinessSummary: {
      setup: { percent, ready: percent === 100 && missing.length === 0, missingRequiredCount: missingItems.length },
      optionalItems,
      optionalItemsRemaining: optionalItems.length,
      work: {
        assignmentCoveragePercent,
        plannedHours: decimalFromScaled(plannedHours),
        assignedHours: decimalFromScaled(assignedHours),
      },
      financial: {
        applicable: financialSetupPercent != null,
        setupPercent: financialSetupPercent,
      },
    },
    coreFingerprint: jobIntakeCoreFingerprint(data),
    fingerprint: crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          data,
          documents: activeDocuments.map((d) => d.category),
          percent,
          totals,
          capabilities,
        }),
      )
      .digest("hex"),
  };
}

export function assertJobIntakeActivationConfirmation(
  completion: ReturnType<typeof jobIntakeCompletion>,
  confirmationFingerprint: unknown,
) {
  if (!completion.ready)
    throw new FinancialControlError(
      409,
      "JOB_INTAKE_NOT_READY",
      `Complete the intake before activation: ${completion.missing.join(" ")}`,
    );
  if (completion.fingerprint !== String(confirmationFingerprint ?? ""))
    throw new FinancialControlError(
      409,
      "JOB_INTAKE_CONFIRMATION_STALE",
      "The saved Intake changed after confirmation. Reload the current readiness result before activation.",
    );
}
