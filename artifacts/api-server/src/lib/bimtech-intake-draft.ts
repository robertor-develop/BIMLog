import { normalizeJobIntakeData } from "./job-intake-contract";
import { BimtechSetupPackageError } from "./bimtech-setup-package";

// External IDs are stable source references, never local catalog, user or workflow IDs.
export function projectBimtechDraft(raw: unknown, pkg: any, untouched = raw == null, acceptHourChanges = false) {
  const previous = normalizeJobIntakeData(raw);
  const modules = pkg.modules;
  const included = (key: string) => pkg.manifest.modules.some((entry: any) =>
    entry.key === key && entry.status === "INCLUDED" && !entry.redacted) ? modules[key] : undefined;
  const project = included("project")?.record;
  const client = included("client")?.record;
  const contract = included("contract")?.record;
  const hourChanges: Array<{id:string;name:string;before:string;after:string}> = [];
  const preserved: string[] = [];
  const added: string[] = [];
  const fill = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    const next = { ...target };
    for (const [key, value] of Object.entries(source)) {
      if (typeof value !== "string" || !value.trim() || next[key] === value) continue;
      if (next[key]) preserved.push(key);
      else { next[key] = value; added.push(key); }
    }
    return next;
  };
  const baseline = included("financialBaseline");
  const currencies = new Set([contract?.currency_code, baseline?.version?.currency_code]
    .filter(Boolean).map(value => String(value).trim().toUpperCase()));
  const currency = [...currencies][0] ?? previous.identity.currency;
  if (currencies.size > 1 || (currency !== previous.identity.currency &&
      (!untouched || previous.scopeItems.length || previous.commercial.contracts.some((c: {existingContractId?: string | null; contractNumber?: string | null}) => c.existingContractId || c.contractNumber)))) {
    throw new BimtechSetupPackageError(409, "BIMTECH_PACKAGE_CURRENCY_CONFLICT",
      "Package and destination currencies differ. Check the contract and baseline before importing.");
  }
  if (currency !== previous.identity.currency) added.push("currency");
  const identity = fill({ ...previous.identity, currency }, {
    jobCode: project?.code, jobName: project?.name,
    clientName: client?.display_name ?? client?.legal_name, clientCompany: client?.legal_name,
    startDate: contract?.effective_date, targetCompletionDate: contract?.planned_completion_date,
  });
  const contracts = [...previous.commercial.contracts];
  const primary = contracts[0];
  if (contract && !primary.existingContractId && contracts.length === 1 &&
      (!primary.contractNumber || primary.contractNumber === contract.contract_code) &&
      (!contract.currency_code || contract.currency_code === currency)) {
    contracts[0] = { ...primary, ...fill(primary, {
      contractNumber: contract.contract_code, title: contract.title, counterpartyName: client?.legal_name,
      effectiveDate: contract.effective_date, completionDate: contract.planned_completion_date,
    }) };
  } else if (contract) preserved.push("contracts");
  const nodes: any[] = included("executionPlan")?.nodes ?? [];
  const scope: any[] = included("scope")?.workItems ?? [];
  if (!Array.isArray(nodes) || !Array.isArray(scope)) {
    throw new BimtechSetupPackageError(422, "BIMTECH_PACKAGE_PLAN", "Invalid work item or execution plan list.");
  }
  for (const row of [...scope, ...nodes]) {
    if (!row?.id || (row.project_id && row.project_id !== pkg.manifest.project.id) ||
        (row.organization_id && row.organization_id !== pkg.manifest.project.organizationId)) {
      throw new BimtechSetupPackageError(422, "BIMTECH_PACKAGE_RECORD_SCOPE", "Scope or plan record outside the source project.");
    }
  }
  const items = new Map(scope.map(item => [item.id, item]));
  if (items.size !== scope.length) throw new BimtechSetupPackageError(422,"BIMTECH_PACKAGE_SCOPE_LINK","Duplicate scope identity.");
  const rateByItem = new Map<string, Set<string | null>>();
  if (baseline?.version?.approved_at && baseline.version.currency_code === currency) {
    const rows = (key: string): any[] => {
      const list = baseline[key] ?? [];
      if (!Array.isArray(list) || list.some(row => !row?.id ||
        row.project_id !== pkg.manifest.project.id || row.organization_id !== pkg.manifest.project.organizationId ||
        row.financial_baseline_version_id !== baseline.version.id)) {
        throw new BimtechSetupPackageError(422,"BIMTECH_PACKAGE_RATE_SCOPE","Financial rate references outside the approved baseline.");
      }
      return list;
    };
    const rates = new Map(rows("rateLines").map(row => [row.id, row]));
    const buckets = new Map(rows("bucketAdjustments").map(row => [row.rate_bucket_id, row.rate_line_id]));
    for (const unit of rows("allocationUnits")) {
      if (!unit.work_item_id) continue;
      const rate = rates.get(buckets.get(unit.rate_bucket_id));
      const values = rateByItem.get(unit.work_item_id) ?? new Set<string | null>();
      values.add(rate?.currency_code === currency ? rate.effective_rate ?? null : null);
      rateByItem.set(unit.work_item_id, values);
    }
  }
  const scopeItems: Array<Record<string, unknown> & {id: string}> = previous.scopeItems.map(row => ({ ...row }));
  const deliverables = new Map((included("scope")?.deliverableTypes ?? []).map((row: any) => [row.id,row.code]));
  let pricedItems = 0;
  const ids = new Set(scopeItems.map(item => item.id));
  const seen = new Set<string>();
  for (const node of nodes) {
    if (node.node_kind !== "WORK_ITEM") continue;
    const item = items.get(node.work_item_id);
    if (!item || !item.id || seen.has(item.id)) {
      throw new BimtechSetupPackageError(422, "BIMTECH_PACKAGE_SCOPE_LINK", "Execution plan work item does not uniquely match the package scope.");
    }
    seen.add(item.id);
    if (item.effective_status !== "ACTIVE") continue;
    const id = "BIMTECH-" + item.id;
    if (ids.has(id)) {
      const existing = scopeItems.find(row => row.id === id)!;
      const after = String(node.budget_hours ?? "");
      if (existing.unit === "Hours" && /^\d+(?:\.\d{1,6})?$/.test(after) &&
          Number(after) !== Number(existing.plannedHours)) {
        hourChanges.push({ id, name: String(existing.name), before: String(existing.plannedHours), after });
        if (acceptHourChanges) {
          existing.quantity = after;
          existing.plannedHours = after;
          continue;
        }
      }
      preserved.push(String(existing.name || node.display_name));
      continue;
    }
    const values = rateByItem.get(item.id);
    const billingHourlyRate = values?.size === 1 ? [...values][0] : undefined;
    if (billingHourlyRate) pricedItems++;
    const kind = deliverables.get(item.deliverable_type_id);
    scopeItems.push({ id, name: node.display_name, quantity: node.budget_hours, unit: "Hours",
      deliverableType: kind === "SHOPS" ? "SHOP_DRAWING" : kind === "SLEEVES" ? "SLEEVE" : "GENERAL",
      billingHourlyRate });
  }
  const changed = (acceptHourChanges && hourChanges.length > 0) || added.length > 0 || scopeItems.length !== previous.scopeItems.length;
  const data = normalizeJobIntakeData({ ...previous, identity, commercial: { ...previous.commercial, contracts },
    scopeItems, review: changed ? {} : previous.review });
  return { data, added, hourChanges, preserved, pricedItems, newItems: scopeItems.length - previous.scopeItems.length };
}
