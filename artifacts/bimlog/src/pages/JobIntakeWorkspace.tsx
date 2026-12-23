import { IntakeSourceRemoval } from "@/components/job-intake/IntakeSourceRemoval";
import { IntakeCommercialReadiness } from "@/components/job-intake/IntakeCommercialReadiness";
import { IntakeContractConnection } from "@/components/job-intake/IntakeContractConnection";
import { GenericResourcePlan } from "@/components/job-intake/GenericResourcePlan";
import { IntakeDeliveryItems } from "@/components/job-intake/IntakeDeliveryItems";
import { EmailReadinessSection } from "@/components/job-intake/EmailReadinessSection";
import { IntakeResumeNotice } from "@/components/job-intake/IntakeResumeNotice";
import { OperationsReturnBanner } from "@/components/layout/OperationsReturnBanner";
import { isBimtechDeliveryCompany } from "@/lib/shop-drawing-delivery";
import { intakeResumeTarget, parseIntakeResume, withIntakeReturn } from "@/lib/return-context";
import { intakeReadinessLabel } from "@/lib/intake-readiness-presentation";
import { hydrateSelectedDeliveryWorkflowGuidance } from "@/lib/job-intake-delivery-defaults";
import { BimtechSetupPackageImport } from "./BimtechSetupPackageImport";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import {
  ArrowLeft,
  CheckCircle2,
  FileUp,
  HelpCircle,
  Plus,
  Save,
  Trash2,
  Zap,
} from "lucide-react";
import { FinancialProjectShell } from "@/components/layout/FinancialProjectShell";
import { downloadGovernedCurrentViewPdf, PrintPdfButton } from "@/components/PrintPdfButton";
import { ContractItemBulkEditor } from "@/components/job-intake/ContractItemBulkEditor";
import { LegacyProjectClassificationNotice } from "@/components/job-intake/LegacyProjectClassificationNotice";
import { CompanyJobMap } from "@/components/job-intake/CompanyJobMap";
import { WorkPackageBuilder } from "@/components/job-intake/WorkPackageBuilder";
import { ProjectCompanyCreator, type CreatedProjectCompany } from "@/components/job-intake/ProjectCompanyCreator";
import { ProjectContactCreator, type CreatedProjectContact } from "@/components/job-intake/ProjectContactCreator";
import { useAuthStore } from "@/store/auth";
import { useI18n } from "@/lib/i18n";
import { useConfig } from "@/lib/config-context";
import { PRODUCT_TERM_HELP, PRODUCT_TERMS } from "@/lib/adoption-journey";
import { jobIntakeSaveConfidence, type JobIntakeSaveState } from "@/lib/job-intake-save-confidence";
import { jobIntakeActivationMatches, jobIntakeActivationPreview, jobIntakeActivationStructure, jobIntakeActiveChangeDestinations, jobIntakeBlockerDestination } from "@/lib/job-intake-activation-preview";
import { jobIntakeLifecycle, jobIntakeLifecycleCopy } from "@/lib/job-intake-lifecycle";
import { activeIntakeEditGuidance, activeIntakeConfirmationLabel, activeIntakeNextActions } from "@/lib/job-intake-active-review";
import {
  clientCompanyOptions as buildClientCompanyOptions,
  authoritativeCompanyOptions,
  contactBelongsToCompany,
  primaryContactOptions as buildPrimaryContactOptions,
} from "@/lib/job-intake-directory-options";

import { applySoleApuToUnboundItems, contractApuCoverage, soleCompatibleApuVersion } from "@/lib/job-intake-apu-default";
import { selectDeliveryWorkflow } from "@/lib/job-intake-delivery-defaults";
import {
  blankJobIntakeData,
  clearMatchingJobIntakeRecovery,
  jobIntakeStages,
  preserveJobIntakeActiveStage,
  preserveJobIntakeActiveItem,
  preserveJobIntakeRecovery,
  preserveJobIntakeSetupMode,
  readJobIntakeActiveStage,
  readJobIntakeActiveItem,
  readJobIntakeRecovery,
  removeJobIntakeRecovery,
  resolveJobIntakeRecovery,
  jobIntakeIsActivated,
  jobIntakeIsCanonicalReadOnly,
  jobIntakeSavedSignalKey,
  signalJobIntakeSaved,
  type JobIntakeStage,
} from "@/lib/job-intake-workspace-state";
import {
  buildJobIntakeMappingRequest,
  defaultJobIntakeMappingForm,
  jobIntakeDocumentAssistance,
  jobIntakeMappingSheet,
  prepareJobIntakeUpload,
  type JobIntakeMappingForm,
} from "@/lib/job-intake-document-contract";

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
class JobIntakeRequestError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}
const reportIntakeWorkflowFailure = (code: "JOB_INTAKE_AUTOSAVE_RETRY_FAILED" | "JOB_INTAKE_AUTOSAVE_FAILED") =>
  console.error(JSON.stringify({ event: "bimlog_workflow_failure", code }));
const stages = jobIntakeStages.filter(stage => stage !== "documents");
type IntakeStage = JobIntakeStage;
const blank = blankJobIntakeData;

const css = `
.ji-navigation-link{display:inline-flex;align-items:center;gap:6px;border:1px solid #cbd5e1;border-radius:8px;padding:9px 12px;margin:4px 8px 4px 0;color:#1d4ed8;background:#fff;text-decoration:underline}.ji-navigation-link.ji-primary-link{border-color:#1d4ed8;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:700}.ji-workspace{border:0;padding:0;margin:0;min-width:0}
.ji-head-tools{margin-top:12px;max-width:680px;border:1px solid #d9e1ec;border-radius:10px;background:#fff}.ji-head-tools>summary{cursor:pointer;padding:10px 12px;font-size:12px;font-weight:800;color:#334155}.ji-head-tools>.ji-actions{margin:0;padding:0 12px 12px}
.ji-resume{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:start;margin:0 0 16px;padding:13px 14px;border:1px solid #86efac;border-left:4px solid #15803d;border-radius:10px;background:#f0fdf4;color:#14532d}.ji-resume strong{display:block}.ji-resume p{margin:3px 0 0;color:#166534}.ji-resume button{padding:5px;border-color:transparent;background:transparent;color:#14532d}
.ji [data-intake-return-focus="true"]{outline:3px solid #22c55e;outline-offset:4px;transition:outline-color .2s ease}
.ji{max-width:1180px;margin:0 auto;padding:24px 0 80px}.ji *{box-sizing:border-box}.ji-head{display:flex;justify-content:space-between;gap:18px;align-items:flex-start;margin-bottom:18px}.ji h1{font-size:30px;margin:4px 0}.ji p{color:#536174}.ji-progress{min-width:260px;padding:16px;border:1px solid #d9e1ec;border-radius:14px;background:#fff}.ji-progress strong{font-size:26px}.ji-bar{height:9px;background:#e8edf5;border-radius:99px;overflow:hidden;margin-top:8px}.ji-bar span{display:block;height:100%;background:#2563eb}.ji-layout{display:grid;grid-template-columns:220px minmax(0,1fr);gap:18px}.ji-nav{position:sticky;top:16px;align-self:start;background:#fff;border:1px solid #d9e1ec;border-radius:14px;padding:10px}.ji-nav button{width:100%;border:0;background:transparent;padding:10px;border-radius:9px;text-align:left;display:flex;justify-content:space-between;cursor:pointer}.ji-nav button.on{background:#eaf1ff;color:#1649ad;font-weight:700}.ji-stages{display:flex;flex-direction:column}.ji-stages>.ji-advanced-return{order:0}.ji-stages>.ji-field-legend{order:1}.ji-stages>.ji-actions{order:2}.ji-fields>#ji-documents{order:4}.ji-fields>#ji-identity{order:3}.ji-fields>#ji-contract{order:5}.ji-fields>#ji-scope{order:6}.ji-fields>#ji-delivery{order:7}.ji-fields>#ji-team{order:8}.ji-fields>#ji-review{order:9}.ji-stages>.ji-footer{order:10}.ji-card{background:#fff;border:1px solid #d9e1ec;border-radius:14px;padding:20px;margin-bottom:16px;scroll-margin-top:20px}.ji-card h2{margin:0 0 4px;font-size:19px}.ji-guide{background:#eff6ff;border-left:4px solid #2563eb;padding:12px;margin:12px 0;border-radius:6px;color:#334155}.ji-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.ji-grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}.ji label{display:grid;gap:5px;font-size:12px;font-weight:700;color:#475569}.ji input,.ji select,.ji textarea{width:100%;border:1px solid #cbd5e1;border-radius:8px;padding:10px;background:#fff;color:#0f172a}.ji textarea{min-height:78px;resize:vertical}.ji button{border:1px solid #cbd5e1;border-radius:8px;padding:9px 12px;background:#fff;cursor:pointer}.ji button.primary{background:#1d4ed8;color:#fff;border-color:#1d4ed8;font-weight:700}.ji button.danger{color:#b42318}.ji button:disabled{opacity:.5;cursor:not-allowed}.ji-row{border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-top:10px}.ji-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px}.ji-rate{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:14px;margin:12px 0}.ji-rate strong{display:block;color:#166534}.ji-total{font-size:15px;font-weight:800;color:#0f3f9f}.ji-missing{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:12px}.ji-check{display:flex!important;grid-template-columns:18px 1fr!important;align-items:flex-start;gap:8px!important;font-size:14px!important}.ji-check input{width:auto;margin-top:2px}.ji-doc{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid #e2e8f0;padding:10px 0}.ji-footer{position:sticky;bottom:82px;display:flex;justify-content:space-between;gap:10px;padding:12px 14px;border:1px solid #cbd5e1;background:rgba(255,255,255,.96);border-radius:12px;box-shadow:0 8px 30px rgba(15,23,42,.12)}.ji-save-state{font-size:12px;font-weight:700;color:#475569}.ji-save-state.saving,.ji-save-state.unsaved{color:#9a3412}.ji-save-state.error{color:#b42318}.ji-error{background:#fff1f2;color:#9f1239;border:1px solid #fecdd3;padding:12px;border-radius:10px;margin-bottom:12px}.ji-ok{background:#ecfdf5;color:#166534;padding:10px;border-radius:9px}.ji-small{font-size:12px;color:#64748b}.ji-upload{display:grid;grid-template-columns:1fr 160px 140px auto;gap:8px;align-items:end}.ji-paid{display:inline-flex;align-items:center;border-radius:999px;padding:3px 8px;background:#fff7ed;color:#9a3412;font-size:10px;font-weight:800;margin-left:8px}.ji-lock{background:#f8fafc;border:1px dashed #94a3b8;border-radius:10px;padding:14px;color:#475569;margin:10px 0}.ji-activation{background:#ecfdf5;border:1px solid #86efac;border-radius:12px;padding:16px;margin-bottom:16px}.ji-activation-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}.ji-stat{background:#fff;border:1px solid #d1fae5;border-radius:8px;padding:10px}.ji-nav em{font-size:9px;color:#9a3412;font-style:normal}@media(max-width:900px){.ji-layout{grid-template-columns:1fr}.ji-nav{position:static;display:flex;overflow:auto}.ji-nav button{min-width:145px}.ji-grid,.ji-grid.three,.ji-activation-grid{grid-template-columns:1fr}.ji-upload{grid-template-columns:1fr}.ji-head{display:block}.ji-progress{margin-top:12px}}
.ji-mapper{margin:14px 0;padding:16px;border:1px solid #93c5fd;border-radius:12px;background:#f8fbff}.ji-mapper-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.ji-mapper-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}.ji-preview{overflow:auto;margin-top:12px}.ji-preview table{width:100%;border-collapse:collapse;font-size:12px}.ji-preview th,.ji-preview td{padding:7px;border:1px solid #dbe4f0;text-align:left}.ji-preview th{background:#eaf1ff}.ji-issues{color:#9f1239;font-weight:700}@media(max-width:900px){.ji-mapper-grid{grid-template-columns:1fr 1fr}}@media(max-width:600px){.ji-mapper-grid{grid-template-columns:1fr}.ji-mapper-head{display:block}}
.ji-quick{background:#fff;border:1px solid #d9e1ec;border-radius:16px;padding:22px}.ji-quick-head{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}.ji-quick-head h2{margin:5px 0}.ji-quick-head button,.ji-quick-question button,.ji-quick-nav button{display:inline-flex;gap:7px;align-items:center}.ji-quick-kicker{color:#1d4ed8;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.06em}.ji-quick-steps{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:22px 0}.ji-quick-steps button{display:flex;align-items:center;gap:8px;text-align:left}.ji-quick-steps button span{display:grid;place-items:center;width:23px;height:23px;border-radius:99px;background:#e2e8f0}.ji-quick-steps button.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:800}.ji-quick-steps button.done span{background:#dcfce7;color:#166534}.ji-quick-question{min-height:260px;border:1px solid #e2e8f0;border-radius:12px;padding:20px}.ji-quick-question h3{margin-top:0}.ji-quick-summary{display:grid;gap:9px;margin:14px 0}.ji-quick-summary div{display:grid;grid-template-columns:150px 1fr;gap:12px;padding:10px;background:#f8fafc;border-radius:8px}.ji-quick-summary span{color:#64748b}.ji-quick-nav{display:flex;justify-content:space-between;align-items:center;margin-top:16px}.ji-advanced-return{margin-bottom:12px}.ji-advanced-return button{display:inline-flex;gap:7px;align-items:center}@media(max-width:700px){.ji-quick-head{display:block}.ji-quick-head>button{margin-top:10px}.ji-quick-steps{grid-template-columns:1fr}.ji-quick-question{min-height:0}.ji-quick-summary div{grid-template-columns:1fr}.ji-quick-nav span{display:none}}
.ji-field-legend{display:flex;gap:14px;flex-wrap:wrap;margin:0 0 12px;padding:10px 12px;border:1px solid #d9e1ec;border-radius:10px;background:#f8fafc;font-size:12px}.ji-field-legend strong{color:#9f1239}.ji-nav-status{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.03em}.ji-nav-status.complete{color:#15803d}.ji-nav-status.required{color:#b45309}.ji-nav-status.optional{color:#64748b}
.ji-stage-movement{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px;padding:12px 14px;border:1px solid #bfdbfe;border-radius:12px;background:#f8fbff}.ji-stage-movement>div:first-child{display:grid;gap:2px}.ji-stage-movement span{font-size:12px;color:#536174}.ji-stage-movement .ji-actions{margin:0}@media(max-width:600px){.ji-stage-movement{align-items:stretch;flex-direction:column}.ji-stage-movement .ji-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.ji-stage-movement .ji-actions>:only-child{grid-column:1/-1}}
.ji-next-required{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;margin:0 0 12px;padding:12px 14px;border:1px solid #fed7aa;border-left:4px solid #f59e0b;border-radius:10px;background:#fffaf0}.ji-next-required p{margin:3px 0 0;color:#7c2d12}.ji-next-required>details{grid-column:1/-1}.ji-next-required summary{cursor:pointer;font-size:12px;font-weight:700;color:#475569}@media(max-width:600px){.ji-next-required{grid-template-columns:1fr}.ji-next-required>button{width:100%}}
.ji-company-map{margin-top:16px;padding:16px;border:1px solid #bfdbfe;border-radius:12px;background:#f8fbff}.ji-company-map h3{display:flex;gap:7px;align-items:center}.ji-company-row{display:grid;grid-template-columns:1fr 220px auto;gap:8px;align-items:center;margin:8px 0;padding:8px;background:white;border-radius:8px}@media(max-width:700px){.ji-company-row{grid-template-columns:1fr}}
.ji-company-create-button{display:inline-flex;align-items:center;gap:7px;margin-top:10px}.ji-company-create{grid-column:1/-1;margin-top:10px;padding:14px;border:1px solid #93c5fd;border-radius:10px;background:#f8fbff}.ji-company-create-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.ji-company-create-head button{display:grid;place-items:center;padding:6px}.ji-company-create p{margin:6px 0 12px;font-size:12px}
.ji-readiness{display:grid;grid-template-columns:minmax(220px,340px) minmax(0,1fr);gap:10px;margin:0 0 18px}.ji-readiness-card{background:#fff;border:1px solid #d9e1ec;border-radius:12px;padding:14px;min-width:0}.ji-readiness-primary{border-color:#93c5fd;background:#f8fbff}.ji-readiness-card h2{font-size:12px;margin:0 0 7px;color:#475569}.ji-readiness-card strong{font-size:20px;color:#0f172a}.ji-readiness-card p{font-size:11px;margin:6px 0 0}.ji-readiness-details{min-width:0;border:1px solid #d9e1ec;border-radius:12px;background:#fff}.ji-readiness-details>summary{cursor:pointer;padding:14px;font-size:12px;font-weight:800;color:#334155}.ji-readiness-secondary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:0 10px 10px}.ji-readiness-help{margin:0 10px 10px;background:#eff6ff;border-left:4px solid #2563eb;padding:10px 12px;color:#334155;font-size:12px}.ji button:focus-visible,.ji a:focus-visible,.ji input:focus-visible,.ji select:focus-visible,.ji textarea:focus-visible,.ji summary:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}@media(max-width:900px){.ji-readiness{grid-template-columns:1fr}.ji-readiness-secondary{grid-template-columns:1fr}}@media(max-width:560px){.ji{padding-top:12px}.ji-footer{position:static;margin-bottom:88px;align-items:flex-start;flex-direction:column}.ji-footer button{width:100%}}
`;

export function JobIntakeWorkspace() {
  const { token } = useAuthStore();
  const { language, tt } = useI18n();
  const { getOptions } = useConfig();
  const [, route] = useRoute("/projects/:id/intake");
  const [, setLocation] = useLocation();
  const projectId = Number(route?.id);
  const [reviewProject, setReviewProject] = useState<number | null>(null);
  const [intake, setIntake] = useState<any>(null),
    [data, setData] = useState<any>(blank),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [guide, setGuide] = useState(false),
    [active, setActive] = useState<IntakeStage>(() =>
      readJobIntakeActiveStage(projectId),
    ),
    [apu, setApu] = useState<any>(null),
    [apuVersions, setApuVersions] = useState<any[]>([]),
    [commercialLoadErrors, setCommercialLoadErrors] = useState<string[]>([]),
    [workspace, setWorkspace] = useState<any>(null),
    [budgetLines, setBudgetLines] = useState<any[]>([]),
    [directoryEntries, setDirectoryEntries] = useState<any[]>([]),
    [mappingDocument, setMappingDocument] = useState<any>(null),
    [mappingForm, setMappingForm] = useState<JobIntakeMappingForm>({
      sheetName: "",
      headerRow: 1,
      nameColumn: 0,
      quantityColumn: 1,
    }),
    [mappingPreview, setMappingPreview] = useState<any>(null),
    [mappingBusy, setMappingBusy] = useState(false),
    [saveState, setSaveState] = useState<JobIntakeSaveState>("saved");
  const [approvedClientIds, setApprovedClientIds] = useState<number[] | null | undefined>(undefined);
  const [clientCatalogError, setClientCatalogError] = useState(false);
  const [deliveryWorkflowChoices, setDeliveryWorkflowChoices] = useState<any>({ mode: "defaults_allowed", options: [] });
  const [pricingTemplateOptions, setPricingTemplateOptions] = useState<any[]>([]);
  const [pricingTemplateOptionsError, setPricingTemplateOptionsError] = useState(false);
  const [pricingTemplateOptionsLoading, setPricingTemplateOptionsLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [activationBusy, setActivationBusy] = useState(false);
  const [pdfSections, setPdfSections] = useState({ identity: true, scope: true, contracts: true, delivery: true, team: true, review: true });
  const revisionRef = useRef(0),
    projectIdRef = useRef(projectId),
    dataRef = useRef<any>(blank),
    intakeRef = useRef<any>(null),
    lastSavedRef = useRef(""),
    pendingSaveRef = useRef<any>(null),
    savePromiseRef = useRef<Promise<any> | null>(null),
    saveRetryRef = useRef(0),
    autosaveErrorRef = useRef(""),
    activationInFlightRef = useRef(false),
    uploadInFlightRef = useRef<string|null>(null),
    saveTimerRef = useRef<number | null>(null);
  const openCommercialPrerequisite = (destination: string, stage: IntakeStage = "scope", item = `ji-${stage}`) => {
    preserveJobIntakeActiveStage(projectId, stage);
    preserveJobIntakeActiveItem(projectId, item);
    preserveJobIntakeSetupMode(projectId, "advanced");
    preserveJobIntakeRecovery(projectId, revisionRef.current, dataRef.current);
    setLocation(withIntakeReturn(destination, projectId, stage, item));
  };
  projectIdRef.current = projectId;
  const headers = useMemo(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );
  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const response = await fetch(`${API_BASE}/api/v1${path}`, {
        ...init,
        headers: { ...headers, ...(init?.headers ?? {}) },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new JobIntakeRequestError(
          (language === "es" ? payload?.error?.es : payload?.error?.en) ||
            payload?.error?.en ||
            (typeof payload?.error === "string" ? payload.error : "") ||
            tt("The request failed.", "La solicitud falló."),
          String(payload?.code || "JOB_INTAKE_REQUEST_FAILED"),
          response.status,
        );
      return payload;
    },
    [headers, language, tt],
  );
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setApprovedClientIds(undefined);
    setClientCatalogError(false);
    api(`/master-catalogs/clients?projectId=${projectId}`).then(body => {
      if (active) setApprovedClientIds(body.governed === true ? (Array.isArray(body.entries) ? body.entries.map((entry: any) => Number(entry.id)) : []) : null);
    }).catch(() => { if (active) setClientCatalogError(true); });
    return () => { active = false; };
  }, [api, projectId]);
  const load = useCallback(async () => {
    if (!projectId) return;
    setBusy(true);
    setError("");
    try {
      const found = await api(`/projects/${projectId}/intake`);
      const current =
        found?.intake === null
          ? await api(`/projects/${projectId}/intake`, { method: "POST" })
          : found;
      const commercialErrors: string[] = [];
      const loadCommercial = async (key: string, path: string) => { try { return await api(path); } catch { commercialErrors.push(key); return null; } };
      const [plan, budget, directory, deliveryChoices] = await Promise.all([
        current.capabilities?.costValuePlanner
          ? loadCommercial("apu", `/projects/${projectId}/financial/apu`)
          : Promise.resolve(null),
        current.capabilities?.budget
          ? loadCommercial("budget", `/projects/${projectId}/financial/workspace`)
          : Promise.resolve(null),
        api(`/projects/${projectId}/directory`),
        api("/company/delivery-workflows/options"),
      ]);
      if (projectIdRef.current !== projectId) return;
      const recovered = readJobIntakeRecovery(projectId);
      const recovery = resolveJobIntakeRecovery(current.revision, current.data, recovered, jobIntakeIsCanonicalReadOnly(current));
      const canRecover = recovery.resume;
      let loadedData = recovery.data;
      const availableApuVersions = Array.isArray(plan?.data?.history) ? plan.data.history : [];
      const soleApu = current.capabilities?.costValuePlanner && current.status !== "activated"
        ? soleCompatibleApuVersion(availableApuVersions, loadedData?.identity?.currency)
        : null;
      if (soleApu && Array.isArray(loadedData?.scopeItems)) {
        const scopeItems = applySoleApuToUnboundItems(loadedData.scopeItems, availableApuVersions, loadedData.identity.currency);
        if (scopeItems.some((item, index) => item !== loadedData.scopeItems[index]))
          loadedData = { ...loadedData, scopeItems };
      }
      if (Array.isArray(loadedData?.scopeItems) && Array.isArray(deliveryChoices?.options)) {
        const scopeItems = hydrateSelectedDeliveryWorkflowGuidance(loadedData.scopeItems, deliveryChoices.options);
        if (scopeItems.some((item, index) => item !== loadedData.scopeItems[index]))
          loadedData = { ...loadedData, scopeItems };
      }
      const selectedBudgetSnapshotId = String(
        loadedData?.commercial?.budgetSnapshotId ?? "",
      );
      const selectedBudget =
        current.capabilities?.budget && selectedBudgetSnapshotId
          ? await loadCommercial("budget",
              `/projects/${projectId}/financial/snapshots/${selectedBudgetSnapshotId}`,
            )
          : null;
      if (projectIdRef.current !== projectId) return;
      revisionRef.current = current.revision;
      dataRef.current = loadedData;
      lastSavedRef.current = JSON.stringify(current.data);
      pendingSaveRef.current = null;
      intakeRef.current = current;
      setIntake(current);
      setData(loadedData);
      setSaveState(canRecover ? "unsaved" : "saved");
      if (canRecover && recovered?.repairedOptionalAllocations)
        setNotice(
          tt(
            "Recovered your browser draft and repaired an obsolete optional production-allocation value. Autosave is retrying now.",
            "Se recuperó el borrador del navegador y se reparó un valor opcional obsoleto de asignación de producción. El guardado automático se reintenta ahora.",
          ),
        );
      else if (canRecover)
        setNotice(
          tt(
            "Recovered unsaved Contract Items from this browser. Autosave is retrying now.",
            "Se recuperaron Partidas de Contrato no guardadas de este navegador. El guardado autom\u00e1tico se reintenta ahora.",
          ),
        );
      else if (jobIntakeIsCanonicalReadOnly(current) && recovered)
        setNotice(tt(
          "Your browser draft is preserved. This activated setup is read-only and shows the saved version. Continue work in Job Operations or the linked commercial records.",
          "Se conserva el borrador del navegador. Esta configuración activada es de solo lectura y muestra la versión guardada. Continúe en Operaciones del Trabajo o en los registros comerciales vinculados.",
        ));
      else if (recovery.discardStale)
        removeJobIntakeRecovery(projectId);
      else if (recovery.retainNewer)
        setNotice(tt("A newer browser draft is retained separately. The saved server revision is shown so it cannot be overwritten by stale data.", "Se conserva por separado un borrador más reciente del navegador. Se muestra la revisión guardada del servidor para evitar que datos obsoletos la sobrescriban."));
      setApu(plan?.data?.plan ?? null);
      setApuVersions(availableApuVersions);
      setWorkspace(budget);
      setCommercialLoadErrors([...new Set(commercialErrors)]);
      setBudgetLines(selectedBudget?.snapshot?.lines ?? []);
      setDirectoryEntries(Array.isArray(directory) ? directory : []);
      setDeliveryWorkflowChoices(deliveryChoices);
      if (soleApu && JSON.stringify(loadedData) !== JSON.stringify(current.data))
        setNotice(tt(
          `The only compatible saved APU version (v${soleApu.version}) was applied to unbound Contract Items.`,
          `La única versión APU guardada compatible (v${soleApu.version}) se aplicó a las Partidas de Contrato sin vínculo.`,
        ));
      return current;
    } catch (cause) {
      if (projectIdRef.current !== projectId) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (projectIdRef.current === projectId) setBusy(false);
    }
  }, [api, headers, projectId, tt]);
  useEffect(() => {
    setIntake(null);
    setData(blank);
    dataRef.current = blank;
    intakeRef.current = null;
    revisionRef.current = 0;
    pendingSaveRef.current = null;
    autosaveErrorRef.current = "";
    setActive(readJobIntakeActiveStage(projectId));
    preserveJobIntakeSetupMode(projectId, "advanced");
    setMappingDocument(null);
    setMappingPreview(null);
    setMappingForm({ sheetName: "", headerRow: 1, nameColumn: 0, quantityColumn: 1 });
    setError("");
    setNotice("");
    setDeliveryWorkflowChoices({ mode: "defaults_allowed", options: [] });
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!projectId || !intake?.capabilities?.costValuePlanner) {
      setPricingTemplateOptions([]);
      setPricingTemplateOptionsError(false);
      setPricingTemplateOptionsLoading(false);
      return;
    }
    const currency = String(data?.identity?.currency || "").toUpperCase();
    setPricingTemplateOptions([]);
    if (!/^[A-Z]{3}$/.test(currency)) {
      setPricingTemplateOptionsLoading(false);
      setPricingTemplateOptionsError(false);
      return;
    }
    let active = true;
    setPricingTemplateOptionsError(false);
    setPricingTemplateOptionsLoading(true);
    api(`/projects/${projectId}/pricing-template-options?currency=${encodeURIComponent(currency)}`)
      .then((result) => { if (active) { setPricingTemplateOptions(Array.isArray(result.options) ? result.options : []); setPricingTemplateOptionsLoading(false); } })
      .catch(() => { if (active) { setPricingTemplateOptions([]); setPricingTemplateOptionsError(true); setPricingTemplateOptionsLoading(false); } });
    return () => { active = false; };
  }, [api, projectId, intake?.capabilities?.costValuePlanner, data?.identity?.currency]);

  useEffect(() => {
    if (!intake) return;
    const returnContext = parseIntakeResume(window.location.search, projectId);
    const restored = returnContext?.stage ?? readJobIntakeActiveStage(projectId);
    setActive(restored === "documents" && returnContext?.stage !== "documents" ? "identity" : restored);
    preserveJobIntakeActiveStage(projectId, restored);
    if (restored === "documents") document.getElementById("ji-documents")?.setAttribute("open", "");
    const item = returnContext?.item ?? readJobIntakeActiveItem(projectId);
    preserveJobIntakeActiveItem(projectId, item);
    // Ordinary entry must leave both manual setup and the upload control in view.
    if (!returnContext && !item && restored === "identity") return;
    const target = returnContext ? intakeResumeTarget(returnContext) : item && /^ji-[a-zA-Z0-9_-]{1,100}$/.test(item) ? item : `ji-${restored}`;
    let highlightTimer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(target) || document.getElementById(`ji-${restored}`);
      element?.scrollIntoView({ block: "start" });
      if (!returnContext || !(element instanceof HTMLElement)) return;
      element.setAttribute("data-intake-return-focus", "true");
      const focusable = element.matches("input,select,textarea,button,a[href],summary")
        ? element
        : element.querySelector<HTMLElement>("input,select,textarea,button,a[href],summary");
      (focusable ?? element).focus({ preventScroll: true });
      highlightTimer = window.setTimeout(() => element.removeAttribute("data-intake-return-focus"), 5000);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
    };
  }, [intake?.id, projectId]);

  useEffect(() => {
    dataRef.current = data;
    saveRetryRef.current = 0;
  }, [data]);
  const persist = useCallback(
    async (snapshot: any, announce = false): Promise<any> => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const currentIntake = intakeRef.current;
      if (
        !currentIntake ||
        jobIntakeIsCanonicalReadOnly(currentIntake)
      )
        return currentIntake;
      pendingSaveRef.current = snapshot;
      if (!savePromiseRef.current) {
        savePromiseRef.current = (async (): Promise<any> => {
          let lastResult = intakeRef.current;
          try {
            while (pendingSaveRef.current) {
              const next = pendingSaveRef.current;
              pendingSaveRef.current = null;
              setSaveState("saving");
              const result = await api(`/projects/${projectId}/intake`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: revisionRef.current,
                  data: next,
                }),
              });
              revisionRef.current = result.revision;
              intakeRef.current = result;
              saveRetryRef.current = 0;
              const recoveredAutosaveError = autosaveErrorRef.current;
              if (recoveredAutosaveError) {
                setError(current => current === recoveredAutosaveError ? "" : current);
                autosaveErrorRef.current = "";
              }
              lastSavedRef.current = JSON.stringify(result.data);
              clearMatchingJobIntakeRecovery(projectId, next);
              signalJobIntakeSaved(projectId, result.revision);
              lastResult = result;
              setIntake(result);
              if (JSON.stringify(dataRef.current) === JSON.stringify(next)) {
                dataRef.current = result.data;
                setData(result.data);
                setSaveState("saved");
              } else {
                pendingSaveRef.current = dataRef.current;
                setSaveState("unsaved");
              }
            }
            return lastResult;
          } catch (cause) {
            pendingSaveRef.current = dataRef.current;
            if (cause instanceof JobIntakeRequestError && cause.code === "JOB_INTAKE_STALE") {
              try {
                const latest = await api(`/projects/${projectId}/intake`);
                // A document/event-only revision can advance while the saved
                // form payload remains identical. Rebase that harmless revision
                // and let the queued snapshot save once more.
                if (JSON.stringify(latest.data) === lastSavedRef.current) {
                  revisionRef.current = latest.revision;
                  intakeRef.current = latest;
                  savePromiseRef.current = null;
                  return await persist(dataRef.current, announce);
                }
              } catch {
                // Preserve the original stale-write diagnosis below.
              }
            }
            setSaveState("error");
            const autosaveError = cause instanceof JobIntakeRequestError
              ? `${cause.message} [${cause.code}]`
              : cause instanceof Error ? cause.message : String(cause);
            autosaveErrorRef.current = autosaveError;
            setError(autosaveError);
            if (!(cause instanceof JobIntakeRequestError && cause.status >= 400 && cause.status < 500) && saveRetryRef.current < 2) {
              saveRetryRef.current += 1;
              saveTimerRef.current = window.setTimeout(
                () => void persist(dataRef.current).catch(() => reportIntakeWorkflowFailure("JOB_INTAKE_AUTOSAVE_RETRY_FAILED")),
                2000,
              );
            }
            throw cause;
          } finally {
            savePromiseRef.current = null;
          }
        })();
      }
      const result: any = await savePromiseRef.current;
      if (announce) {
        setNotice(
          tt(
            "Intake saved. You can safely return later.",
            "Ingreso guardado. Puede regresar después con seguridad.",
          ),
        );
      }
      return result;
    },
    [api, projectId, tt],
  );
  useEffect(() => {
    if (
      !intake ||
      JSON.stringify(data) === lastSavedRef.current ||
      jobIntakeIsCanonicalReadOnly(intake)
    )
      return;
    setSaveState("unsaved");
    if (!preserveJobIntakeRecovery(projectId, revisionRef.current, data)) {
      setSaveState("error");
      setError(
        tt(
          "This browser could not preserve a local recovery copy. Keep this page open while autosave retries.",
          "Este navegador no pudo conservar una copia local de recuperaci\u00f3n. Mantenga esta p\u00e1gina abierta mientras se reintenta el guardado autom\u00e1tico.",
        ),
      );
    }
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(
      () => void persist(dataRef.current).catch(() => reportIntakeWorkflowFailure("JOB_INTAKE_AUTOSAVE_FAILED")),
      900,
    );
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [data, intake, persist, projectId, tt]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (
        saveState === "unsaved" ||
        saveState === "saving" ||
        saveState === "error"
      )
        event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState]);
  useEffect(() => {
    const synchronize = (event: StorageEvent) => {
      if (event.key !== jobIntakeSavedSignalKey(projectId) || saveState !== "saved") return;
      void load();
    };
    window.addEventListener("storage", synchronize);
    return () => window.removeEventListener("storage", synchronize);
  }, [load, projectId, saveState]);

  const change = (section: string, field: string, value: unknown) =>
    setData((old: any) => ({
      ...old,
      [section]: { ...old[section], [field]: value },
    }));
  const clientCompanyOptions = useMemo(
    () => buildClientCompanyOptions(directoryEntries),
    [directoryEntries],
  );
  const authoritativeCompanies = useMemo(() => authoritativeCompanyOptions(directoryEntries), [directoryEntries]);
  const selectableClientCompanies = useMemo(() => approvedClientIds === null ? authoritativeCompanies : approvedClientIds === undefined ? [] : authoritativeCompanies.filter(company => approvedClientIds.includes(company.id)), [approvedClientIds, authoritativeCompanies]);
  const primaryContactOptions = useMemo(
    () => buildPrimaryContactOptions(directoryEntries, data.identity.clientCompany),
    [data.identity.clientCompany, directoryEntries],
  );
  const changeClientCompany = (companyIdText: string) =>
    setData((old: any) => {
      const selected = selectableClientCompanies.find((company) => company.id === Number(companyIdText));
      const value = selected?.name || "";
      const contactStillBelongs = contactBelongsToCompany(
        directoryEntries,
        value,
        old.identity.primaryContact,
      );
      return {
        ...old,
        identity: {
          ...old.identity,
          clientCompany: value,
          clientCompanyId: selected?.id ?? null,
          clientName: value,
          primaryContact: contactStillBelongs
            ? old.identity.primaryContact
            : "",
          primaryContactId: contactStillBelongs ? old.identity.primaryContactId : null,
        },
      };
    });
  const acceptCreatedContact = (created: CreatedProjectContact) => {
    setDirectoryEntries((current) => current.some((entry: any) => Number(entry.id) === Number(created.id)) ? current : [...current, created]);
    setData((old: any) => ({ ...old, identity: { ...old.identity, primaryContactId: Number(created.id), primaryContact: created.fullName } }));
  };
  const acceptCreatedCompany = (created: CreatedProjectCompany) => {
    setApprovedClientIds(current => Array.isArray(current) && !current.includes(created.id) ? [...current, created.id] : current);
    const entry = {
      ...created.directoryEntry,
      companyId: created.id,
      companyName: created.name,
    };
    setDirectoryEntries((current) => {
      const withoutSameEntry = current.filter((item) => String(item.id) !== String(entry.id));
      return [...withoutSameEntry, entry];
    });
    setData((old: any) => {
      const contracts = [...(old.commercial?.contracts ?? [])];
      if (contracts.length) contracts[0] = { ...contracts[0], counterpartyName: created.name };
      return {
        ...old,
        identity: { ...old.identity, clientCompanyId: created.id, clientCompany: created.name, clientName: created.name, primaryContactId: null, primaryContact: "" },
        commercial: { ...old.commercial, counterpartyName: created.name, contracts },
        review: { ...old.review, contractConfirmed: false },
      };
    });
    setNotice(tt("Client company added to this project and selected.", "La empresa cliente se agregó a este proyecto y quedó seleccionada."));
  };
  const setScopeItems = (updater: (items: any[]) => any[]) =>
    setData((old: any) => {
      const scopeItems = updater(old.scopeItems);
      if (scopeItems === old.scopeItems || JSON.stringify(scopeItems) === JSON.stringify(old.scopeItems)) return old;
      return {
        ...old,
        scopeItems,
        review: {
          ...old.review,
          scopeConfirmed: false,
          deliveryConfirmed: false,
          pricingConfirmed: false,
        },
      };
    });
  const setContracts = (updater: (contracts: any[]) => any[]) =>
    setData((old: any) => ({
      ...old,
      commercial: {
        ...old.commercial,
        contracts: updater(old.commercial.contracts || []),
      },
      review: { ...old.review, contractConfirmed: false },
    }));
  const changeContract = (index: number, field: string, value: unknown) =>
    setData((old: any) => {
      const contracts = (old.commercial.contracts || []).map(
        (contract: any, contractIndex: number) =>
          contractIndex === index ? { ...contract, [field]: value } : contract,
      );
      return {
        ...old,
        commercial: {
          ...old.commercial,
          ...(index === 0 ? { [field]: value } : {}),
          contracts,
        },
        review: { ...old.review, contractConfirmed: false },
      };
    });
  const addContract = () => {
    if ((data.commercial.contracts || []).length >= 50) {
      setError(
        tt(
          "An Intake accepts up to 50 contract profiles.",
          "Un Ingreso acepta hasta 50 perfiles de contrato.",
        ),
      );
      return;
    }
    setContracts((contracts) => [
      ...contracts,
      {
        id: `CONTRACT-${crypto.randomUUID()}`,
        title: "",
        quotationNumber: "",
        contractNumber: "",
        counterpartyName: "",
        perspective: "downstream",
        contractType: "subcontract",
        reportingType: "additional",
        reportingStatus: "work_in_progress",
        paymentTerms: "",
        effectiveDate: "",
        completionDate: "",
      },
    ]);
  };
  const removeContract = (contractId: string) => {
    if (data.scopeItems.some((item: any) => item.contractId === contractId)) {
      setError(
        tt(
          "Reassign this contract's Contract Items before removing it.",
          "Reasigne las Partidas de Contrato de este contrato antes de eliminarlo.",
        ),
      );
      return;
    }
    setContracts((contracts) =>
      contracts.filter((contract) => contract.id !== contractId),
    );
  };
  const latestRate = "0",
    latestApuVersion = soleCompatibleApuVersion(apuVersions, data.identity.currency)?.version ?? null;
  const apuCoverage = contractApuCoverage(
    data.commercial?.contracts || [],
    data.scopeItems || [],
  );
  const money = (quantity: unknown, rate: unknown) =>
    (Number(quantity || 0) * Number(rate || 0)).toFixed(2);
  const save = async () => {
    setError("");
    setNotice("");
    try {
      await persist(dataRef.current, true);
    } catch {
      // persist owns the visible error state.
    }
  };
  const upload = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if(uploadInFlightRef.current)return;
    const action=crypto.randomUUID(),originProject=projectId;uploadInFlightRef.current=action;
    const active=()=>uploadInFlightRef.current===action&&projectIdRef.current===originProject;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const saved = await persist(dataRef.current);
      if(!active())return;
      if (!saved)
        throw new Error(
          tt(
            "The Intake is not ready to save.",
            "El ingreso no está listo para guardar.",
          ),
        );
      await api(`/projects/${projectId}/intake/documents`, {
        method: "POST",
        body: prepareJobIntakeUpload(form, saved.revision),
      });
      if(!active())return;
      form.reset();
      await load();
      if(!active())return;
      setNotice(
        tt(
          "Source document preserved and indexed.",
          "Documento fuente preservado e indexado.",
        ),
      );
    } catch (cause) {
      if(active()){setError(cause instanceof Error ? cause.message : String(cause));setBusy(false);}
    } finally {
      if(uploadInFlightRef.current===action)uploadInFlightRef.current=null;
    }
  };
  const snapshotRequest = useRef(0);
  const mappingAction = useRef<string|null>(null),mappingContext = useRef("");
  mappingContext.current=JSON.stringify([projectId,mappingDocument?.id,mappingForm]);
  useEffect(()=>{mappingAction.current=null;uploadInFlightRef.current=null;setMappingBusy(false);return()=>{mappingAction.current=null;uploadInFlightRef.current=null;};},[projectId,token]);
  const selectSnapshot = async (id: string) => {
    const request = ++snapshotRequest.current;
    const originProject = projectId;
    if (id === dataRef.current.commercial.budgetSnapshotId) return;
    try {
      const detail = id ? await api(`/projects/${projectId}/financial/snapshots/${id}`) : null;
      if (request !== snapshotRequest.current || projectIdRef.current !== originProject) return;
      setData((old: any) => ({ ...old, commercial: { ...old.commercial, budgetSnapshotId: id },
        scopeItems: old.scopeItems.map((item: any) => ({ ...item, budgetSnapshotLineId: "", projectCostNodeId: "" })),
        review: { ...old.review, contractConfirmed: false, pricingConfirmed: false } }));
      setBudgetLines(detail?.snapshot?.lines ?? []);
      setNotice(tt("Budget source changed. Select its line for each item; previous line mappings were cleared.", "Cambió el presupuesto. Seleccione su línea para cada partida; se quitaron los vínculos anteriores."));
    } catch (cause) {
      if (request === snapshotRequest.current && projectIdRef.current === originProject)
        setError(tt("Budget selection could not be loaded. Your previous selection is unchanged.", "No se pudo cargar el presupuesto. Se conserva la selección anterior."));
    }
  };
  const openMapper = (doc: any) => {
    if(mappingAction.current)return;
    const nextMapping = defaultJobIntakeMappingForm(doc);
    if (!nextMapping) return;
    setMappingDocument(doc);
    setMappingForm(nextMapping);
    setMappingPreview(null);
    setError("");
  };
  const previewMapping = async () => {
    if (!mappingDocument||mappingAction.current) return;
    const action=crypto.randomUUID(),context=mappingContext.current;mappingAction.current=action;
    const active=()=>mappingAction.current===action&&mappingContext.current===context;
    setMappingBusy(true);
    setMappingPreview(null);
    setError("");
    try {
      const preview=await api(
          `/projects/${projectId}/intake/documents/${mappingDocument.id}/mapping-preview`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildJobIntakeMappingRequest(mappingForm)),
          },
        );
      if(!active())return;
      if(preview.documentId!==mappingDocument.id||preview.sourceHash!==mappingDocument.sourceHash||preview.sheetName!==mappingForm.sheetName||preview.headerRow!==mappingForm.headerRow||preview.nameColumn!==mappingForm.nameColumn||preview.quantityColumn!==mappingForm.quantityColumn||!Array.isArray(preview.rows)||!Array.isArray(preview.issues)||!/^[a-f0-9]{64}$/.test(preview.mappingFingerprint))throw new Error(tt("Mapping evidence does not match this exact retained source and column selection.","La evidencia de mapeo no coincide con esta fuente conservada y selección de columnas exactas."));
      setMappingPreview(preview);
    } catch (cause) {
      if(active())setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if(mappingAction.current===action){mappingAction.current=null;setMappingBusy(false);}
    }
  };
  const applyMapping = async () => {
    if (!mappingDocument || !mappingPreview||mappingAction.current||mappingPreview.issues?.length||!mappingPreview.rows?.length) return;
    const action=crypto.randomUUID(),context=mappingContext.current;mappingAction.current=action;
    const active=()=>mappingAction.current===action&&mappingContext.current===context;
    setBusy(true);
    setMappingBusy(true);
    setError("");
    try {
      const saved = await persist(dataRef.current);
      if(!active())return;
      if (!saved)
        throw new Error(
          tt(
            "The Intake is not ready to save.",
            "El ingreso no está listo para guardar.",
          ),
        );
      const result = await api(
        `/projects/${projectId}/intake/documents/${mappingDocument.id}/mapping-apply`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...buildJobIntakeMappingRequest(mappingForm),
            expectedRevision: saved.revision,
            mappingFingerprint: mappingPreview.mappingFingerprint,
          }),
        },
      );
      if(!active())return;
      if(result.project?.id!==projectId||result.revision!==saved.revision+1||!result.events?.some((event:any)=>event.eventType==="contract_items_imported"&&event.afterRevision===result.revision&&event.evidence?.documentId===mappingDocument.id&&event.evidence?.sourceHash===mappingDocument.sourceHash&&event.evidence?.mappingFingerprint===mappingPreview.mappingFingerprint))throw new Error(tt("The mapped save could not be verified. Reopen Intake to inspect the saved source history before importing again.","No se verificó el guardado mapeado. Reabra Ingreso e inspeccione el historial guardado antes de importar otra vez."));
      revisionRef.current = result.revision;
      intakeRef.current = result;
      dataRef.current = result.data;
      lastSavedRef.current = JSON.stringify(result.data);
      pendingSaveRef.current = null;
      setIntake(result);
      setData(result.data);
      setSaveState("saved");
      setMappingDocument(null);
      setMappingPreview(null);
      setNotice(
        tt(
          `${mappingPreview.rows.length} Contract Items imported and saved.`,
          `Se importaron y guardaron ${mappingPreview.rows.length} Partidas de Contrato.`,
        ),
      );
      document
        .getElementById("ji-scope")
        ?.scrollIntoView({ behavior: "smooth" });
    } catch (cause) {
      if(active())setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if(mappingAction.current===action){mappingAction.current=null;setBusy(false);setMappingBusy(false);}
    }
  };
  const activate = async () => {
    if (activationInFlightRef.current) return;
    activationInFlightRef.current = true;
    setActivationBusy(true);
    setBusy(true);
    setError("");
    try {
      if (canEnrich && commercialLoadErrors.length) throw new Error(tt("Reload the Commercial sources before creating Commercial records.", "Vuelva a cargar las fuentes comerciales antes de crear registros comerciales."));
      if (canEnrich && !dataRef.current.commercial.budgetSnapshotId)
        throw new Error(tt(
          "Select an approved budget snapshot and map each Contract Item and its saved APU before creating Commercial records. Use Open Project Budget below. Existing operational work is unchanged.",
          "Seleccione un presupuesto aprobado y vincule cada Partida de Contrato y su APU guardado antes de crear registros comerciales. Use Abrir presupuesto del proyecto más abajo. El trabajo operativo existente no cambió.",
        ));
      const saved = await persist(dataRef.current);
      const activationConfirmation = saved?.activationConfirmation;
      if (
        !activationConfirmation?.ready ||
        activationConfirmation.revision !== saved.revision ||
        activationConfirmation.fingerprint !== saved.completion?.fingerprint
      )
        throw new Error(
          tt(
            "Save and complete every required Intake item before activation.",
            "Guarde y complete cada requisito del ingreso antes de activar.",
          ),
        );
      const requestActivation = (confirmation: { revision: number; fingerprint: string }) => api(`/projects/${projectId}/intake/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: confirmation.revision,
          confirmationFingerprint: confirmation.fingerprint,
          requireCommercial: canEnrich,
        }),
      });
      let result: any;
      let confirmation = activationConfirmation;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          result = await requestActivation(confirmation);
          break;
        } catch (cause) {
          if (!(cause instanceof JobIntakeRequestError) || !["JOB_INTAKE_CONFIRMATION_STALE", "JOB_INTAKE_STALE"].includes(cause.code) || attempt === 2) throw cause;
          const refreshed = await load();
          const currentConfirmation = refreshed?.activationConfirmation;
          if (!currentConfirmation?.ready || currentConfirmation.revision !== refreshed.revision ||
            currentConfirmation.fingerprint !== refreshed.completion?.fingerprint)
            throw cause;
          confirmation = currentConfirmation;
        }
      }
      if (!result) throw new Error(tt("Activation did not return a result.", "La activación no devolvió un resultado."));
      const createdContracts = Array.isArray(result.contractIds)
        ? result.contractIds.length
        : result.contractId
          ? 1
          : 0;
      if (canEnrich && createdContracts === 0)
        throw new Error(tt(
          "No Commercial records were created. Select an approved budget snapshot, map each Contract Item and its saved APU, then retry. Existing operational work is unchanged.",
          "No se crearon registros comerciales. Seleccione un presupuesto aprobado, vincule cada Partida de Contrato y su APU guardado, y vuelva a intentar. El trabajo operativo existente no cambió.",
        ));
      setNotice(
        result.idempotent
          ? tt("This activation was already completed. BIMlog verified and reused the existing job structure.", "Esta activación ya estaba completa. BIMlog verificó y reutilizó la estructura existente del trabajo.")
          : createdContracts > 0
          ? tt(
              `Job activated with ${createdContracts} Commercial contract(s).`,
              `Trabajo activado con ${createdContracts} contrato(s) comercial(es).`,
            )
          : tt(
              "Operational job activated with work items, tasks, and resource assignments.",
              "Trabajo operativo activado con partidas, tareas y asignaciones de recursos.",
            ),
      );
      const activated = await load();
      const expected = jobIntakeActivationPreview(dataRef.current, saved.completion, canEnrich, deliveryWorkflowChoices.options ?? []);
      const actualWorkItems = activated?.activation?.workItems?.length ?? 0;
      const actualTasks = activated?.activation?.tasks?.length ?? 0;
      const actualAssignments = activated?.activation?.assignments?.length ?? 0;
      if (!jobIntakeActivationMatches(expected, activated?.activation))
        throw new Error(tt(
          `Activation verification failed: expected ${expected.workItems} work items, ${expected.tasks} tasks, and ${expected.resourcePlans} resource plans; received ${actualWorkItems}, ${actualTasks}, and ${actualAssignments}.`,
          `Falló la verificación de activación: se esperaban ${expected.workItems} partidas, ${expected.tasks} tareas y ${expected.resourcePlans} planes de recursos; se recibieron ${actualWorkItems}, ${actualTasks} y ${actualAssignments}.`,
        ));
    } catch (cause) {
      if (cause instanceof JobIntakeRequestError && cause.code === "JOB_INTAKE_CONFIRMATION_STALE") {
        await load();
        setError(tt(
          "The saved Intake changed after confirmation. BIMLog reloaded the current readiness result; review it and activate again.",
          "El ingreso guardado cambió después de la confirmación. BIMLog recargó la preparación actual; revísela y vuelva a activar.",
        ));
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      activationInFlightRef.current = false;
      setActivationBusy(false);
      setBusy(false);
    }
  };
  if (!intake)
    return (
      <FinancialProjectShell projectId={projectId} activeTab="intake">
        <main className="ji">
          <p>
            {busy
              ? tt(
                  "Preparing Job Intake...",
                  "Preparando ingreso de trabajo...",
                )
              : error}
          </p>
        </main>
      </FinancialProjectShell>
    );
  const completion = intake.completion ?? {
    percent: 0,
    stages: [],
    missing: [],
    totals: {},
  };
  const saveConfidence = jobIntakeSaveConfidence(saveState);
  const isActivated = jobIntakeIsActivated(intake);
  const effectiveStatus = isActivated ? "activated" : intake.status;
  const readinessLabel = intakeReadinessLabel(effectiveStatus, Boolean(completion.ready), saveState, language);
  const lifecycle = jobIntakeLifecycle(effectiveStatus, Boolean(completion.ready), saveState, activationBusy);
  const lifecycleCopy = jobIntakeLifecycleCopy(lifecycle, language);
  const configurationPolicy = intake.configurationPolicy ?? { source: "bimlog_default", enforcementMode: "optional" };
  const readiness = completion.readinessSummary ?? {
    setup: { percent: completion.percent ?? 0, ready: false, missingRequiredCount: completion.missingItems?.length ?? 0 },
    optionalItems: [],
    optionalItemsRemaining: 0,
    work: { assignmentCoveragePercent: 0, plannedHours: "0", assignedHours: "0", activated: false },
    financial: { applicable: false, setupPercent: null },
  };
  const capabilities = intake.capabilities ?? {
    package: false,
    budget: false,
    contracts: false,
    costValuePlanner: false,
    anyCommercial: false,
    fullCommercialActivation: false,
  };
  const canonicalReadOnly = jobIntakeIsCanonicalReadOnly(intake);
  const canEnrich =
    isActivated &&
    !intake.activatedContractId &&
    capabilities.fullCommercialActivation;
  const firstMissing = completion.missingItems?.[0]
    ? tt(completion.missingItems[0].en, completion.missingItems[0].es)
    : completion.missing?.[0];
  const stageLabel = (key: string) =>
    (
      ({
        documents: tt("Source documents", "Documentos fuente"),
        identity: tt("Job identity", "Identidad del trabajo"),
        scope: tt("Contract Items", "Partidas de Contrato"),
        pricing: tt("APU pricing", "Precios APU"),
        contract:
          !capabilities.contracts && capabilities.budget
            ? tt("Budget mapping", "Vinculación presupuestaria")
            : tt("Contract setup", "Configuración contractual"),
        delivery: tt("Delivery workflow", "Flujo de entrega"),
        team: tt("Resource budget", "Presupuesto de recursos"),
        review: isActivated ? tt("Review active setup", "Revisar configuración activa") : tt("Review & activate", "Revisar y activar"),
      }) as any
    )[key];
  const categoryLabel = (value: string) =>
    (
      ({
        quotation: tt("Quotation", "Cotización"),
        proposal: tt("Proposal", "Propuesta"),
        takeoff: tt("Takeoff", "Cómputo de cantidades"),
        estimate: tt("Estimate", "Estimado"),
        contract: tt("Contract", "Contrato"),
        supporting: tt("Supporting", "Documento de apoyo"),
      }) as Record<string, string>
    )[value] ?? value;
  const missingItems = completion.missingItems?.length
    ? completion.missingItems.map(
        (item: { code: string; en: string; es: string }) => ({
          key: item.code,
          label: tt(item.en, item.es),
        }),
      )
    : (completion.missing ?? []).map((item: string) => ({
        key: item,
        label: item,
      }));
  const activationPreview = jobIntakeActivationPreview(data, completion, canEnrich || (!isActivated && capabilities.fullCommercialActivation), deliveryWorkflowChoices.options ?? []);
  const draftMatchesSaved = saveState === "saved" && JSON.stringify(data) === lastSavedRef.current;
  const activationReceiptCurrent = Boolean(
    draftMatchesSaved &&
    intake.activationConfirmation?.ready &&
    intake.activationConfirmation.revision === intake.revision &&
    intake.activationConfirmation.fingerprint === completion.fingerprint
  );
  const activationStructure = jobIntakeActivationStructure(effectiveStatus, activationPreview, intake.activation);
  const activeChangeDestinations = jobIntakeActiveChangeDestinations(projectId, capabilities.contracts);
  const activeNextActions = activeIntakeNextActions(projectId, capabilities.contracts);
  const openBlocker = (code: string) => {
    const destination = jobIntakeBlockerDestination(code);
    setActive(destination.stage);
    preserveJobIntakeActiveStage(projectId, destination.stage);
    preserveJobIntakeActiveItem(projectId, destination.item);
    window.requestAnimationFrame(() => {
      const target = document.getElementById(destination.item);
      target?.scrollIntoView({ block: "center", behavior: "smooth" });
      target?.setAttribute("data-assistant-highlight", "true");
      const focusable = target?.matches("input,select,textarea,button") ? target : target?.querySelector("input,select,textarea,button");
      if (focusable instanceof HTMLElement) focusable.focus({ preventScroll: true });
      window.setTimeout(() => target?.removeAttribute("data-assistant-highlight"), 5000);
    });
  };
  const stageMissingCodes: Record<string, string[]> = {
    identity: ["job_name", "job_code", "client"],
    contract: ["contract_title", "contract_number", "counterparty", "contract_assignment", "budget_mapping", "budget_snapshot"],
    scope: ["scope", "edt_source", "pricing"],
    delivery: ["delivery"],
    team: ["leader", "team", "internal_rates", "hours"],
    review: ["confirmations"],
  };
  const missingForStage = (stage: IntakeStage) =>
    missingItems.filter((item: { key: string; label: string }) =>
      (stageMissingCodes[stage] ?? []).includes(item.key),
    );
  const activeStageMissing = missingForStage(active);
  const stageConfirmationPending = (field: "contractConfirmed" | "deliveryConfirmed" | "teamConfirmed") =>
    !data.review[field];
  const openFinalReview = () => {
    setActive("review");
    preserveJobIntakeActiveStage(projectId, "review");
    window.requestAnimationFrame(() => document.getElementById("ji-review")?.scrollIntoView({ block: "start" }));
  };
  const activeStageIndex = stages.indexOf(active as (typeof stages)[number]);
  const moveToStage = (stage: IntakeStage) => {
    setActive(stage);
    preserveJobIntakeActiveStage(projectId, stage);
    window.requestAnimationFrame(() =>
      document.getElementById(`ji-${stage}`)?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
  };
  const reviewItems = [
    [
      "sourceConfirmed",
      tt(
        "Source documents are correct.",
        "Los documentos fuente son correctos.",
      ),
      (intake.documents?.filter((document: any) => !document.removedAt)
        .length ?? 0) > 0,
    ],
    [
      "scopeConfirmed",
      tt(
        "Scope and planned hours are correct.",
        "El alcance y las horas planificadas son correctos.",
      ),
      true,
    ],
    [
      "pricingConfirmed",
      tt(
        "APU references and Contract Item unit rates are correct.",
        "Las referencias APU y las tarifas unitarias de las Partidas son correctas.",
      ),
      capabilities.costValuePlanner,
    ],
    [
      "contractConfirmed",
      capabilities.budget
        ? tt(
            "Contract terms and budget mappings are correct.",
            "Los términos contractuales y vínculos presupuestarios son correctos.",
          )
        : tt(
            "Contract terms are correct.",
            "Los términos contractuales son correctos.",
          ),
      capabilities.contracts,
    ],
    [
      "deliveryConfirmed",
      tt("Delivery workflow is correct.", "El flujo de entrega es correcto."),
      true,
    ],
    [
      "teamConfirmed",
      capabilities.budget
        ? tt(
            "The optional resource budget is reviewed; pending staffing is understood.",
            "El presupuesto opcional de recursos está revisado; se reconoce el personal pendiente.",
          )
        : tt(
            "Planned hours are reviewed; people may be assigned later.",
            "Las horas previstas están revisadas; el personal puede asignarse después.",
          ),
      true,
    ],
  ].filter(([, , visible]) => visible) as Array<[string, string, boolean]>;
  const mappingSheet = jobIntakeMappingSheet(mappingDocument, mappingForm);
  const headerCells = mappingSheet?.rows?.[mappingForm.headerRow - 1] ?? [];
  const columnLabel = (index: number) => {
    let value = index + 1,
      label = "";
    while (value > 0) {
      value -= 1;
      label = String.fromCharCode(65 + (value % 26)) + label;
      value = Math.floor(value / 26);
    }
    return `${label} · ${headerCells[index] || tt("Unnamed column", "Columna sin nombre")}`;
  };
  const selectedPdfSections = Object.values(pdfSections).filter(Boolean).length;
  const pdfOptions = <div style={{ display: "grid", gap: 8 }}>
    {([
      ["identity", tt("Job identity", "Identidad del trabajo")],
      ["scope", tt("Contract Items", "Partidas de Contrato")],
      ["contracts", tt("Contracts and pricing", "Contratos y precios")],
      ["delivery", tt("Delivery workflow", "Flujo de entrega")],
      ["team", tt("Team and resources", "Equipo y recursos")],
      ["review", tt("Review and activation", "Revisión y activación")],
    ] as const).map(([key, label]) => <label key={key} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}><input type="checkbox" checked={pdfSections[key]} onChange={(event) => setPdfSections((current) => ({ ...current, [key]: event.target.checked }))}/><span>{label}</span></label>)}
  </div>;
  const exportIntakePdf = async () => {
    if (!token || selectedPdfSections === 0) return;
    setExportingPdf(true); setError("");
    try {
      const rows: string[][] = [];
      if (pdfSections.identity) {
        for (const [field, value] of Object.entries(data.identity ?? {})) rows.push([tt("Identity", "Identidad"), field, String(value || "—"), "—"]);
      }
      if (pdfSections.scope) {
        for (const item of data.scopeItems ?? []) rows.push([tt("Contract Item", "Partida de Contrato"), String(item.name || item.nameEn || item.id || "—"), String(item.quantity ?? "—"), String(item.contractId ?? item.contractProfileId ?? "—")]);
      }
      if (pdfSections.contracts) {
        for (const contract of data.commercial?.contracts ?? []) rows.push([tt("Contract", "Contrato"), String(contract.title || contract.contractNumber || contract.id || "—"), String(contract.counterpartyName || "—"), String(contract.currency || data.identity?.currency || "—")]);
      }
      if (pdfSections.delivery) rows.push([tt("Delivery", "Entrega"), tt("Workflow template", "Plantilla de flujo"), String(data.delivery?.workflowTemplate || "—"), String(data.delivery?.milestoneSummary || "—")]);
      if (pdfSections.team) {
        for (const assignment of data.team?.assignments ?? []) rows.push([tt("Team", "Equipo"), String(assignment.name || assignment.role || assignment.userId || "—"), `${assignment.plannedHours ?? "—"}h`, String(assignment.scopeItemId || "—")]);
      }
      if (pdfSections.review) rows.push(
        [tt("Review", "Revisión"), tt("Setup coverage", "Cobertura de configuración"), `${completion.percent}%`, isActivated ? readinessLabel : firstMissing || readinessLabel],
        [tt("Review", "Revisión"), tt("Status", "Estado"), String(intake.status || "draft"), intake.activation ? tt("Activated", "Activado") : tt("Not activated", "No activado")],
      );
      await downloadGovernedCurrentViewPdf(projectId, token, {
        surface: "job-intake", lang: language,
        context: [`${tt("Project", "Proyecto")}: ${data.identity?.jobName || projectId}`, `${tt("Draft revision", "Revisión del borrador")}: ${intake.revision ?? revisionRef.current}`, `${tt("Included sections", "Secciones incluidas")}: ${Object.entries(pdfSections).filter(([, value]) => value).map(([key]) => key).join(", ")}`],
        columns: [tt("Section", "Sección"), tt("Record", "Registro"), tt("Value", "Valor"), tt("Detail", "Detalle")], rows,
        emptyMessage: tt("No selected Job Intake information is available.", "No hay información seleccionada de Ingreso."),
      }, `${data.identity?.jobCode || `project-${projectId}`}-job-intake.pdf`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tt("The Job Intake PDF could not be generated.", "No se pudo generar el PDF de Ingreso.")); }
    finally { setExportingPdf(false); }
  };
  return (
    <FinancialProjectShell projectId={projectId} activeTab="intake">
      <style>{css}</style>
      <main className="ji">
        <IntakeResumeNotice projectId={projectId} />
        <OperationsReturnBanner projectId={projectId} />
        <div className="ji-head">
          <div>
            <Link href={`/projects/${projectId}`}>
              <ArrowLeft size={14} />{" "}
              {tt("Back to project", "Volver al proyecto")}
            </Link>
            <h1>
              {tt("Job Intake & Setup", "Ingreso y configuración del trabajo")}
            </h1>
            <p>
              {tt(
                "Turn the negotiated job into an executable BIMLog project. Core operational activation is available to every project member; Commercial features appear only when enabled in Total Control.",
                "Convierta el trabajo negociado en un proyecto BIMLog ejecutable. La activación operativa básica está disponible para cada miembro del proyecto; las funciones comerciales aparecen solamente cuando están habilitadas en Control Total.",
              )}
            </p>
            <details className="ji-head-tools">
              <summary>{tt("More Intake tools", "Más herramientas de Ingreso")}</summary>
              <div className="ji-actions">
                <PrintPdfButton lang={language} selectionMode loading={exportingPdf} disabled={!token} disabledReason={selectedPdfSections === 0 ? tt("Select at least one PDF section.", "Seleccione al menos una sección del PDF.") : undefined} configurationInvalid={selectedPdfSections === 0} options={pdfOptions} currentViewSummary={[`${tt("Job", "Trabajo")}: ${data.identity?.jobName || projectId}`, `${tt("Setup coverage", "Cobertura de configuración")}: ${completion.percent}%`]} onClick={() => void exportIntakePdf()}/>
                <span className="ji-paid">{tt("Core included", "Funciones básicas incluidas")}</span>
                {capabilities.costValuePlanner && <span className="ji-paid">{tt("Cost & Value enabled", "Costo y valor habilitado")}</span>}
                {capabilities.budget && <span className="ji-paid">{tt("Budget enabled", "Presupuesto habilitado")}</span>}
                {capabilities.contracts && <span className="ji-paid">{tt("Contracts enabled", "Contratos habilitados")}</span>}
              </div>
            </details>
          </div>
          <div className="ji-progress">
            {isActivated && <Link href={`/projects/${projectId}/operations`}>{tt("Open job workspace", "Abrir espacio de trabajo")}</Link>}
            <strong>{draftMatchesSaved ? completion.percent + "%" : tt("Updating…", "Actualizando…")}</strong> {tt("setup coverage", "cobertura de configuración")}
            <div className="ji-bar" role="progressbar" aria-label={tt("Setup readiness", "Preparación de la configuración")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={completion.percent}>
              <span style={{ width: `${completion.percent}%` }} />
            </div>
            <div className="ji-small">
              <strong>{lifecycleCopy.label}</strong> · {lifecycle === "draft" ? firstMissing || lifecycleCopy.guidance : lifecycleCopy.guidance}
            </div>
          </div>
        </div>
        <BimtechSetupPackageImport key={projectId} destinationProjectId={projectId}
          destinationName={intake.project?.name} disabled={busy || saveState !== "saved"}
          onReview={open => setReviewProject(open ? projectId : null)} onApplied={load}/>
        <div hidden={reviewProject === projectId}>
        {intake.events?.some((entry: {eventType: string}) => entry.eventType === "bimtech_package_imported") &&
          <p className="ji-ok" role="status">{tt("Configuration imported from BIMTECH · Setup Package V1", "Configuración importada desde BIMTECH · Paquete V1")}</p>}
        <section className="ji-readiness" aria-label={tt("Job readiness overview", "Resumen de preparación del trabajo")}>
          <div className="ji-readiness-card ji-readiness-primary">
            <h2>{tt("Setup readiness", "Preparación de configuración")}</h2>
            <strong>{readiness.setup.percent}%</strong>
            <p>{isActivated || readiness.setup.ready ? readinessLabel : tt(`${readiness.setup.missingRequiredCount} required item(s) remaining`, `${readiness.setup.missingRequiredCount} elemento(s) obligatorio(s) pendiente(s)`)}</p>
          </div>
          <details className="ji-readiness-details" id="job-intake-readiness-details">
            <summary>{tt("View optional, staffing, and commercial readiness", "Ver preparación opcional, de personal y comercial")}</summary>
            <div className="ji-readiness-secondary">
              <div className="ji-readiness-card">
                <h2>{tt("Optional items remaining", "Elementos opcionales pendientes")}</h2>
                <strong>{readiness.optionalItemsRemaining}</strong>
                <p>{readiness.optionalItemsRemaining ? readiness.optionalItems.map((item: any) => tt(item.en, item.es)).join(" · ") : tt("No optional setup gaps", "No faltan datos opcionales")}</p>
              </div>
              <div className="ji-readiness-card">
                <h2>{tt("Staffing coverage", "Cobertura de personal")}</h2>
                <strong>{readiness.work.assignmentCoveragePercent}%</strong>
                <p>{tt(`${readiness.work.assignedHours} of ${readiness.work.plannedHours} planned hours assigned`, `${readiness.work.assignedHours} de ${readiness.work.plannedHours} horas planificadas asignadas`)}</p>
              </div>
              <div className="ji-readiness-card">
                <h2>{tt("Commercial setup coverage", "Cobertura de configuración comercial")}</h2>
                <strong>{readiness.financial.applicable ? `${readiness.financial.setupPercent}%` : tt("Not enabled", "No habilitado")}</strong>
                <p>{readiness.financial.applicable ? tt("APU, rate, and budget setup coverage", "Cobertura de APU, tarifas y presupuesto") : tt("Commercial financial setup is optional for this project", "La configuración financiera comercial es opcional para este proyecto")}</p>
              </div>
            </div>
            {guide && <div className="ji-readiness-help">{tt("These figures describe Intake configuration only. Staffing coverage measures assigned planned hours, not completed field work. Commercial setup coverage measures configured APU, rate, and budget references, not earned or paid value.", "Estas cifras describen solamente la configuración de Ingreso. La cobertura de personal mide horas planificadas asignadas, no trabajo de campo terminado. La cobertura de configuración comercial mide referencias configuradas de APU, tarifas y presupuesto, no valor ganado ni pagado.")}</div>}
          </details>
        </section>
        {error && (
          <div className="ji-error" role="alert">
            {error}
            {saveState === "error" && <div className="ji-small">{tt("Your entered values remain in this browser. Retry the save when the connection is available.", "Los valores ingresados permanecen en este navegador. Reintente el guardado cuando la conexión esté disponible.")}</div>}
          </div>
        )}
        {notice && (
          <div className="ji-ok" role="status" aria-live="polite">
            {notice}
          </div>
        )}
        {intake.activation && (
          <section className="ji-activation">
            <strong>
              {tt(
                "Activated operational foundation",
                "Base operativa activada",
              )}
            </strong>
            <div>
              {tt(
                "The saved Intake created reusable work items, delivery tasks, and resource assignments.",
                "El ingreso guardado creó partidas reutilizables, tareas de entrega y asignaciones de recursos.",
              )}
            </div>
            <div className="ji-activation-grid">
              <div className="ji-stat">
                <strong>{intake.activation.workItems?.length ?? 0}</strong>
                <div>{tt("Work items", "Partidas")}</div>
              </div>
              <div className="ji-stat">
                <strong>{intake.activation.tasks?.length ?? 0}</strong>
                <div>{tt("Tasks", "Tareas")}</div>
              </div>
              <div className="ji-stat">
                <strong>{intake.activation.assignments?.length ?? 0}</strong>
                <div>
                  {tt("Resource assignments", "Asignaciones de recursos")}
                </div>
              </div>
              {Array.isArray(intake.activationSummary?.budgetAccounts) && (
                <div className="ji-stat">
                  <strong>{intake.activationSummary.budgetAccounts.length}</strong>
                  <div>{tt("Canonical budget accounts", "Cuentas presupuestarias canónicas")}</div>
                </div>
              )}
            </div>
            {intake.activatedContractId ? (
              <div className="ji-actions">
                <CheckCircle2 size={16} />
                {tt(
                  "Commercial contracts created",
                  "Contratos comerciales creados",
                )}
                : {intake.activationSummary?.contracts?.length || 1}
              </div>
            ) : (
              <div className="ji-small">
                {tt(
                  "No Commercial records were required for this activation. Enabling the complete Commercial package later will reuse this Intake.",
                  "No se requirieron registros Comerciales para esta activación. Si luego habilita el paquete Comercial completo, este mismo ingreso será reutilizado.",
                )}
              </div>
            )}
            <div className="ji-row">
              <strong>{tt("Continue the active job", "Continuar el trabajo activo")}</strong>
              <p>{tt("This page preserves the setup used to create the job. Update assignments, schedules, and delivery work in Job Operations. Manage commercial terms through controlled contract records.", "Esta página conserva la configuración usada para crear el trabajo. Actualice asignaciones, cronogramas y entregas en Operaciones del Trabajo. Gestione los términos comerciales mediante registros contractuales controlados.")}</p>
              <div className="ji-actions">
                <Link className="ji-navigation-link" href={activeChangeDestinations.operations}>{tt("Open Job Operations", "Abrir Operaciones del Trabajo")}</Link>
                {activeChangeDestinations.contracts && <Link className="ji-navigation-link" href={activeChangeDestinations.contracts}>{tt("Open Contracts & Commitments", "Abrir Contratos y Compromisos")}</Link>}
              </div>
            </div>
          </section>
        )}
        <fieldset className="ji-workspace" disabled={busy}>
          <div className="ji-layout">
            <aside className="ji-nav">
              {stages.map((key) => {
                const state = completion.stages?.find(
                  (s: any) => s.key === key,
                );
                return (
                  <button
                    key={key}
                    className={active === key ? "on" : ""}
                    aria-current={active === key ? "step" : undefined}
                    onClick={() => {
                      setActive(key);
                      preserveJobIntakeActiveStage(projectId, key);
                      document
                        .getElementById(`ji-${key}`)
                        ?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    {stageLabel(key)}{" "}
                    <span className={`ji-nav-status ${!state?.required ? "optional" : state?.progress === 100 ? "complete" : "required"}`}>
                      {!state?.required ? tt("Optional", "Opcional") : state?.progress === 100 ? tt("Complete", "Completo") : tt("Needs info", "Falta información")}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className={active === "documents" ? "on" : ""}
                aria-current={active === "documents" ? "step" : undefined}
                onClick={() => moveToStage("documents")}
              >
                {tt("Source documents", "Documentos fuente")}
                <span className="ji-nav-status optional">{tt("Optional", "Opcional")}</span>
              </button>
            </aside>
            <div className="ji-stages">
              {activeStageMissing.length > 0 && (
                <section className="ji-next-required" aria-label={tt("Next required action in this step", "Siguiente acción obligatoria en este paso")}>
                  <div>
                    <strong>{tt("Next required action", "Siguiente acción obligatoria")}</strong>
                    <p>{activeStageMissing[0].label}</p>
                  </div>
                  <button className="primary" type="button" onClick={() => openBlocker(activeStageMissing[0].key)}>{tt("Go to this field", "Ir a este campo")}</button>
                  {activeStageMissing.length > 1 && (
                    <details>
                      <summary>{tt(`${activeStageMissing.length - 1} more required in this step`, `${activeStageMissing.length - 1} más obligatorios en este paso`)}</summary>
                      <div className="ji-actions">
                        {activeStageMissing.slice(1).map((item: { key: string; label: string }) => (
                          <button type="button" key={item.key} onClick={() => openBlocker(item.key)}>{item.label}</button>
                        ))}
                      </div>
                    </details>
                  )}
                </section>
              )}
              <div className="ji-field-legend" role="note"><span><strong>{tt("Required", "Obligatorio")}</strong> — {tt("must be complete before activation", "debe completarse antes de activar")}</span><span>{tt("Optional", "Opcional")} — {tt("add only when it applies", "agregue solo cuando corresponda")}</span></div>
              <nav className="ji-stage-movement" aria-label={tt("Setup step controls", "Controles de pasos de configuración")}>
                <div>
                  <strong>{active === "documents" ? tt("Optional supporting material", "Material de apoyo opcional") : tt(`Step ${activeStageIndex + 1} of ${stages.length}`, `Paso ${activeStageIndex + 1} de ${stages.length}`)}</strong>
                  <span>{active === "documents" ? tt("Return to the setup whenever you are ready.", "Vuelva a la configuración cuando esté listo.") : stageLabel(active)}</span>
                </div>
                <div className="ji-actions">
                  {active === "documents" ? (
                    <button type="button" onClick={() => moveToStage("identity")}>{tt("Return to setup", "Volver a la configuración")}</button>
                  ) : (
                    <>
                      {activeStageIndex > 0 && <button type="button" onClick={() => moveToStage(stages[activeStageIndex - 1])}>{tt("Previous step", "Paso anterior")}</button>}
                      {activeStageIndex < stages.length - 1 && <button className="primary" type="button" onClick={() => moveToStage(stages[activeStageIndex + 1])}>{tt("Continue", "Continuar")}</button>}
                    </>
                  )}
                </div>
              </nav>
              <div
                className="ji-actions"
                style={{
                  justifyContent: "flex-end",
                  marginTop: 0,
                  marginBottom: 10,
                }}
              >
                <button onClick={() => setGuide(!guide)}>
                  <HelpCircle size={15} />{" "}
                  {guide
                    ? tt("Hide step guidance", "Ocultar orientación del paso")
                    : tt("More guidance for this step", "Más orientación para este paso")}
                </button>
              </div>
              {canonicalReadOnly && <p role="status" className="ji-lock">{tt("Activated setup — read-only. Use Job Operations and the linked commercial records to continue work.", "Configuración activada — solo lectura. Continúe en Operaciones del Trabajo y en los registros comerciales vinculados.")}</p>}
              <fieldset className="ji-fields" disabled={canonicalReadOnly} style={{ display: "contents" }}>
              <details className="ji-card" id="ji-documents" hidden={active !== "documents"} open={active === "documents"}>
                <summary>{tt("Source documents (optional)", "Documentos fuente (opcional)")}</summary>
                {guide && (
                  <div className="ji-guide">
                    {tt(
                      "Optional: upload a quotation, proposal, contract, takeoff, or estimate when it helps. Originals remain preserved. Inspect and map Excel, XLSM, or CSV sheets before adding Contract Items; PDF and Word remain manual-review evidence only.",
                      "Opcional: cargue una cotización, propuesta, contrato, cómputo de cantidades o estimado cuando sea útil. Los originales quedan preservados. Inspeccione y mapee hojas de Excel, XLSM o CSV antes de agregar Partidas de Contrato; PDF y Word permanecen solamente como evidencia para revisión manual.",
                    )}
                  </div>
                )}
                <form className="ji-upload" onSubmit={upload}>
                  <label>
                    {tt("File", "Archivo")}
                    <input
                      required
                      type="file"
                      name="file"
                      accept=".pdf,.docx,.xlsx,.xlsm,.xls,.csv"
                    />
                  </label>
                  <label>
                    {tt("Category", "Categoría")}
                    <select name="category">
                      <option value="quotation">
                        {categoryLabel("quotation")}
                      </option>
                      <option value="proposal">
                        {categoryLabel("proposal")}
                      </option>
                      <option value="takeoff">
                        {categoryLabel("takeoff")}
                      </option>
                      <option value="estimate">
                        {categoryLabel("estimate")}
                      </option>
                      <option value="contract">
                        {categoryLabel("contract")}
                      </option>
                      <option value="supporting">
                        {categoryLabel("supporting")}
                      </option>
                    </select>
                  </label>
                  <label>
                    {tt("Revision", "Revisión")}
                    <input
                      name="revisionLabel"
                      placeholder={tt("Rev 1", "Rev. 1")}
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    <FileUp size={15} /> {tt("Upload", "Cargar")}
                  </button>
                </form>
                <div className="ji-lock" data-testid="job-intake-assistance-cost-gate">
                  <strong>{tt("Document assistance cost boundary", "Límite de costo de asistencia documental")}</strong>
                  <p>{tt(
                    "Spreadsheet inspection and mapping are deterministic and use zero AI credits. PDF and Word stay manual-review evidence. Any future AI file reading must show its funding source and estimated credit cost before a separate confirmation can run it.",
                    "La inspección y el mapeo de hojas de cálculo son deterministas y usan cero créditos de IA. PDF y Word permanecen como evidencia de revisión manual. Cualquier lectura futura de archivos con IA debe mostrar su fuente de financiamiento y el costo estimado en créditos antes de una confirmación separada.",
                  )}</p>
                </div>
                {intake.documents?.map(
                  (doc: any) =>
                    !doc.removedAt && (
                      <div className="ji-doc" key={doc.id}>
                        <div>
                          <strong>{doc.fileName}</strong>
                          <div className="ji-small">
                            {categoryLabel(doc.category)} ·{" "}
                            {doc.revisionLabel || "—"} · SHA{" "}
                            {doc.sourceHash?.slice(0, 12)}…
                          </div>
                          <div className="ji-small" data-assistance-mode={jobIntakeDocumentAssistance(doc).mode}>
                            {jobIntakeDocumentAssistance(doc).mode === "deterministic_spreadsheet"
                              ? tt("Deterministic spreadsheet inspection · 0 AI credits", "Inspección determinista de hoja de cálculo · 0 créditos IA")
                              : tt("Manual-review evidence · no AI file reading", "Evidencia de revisión manual · sin lectura de archivos por IA")}
                          </div>
                        </div>
                        <div className="ji-actions">
                          {doc.extractionSummary?.sheets?.length > 0 && (
                            <button
                              type="button"
                              onClick={() => openMapper(doc)}
                            >
                              {tt(
                                "Inspect & map Contract Items",
                                "Inspeccionar y mapear Partidas de Contrato",
                              )}
                            </button>
                          )}
                          <IntakeSourceRemoval projectId={projectId} document={doc} status={intake.status} persist={()=>persist(dataRef.current)} api={api} onVerified={load}/>
                        </div>
                      </div>
                    ),
                )}
                {mappingDocument && mappingSheet && (
                  <div
                    className="ji-mapper"
                    role="region"
                    aria-label={tt(
                      "Spreadsheet import mapper",
                      "Mapeador de importación de hoja de cálculo",
                    )}
                  >
                    <div className="ji-mapper-head">
                      <div>
                        <strong>
                          {tt(
                            "Confirm the source mapping",
                            "Confirme el mapeo de origen",
                          )}
                        </strong>
                        <div className="ji-small">
                          {mappingDocument.fileName} · SHA{" "}
                          {mappingDocument.sourceHash?.slice(0, 12)}…
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMappingDocument(null);
                          setMappingPreview(null);
                        }}
                      >
                        {tt("Close", "Cerrar")}
                      </button>
                    </div>
                    <p>
                      {tt(
                        "Choose the sheet, header row, Contract Item Name column, and Quantity column. Previewing never creates financial records; confirmed rows append to this autosaved Intake draft.",
                        "Elija la hoja, la fila de encabezado, la columna Nombre de la Partida y la columna Cantidad. La vista previa nunca crea registros financieros; las filas confirmadas se agregan a este borrador de Ingreso con guardado automático.",
                      )}
                    </p>
                    <div className="ji-mapper-grid">
                      <label>
                        {tt("Sheet", "Hoja")}
                        <select
                          value={mappingForm.sheetName}
                          onChange={(event) => {
                            const sheetName = event.target.value;
                            const selectedSheet =
                              mappingDocument.extractionSummary.sheets.find(
                                (sheet: any) => sheet.name === sheetName,
                              );
                            setMappingForm((old) => ({
                              ...old,
                              sheetName,
                              headerRow: 1,
                              nameColumn: 0,
                              quantityColumn: Math.min(
                                1,
                                Math.max(
                                  0,
                                  Number(selectedSheet?.columnCount || 1) - 1,
                                ),
                              ),
                            }));
                            setMappingPreview(null);
                          }}
                        >
                          {mappingDocument.extractionSummary.sheets.map(
                            (sheet: any) => (
                              <option key={sheet.name} value={sheet.name}>
                                {sheet.name} · {sheet.rowCount} ×{" "}
                                {sheet.columnCount}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                      <label>
                        {tt("Header row", "Fila de encabezado")}
                        <select
                          value={mappingForm.headerRow}
                          onChange={(event) => {
                            setMappingForm((old) => ({
                              ...old,
                              headerRow: Number(event.target.value),
                            }));
                            setMappingPreview(null);
                          }}
                        >
                          {mappingSheet.rows
                            .slice(0, 25)
                            .map((row: unknown[], index: number) => (
                              <option key={index} value={index + 1}>
                                {index + 1} ·{" "}
                                {row.filter(Boolean).slice(0, 3).join(" | ") ||
                                  tt("Blank", "Vacía")}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        {tt(
                          "Contract Item Name column",
                          "Columna Nombre de la Partida",
                        )}
                        <select
                          value={mappingForm.nameColumn}
                          onChange={(event) => {
                            setMappingForm((old) => ({
                              ...old,
                              nameColumn: Number(event.target.value),
                            }));
                            setMappingPreview(null);
                          }}
                        >
                          {Array.from(
                            { length: mappingSheet.columnCount },
                            (_, index) => (
                              <option key={index} value={index}>
                                {columnLabel(index)}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                      <label>
                        {tt("Quantity column", "Columna Cantidad")}
                        <select
                          value={mappingForm.quantityColumn}
                          onChange={(event) => {
                            setMappingForm((old) => ({
                              ...old,
                              quantityColumn: Number(event.target.value),
                            }));
                            setMappingPreview(null);
                          }}
                        >
                          {Array.from(
                            { length: mappingSheet.columnCount },
                            (_, index) => (
                              <option key={index} value={index}>
                                {columnLabel(index)}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                    </div>
                    <div className="ji-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          mappingBusy ||
                          mappingForm.nameColumn === mappingForm.quantityColumn
                        }
                        onClick={() => void previewMapping()}
                      >
                        {mappingBusy
                          ? tt("Inspecting…", "Inspeccionando…")
                          : tt(
                              "Preview mapped rows",
                              "Previsualizar filas mapeadas",
                            )}
                      </button>
                    </div>
                    {mappingPreview && (
                      <div className="ji-preview">
                        <p>
                          <strong>
                            {tt(
                              `${mappingPreview.rows.length} valid rows`,
                              `${mappingPreview.rows.length} filas válidas`,
                            )}
                          </strong>
                        </p>
                        {mappingPreview.issues?.length > 0 && (
                          <div className="ji-issues" role="alert">
                            {mappingPreview.issues.map(
                              (issue: any, index: number) => (
                                <div key={index}>
                                  {tt("Row", "Fila")} {issue.sourceRow}:{" "}
                                  {tt(issue.en, issue.es)}
                                </div>
                              ),
                            )}
                          </div>
                        )}
                        <table>
                          <thead>
                            <tr>
                              <th>{tt("Source row", "Fila fuente")}</th>
                              <th>
                                {tt(
                                  "Contract Item Name",
                                  "Nombre de la Partida",
                                )}
                              </th>
                              <th>{tt("Quantity", "Cantidad")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {mappingPreview.rows
                              .slice(0, 25)
                              .map((row: any) => (
                                <tr key={row.id}>
                                  <td>{row.provenance.sourceRow}</td>
                                  <td>{row.name}</td>
                                  <td>{row.quantity}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                        {mappingPreview.rows.length > 25 && (
                          <p className="ji-small">
                            {tt(
                              `Showing 25 of ${mappingPreview.rows.length} rows.`,
                              `Mostrando 25 de ${mappingPreview.rows.length} filas.`,
                            )}
                          </p>
                        )}
                        <div className="ji-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={
                              busy ||
                              mappingPreview.issues?.length > 0 ||
                              mappingPreview.rows.length === 0
                            }
                            onClick={() => void applyMapping()}
                          >
                            {tt(
                              "Confirm and append to draft",
                              "Confirmar y agregar al borrador",
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </details>
              <section className="ji-card" id="ji-identity" hidden={active !== "identity"}>
                <h2>1. {stageLabel("identity")}</h2>
                <p className="ji-guide">{tt("Existing project details are reused below. Change them only when this job needs a deliberate override; saving never creates a second project. Client selection reuses the project directory and clears a contact that belongs to another company.", "Los datos existentes del proyecto se reutilizan abajo. Cámbielos solo cuando este trabajo requiera una excepción deliberada; guardar nunca crea otro proyecto. La selección de cliente reutiliza el directorio y borra un contacto de otra empresa.")}</p>
                <p className="ji-small">{tt("Current project", "Proyecto actual")}: {intake.project?.name} · {intake.project?.code}</p>
                <p className="ji-small">{tt("The client is selected for the project and its contracts. Floors belong to work-package and task locations; do not assign a client per floor.", "El cliente se selecciona para el proyecto y sus contratos. Los pisos corresponden a ubicaciones de paquetes y tareas; no se asigna un cliente por piso.")}</p>
                {guide && (
                  <div className="ji-guide">
                    {tt(
                      "Confirm what this job is, who contracted it, and the dates the delivery team must work against.",
                      "Confirme qué trabajo es, quién lo contrató y las fechas que debe cumplir el equipo de entrega.",
                    )}
                  </div>
                )}
                <div className="ji-grid three">
                  {[
                    ["jobName", tt("Job name", "Nombre del trabajo")],
                    ["jobCode", tt("Job code", "Código del trabajo")],
                    ["location", tt("Location", "Ubicación")],
                  ].map(([field, label]) => (
                    <label key={field} id={`ji-${field.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`} data-assistant-label={label}>
                      {label}
                      <input
                        value={data.identity[field]}
                        onChange={(e) =>
                          change("identity", field, e.target.value)
                        }
                      />
                    </label>
                  ))}
                  {clientCatalogError && <p role="alert">{tt("Client catalog could not be loaded; client selection is paused.", "No se pudo cargar el catálogo de clientes; la selección de cliente está en pausa.")}</p>}
                  <label id="ji-client" data-assistant-label={tt("Client company", "Empresa cliente")}>
                    {tt("Client company", "Empresa cliente")}
                    <select
                      value={data.identity.clientCompanyId || ""}
                      onChange={(event) =>
                        changeClientCompany(event.target.value)
                      }
                    >
                      <option value="">
                        {data.identity.clientCompanyId && data.identity.clientCompany && !data.identity.clientCompanyId
                            ? data.identity.clientCompany + tt(" · Unlinked", " · Sin vincular")
                            : tt("Select a project company", "Seleccione una empresa del proyecto")}
                      </option>
                      {data.identity.clientCompanyId && data.identity.clientCompany &&
                        !clientCompanyOptions.includes(data.identity.clientCompany) && (
                          <option value={data.identity.clientCompanyId || ""}>
                            {data.identity.clientCompany}
                          </option>
                        )}
                      {selectableClientCompanies.map((company) => (
                        <option key={company.id} value={company.id}>
                          {company.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ProjectCompanyCreator request={api} projectId={projectId} onCreated={acceptCreatedCompany} tt={tt} />
                  <label>
                    {tt("Primary contact", "Contacto principal")}
                    <select
                      value={data.identity.primaryContactId || ""}
                      disabled={!data.identity.clientCompanyId}
                      onChange={(event) => { const contact=primaryContactOptions.find((entry) => String(entry.id)===event.target.value); setData((old:any)=>({...old,identity:{...old.identity,primaryContactId:contact?Number(contact.id):null,primaryContact:contact?.fullName||""}})); }}
                    >
                      <option value="">
                        {data.identity.clientCompany
                          ? tt("Select a company contact", "Seleccione un contacto de la empresa")
                          : tt("Select the client company first", "Seleccione primero la empresa cliente")}
                      </option>
                      {data.identity.primaryContact &&
                        !primaryContactOptions.some((entry) => Number(entry.id) === Number(data.identity.primaryContactId)) && (
                          <option value={data.identity.primaryContactId || ""}>
                            {data.identity.primaryContact}
                          </option>
                        )}
                      {primaryContactOptions.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.fullName}
                          {entry.email ? ` — ${entry.email}` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ProjectContactCreator request={api} projectId={projectId} companyId={data.identity.clientCompanyId} companyName={data.identity.clientCompany} onCreated={acceptCreatedContact} tt={tt} />
                  <label>
                    {tt("Currency", "Moneda")}
                    <select
                      value={data.identity.currency}
                      onChange={(e) =>
                        change("identity", "currency", e.target.value)
                      }
                    >
                      <option>USD</option>
                      <option>CAD</option>
                      <option>EUR</option>
                    </select>
                  </label>
                  <label>
                    {tt("Start date", "Fecha de inicio")}
                    <input
                      type="date"
                      value={data.identity.startDate}
                      onChange={(e) =>
                        change("identity", "startDate", e.target.value)
                      }
                    />
                  </label>
                  <label>
                    {tt("Target completion", "Fecha prevista de terminación")}
                    <input
                      type="date"
                      value={data.identity.targetCompletionDate}
                      onChange={(e) =>
                        change(
                          "identity",
                          "targetCompletionDate",
                          e.target.value,
                        )
                      }
                    />
                  </label>
                </div>
                <details id="ji-company-agreements"><summary>{tt("Companies and agreements (optional advanced setup)", "Empresas y acuerdos (configuración avanzada opcional)")}</summary><CompanyJobMap data={data} companies={authoritativeCompanies} contacts={directoryEntries} setData={setData} tt={tt}/></details>
              </section>
              <section className="ji-card" id="ji-contract" hidden={active !== "contract"}>
                <h2>
                  2. {stageLabel("contract")}
                  {!capabilities.contracts && (
                    <span className="ji-paid">
                      {tt(
                        "Optional Commercial feature",
                        "Función comercial opcional",
                      )}
                    </span>
                  )}
                </h2>
                <IntakeContractConnection intake={intake} profiles={data.commercial.contracts || []} projectId={projectId} tt={tt}/>
                {capabilities.contracts ? (
                  <>
                    <div className="ji-guide" role="status">
                      <strong>{tt("What remains for this section", "Qué falta en esta sección")}</strong>
                      {missingForStage("contract").length ? (
                        <ul>{missingForStage("contract").map((item: any) => <li key={item.key}>{item.label}</li>)}</ul>
                      ) : stageConfirmationPending("contractConfirmed") ? (
                        <><p>{tt("The contract fields are complete. Confirm them in Review & Activate to mark this section complete.", "Los campos contractuales están completos. Confírmelos en Revisar y activar para marcar esta sección como completa.")}</p><button type="button" onClick={openFinalReview}>{tt("Open final confirmations", "Abrir confirmaciones finales")}</button></>
                      ) : <p>{tt("Contract setup is complete.", "La configuración contractual está completa.")}</p>}
                    </div>
                    {guide && (
                      <div className="ji-guide">
                        {tt(
                          "Capture one profile per negotiated contract or purchase order. Activation groups each assigned Contract Item into its canonical draft contract without overwriting source documents.",
                          "Registre un perfil por cada contrato u orden de compra negociado. La activaci\u00f3n agrupa cada Partida de Contrato asignada en su contrato borrador can\u00f3nico sin sobrescribir los documentos fuente.",
                        )}
                      </div>
                    )}
                    {capabilities.costValuePlanner && (
                      <div className="ji-row" aria-label={tt("Reusable pricing references by contract", "Referencias de precios reutilizables por contrato")}>
                        <strong>{tt("Reusable pricing references by contract", "Referencias de precios reutilizables por contrato")}</strong>
                        <p className="ji-small">{tt("Optional company-approved reference only. Selecting a template does not set the Contract Item rate, approve a budget, or replace the saved Commercial APU. Each contract keeps its own exact published version when activated.", "Referencia empresarial aprobada y opcional. Seleccionar una plantilla no fija la tarifa de la Partida de Contrato, no aprueba un presupuesto ni reemplaza el APU Comercial guardado. Cada contrato conserva su versión publicada exacta al activarse.")}</p>
                        {pricingTemplateOptionsLoading && <p role="status" className="ji-small">{tt("Loading approved templates for this currency…", "Cargando plantillas aprobadas para esta moneda…")}</p>}
                        {pricingTemplateOptionsError && <p role="alert" className="ji-error">{tt("Pricing-template options could not be loaded. Selection is paused.", "No se pudieron cargar las plantillas de precios. La selección está en pausa.")}</p>}
                        {(data.commercial.contracts || []).map((contract: any, index: number) => (
                          <label key={contract.id}>
                            {contract.title || contract.contractNumber || contract.id} — {tt("Published pricing template", "Plantilla de precios publicada")}
                            <select value={contract.pricingTemplateVersionId || ""} disabled={pricingTemplateOptionsLoading || pricingTemplateOptionsError || intake?.status === "activated"}
                              onChange={(event) => changeContract(index, "pricingTemplateVersionId", event.target.value)}>
                              <option value="">{tt("No reusable template", "Sin plantilla reutilizable")}</option>
                              {contract.pricingTemplateVersionId && !pricingTemplateOptions.some((option: any) => option.versionId === contract.pricingTemplateVersionId) &&
                                <option value={contract.pricingTemplateVersionId}>{tt("Previously selected version—review required", "Versión seleccionada anteriormente—requiere revisión")}</option>}
                              {pricingTemplateOptions.map((option: any) => <option key={option.versionId} value={option.versionId}>{option.name} · v{option.version} · {option.currency}</option>)}
                            </select>
                          </label>
                        ))}
                      </div>
                    )}
                    <p className="ji-small">
                      {tt(
                        "Primary contract profile",
                        "Perfil de contrato principal",
                      )}
                    </p>
                    <div className="ji-grid three">
                      {[
                        ["title", tt("Contract / quote name", "Nombre del contrato / cotización")],
                        [
                          "quotationNumber",
                          tt("Quotation number", "Número de cotización"),
                        ],
                        [
                          "contractNumber",
                          tt(
                            "Contract / PO number",
                            "Número de contrato / orden de compra",
                          ),
                        ],
                        ["counterpartyName", PRODUCT_TERMS.counterparty[language === "es" ? "es" : "en"]],
                        [
                          "paymentTerms",
                          tt("Payment terms", "Términos de pago"),
                        ],
                      ].map(([field, label]) => (
                        <label key={field} id={`ji-contract-${field}`} data-assistant-label={label}>
                          {label}
                          {field === "counterpartyName" ? (
                            <><select
                              value={data.commercial[field]}
                              onChange={(e) => changeContract(0, field, e.target.value)}
                            >
                              <option value="">{tt("Select client company", "Seleccione empresa cliente")}</option>
                              {data.commercial[field] && !clientCompanyOptions.includes(data.commercial[field]) && (
                                <option value={data.commercial[field]}>{data.commercial[field]}</option>
                              )}
                              {clientCompanyOptions.map((company) => <option key={company} value={company}>{company}</option>)}
                            </select><small className="ji-small">{PRODUCT_TERM_HELP.counterparty[language === "es" ? "es" : "en"]}</small></>
                          ) : (
                            <input
                              value={data.commercial[field]}
                              onChange={(e) => changeContract(0, field, e.target.value)}
                            />
                          )}
                        </label>
                      ))}
                      <label>
                        {tt("Reporting category", "Categoría para reportes")}
                        <select
                          value={data.commercial.contracts?.[0]?.reportingType || "base_contract"}
                          onChange={(e) => changeContract(0, "reportingType", e.target.value)}
                        >
                          <option value="base_contract">{tt("Base contract", "Contrato base")}</option>
                          <option value="change_order">{tt("Change order", "Orden de cambio")}</option>
                          <option value="additional">{tt("Additional", "Adicional")}</option>
                        </select>
                      </label>
                      <label>
                        {tt("Reporting status", "Estado para reportes")}
                        <select
                          value={data.commercial.contracts?.[0]?.reportingStatus || "work_in_progress"}
                          onChange={(e) => changeContract(0, "reportingStatus", e.target.value)}
                        >
                          <option value="work_in_progress">{tt("Work in progress", "En progreso")}</option>
                          <option value="closed">{tt("Closed", "Cerrado")}</option>
                        </select>
                      </label>
                      <label>
                        {tt("Agreement lifecycle", "Ciclo de vida del acuerdo")}
                        <select value={data.commercial.contracts?.[0]?.lifecycleStatus || "draft"} onChange={(e) => changeContract(0, "lifecycleStatus", e.target.value)}>
                          <option value="draft">{tt("Draft", "Borrador")}</option><option value="executed">{tt("Executed", "Ejecutado")}</option><option value="superseded">{tt("Superseded", "Reemplazado")}</option><option value="terminated">{tt("Terminated", "Terminado")}</option><option value="completed">{tt("Completed", "Completado")}</option>
                        </select>
                      </label>
                      <label>{tt("Service relationship (optional)", "Relación de servicio (opcional)")}<select value={data.commercial.contracts?.[0]?.engagementId || ""} onChange={(e)=>changeContract(0,"engagementId",e.target.value)}><option value="">{tt("No relationship selected", "Sin relación seleccionada")}</option>{(data.relationships?.engagements||[]).map((edge:any)=>{const provider=(data.relationships?.participants||[]).find((item:any)=>item.id===edge.providerParticipantId),customer=(data.relationships?.participants||[]).find((item:any)=>item.id===edge.customerParticipantId);return <option key={edge.id} value={edge.id}>{provider?.companyName||tt("Provider","Proveedor")} → {customer?.companyName||tt("Customer","Cliente")}</option>})}</select><span className="ji-small">{tt("Links this contract to the company that provides the service and the company that hires it.","Vincula este contrato con la empresa que presta el servicio y la empresa que la contrata.")}</span><button type="button" onClick={()=>{const target=document.getElementById("ji-company-agreements") as HTMLDetailsElement|null;if(target){target.open=true;target.scrollIntoView({behavior:"smooth",block:"center"});}}}>{tt("Set up company relationship","Configurar relación entre empresas")}</button></label>
                      <label>
                        {tt("Perspective", "Perspectiva")}
                        <select
                          value={data.commercial.perspective}
                          onChange={(e) =>
                            changeContract(0, "perspective", e.target.value)
                          }
                        >
                          <option value="downstream">
                            {tt(
                              "Commitment / subcontract",
                              "Compromiso / subcontrato",
                            )}
                          </option>
                          <option value="upstream">
                            {tt(
                              "Owner / prime contract",
                              "Cliente / contrato principal",
                            )}
                          </option>
                        </select>
                      </label>
                      <label>
                        {tt("Contract type", "Tipo de contrato")}
                        <select
                          value={data.commercial.contractType}
                          onChange={(e) =>
                            changeContract(0, "contractType", e.target.value)
                          }
                        >
                          <option value="subcontract">
                            {tt("Subcontract", "Subcontrato")}
                          </option>
                          <option value="purchase_order">
                            {tt("Purchase order", "Orden de compra")}
                          </option>
                          <option value="consultant_agreement">
                            {tt(
                              "Consultant agreement",
                              "Contrato de consultoría",
                            )}
                          </option>
                          <option value="owner_prime">
                            {tt(
                              "Owner prime contract",
                              "Contrato principal con el cliente",
                            )}
                          </option>
                          <option value="other_commitment">
                            {tt("Other commitment", "Otro compromiso")}
                          </option>
                        </select>
                      </label>
                    </div>
                    {(data.commercial.contracts || [])
                      .slice(1)
                      .map((contract: any, offset: number) => {
                        const index = offset + 1;
                        return (
                          <div className="ji-row" key={contract.id}>
                            <div className="ji-actions">
                              <strong>
                                {tt(
                                  `Additional contract ${index + 1}`,
                                  `Contrato adicional ${index + 1}`,
                                )}
                              </strong>
                              <button
                                type="button"
                                className="danger"
                                onClick={() => removeContract(contract.id)}
                              >
                                <Trash2 size={14} /> {tt("Remove", "Eliminar")}
                              </button>
                            </div>
                            <div className="ji-grid three">
                              {[
                                ["title", tt("Contract / quote name", "Nombre del contrato / cotización")],
                                [
                                  "quotationNumber",
                                  tt(
                                    "Quotation number",
                                    "N\u00famero de cotizaci\u00f3n",
                                  ),
                                ],
                                [
                                  "contractNumber",
                                  tt(
                                    "Contract / PO number",
                                    "N\u00famero de contrato / orden de compra",
                                  ),
                                ],
                                [
                                  "counterpartyName",
                                  PRODUCT_TERMS.counterparty[language === "es" ? "es" : "en"],
                                ],
                                [
                                  "paymentTerms",
                                  tt("Payment terms", "T\u00e9rminos de pago"),
                                ],
                              ].map(([field, label]) => (
                                <label key={field}>
                                  {label}
                                  {field === "counterpartyName" ? (
                                    <><select
                                      value={contract[field] || ""}
                                      onChange={(event) => changeContract(index, field, event.target.value)}
                                    >
                                      <option value="">{tt("Select client company", "Seleccione empresa cliente")}</option>
                                      {contract[field] && !clientCompanyOptions.includes(contract[field]) && (
                                        <option value={contract[field]}>{contract[field]}</option>
                                      )}
                                      {clientCompanyOptions.map((company) => <option key={company} value={company}>{company}</option>)}
                                    </select><small className="ji-small">{PRODUCT_TERM_HELP.counterparty[language === "es" ? "es" : "en"]}</small></>
                                  ) : (
                                    <input
                                      value={contract[field] || ""}
                                      onChange={(event) => changeContract(index, field, event.target.value)}
                                    />
                                  )}
                                </label>
                              ))}
                              <label>
                                {tt("Reporting category", "Categoría para reportes")}
                                <select
                                  value={contract.reportingType || "additional"}
                                  onChange={(event) => changeContract(index, "reportingType", event.target.value)}
                                >
                                  <option value="base_contract">{tt("Base contract", "Contrato base")}</option>
                                  <option value="change_order">{tt("Change order", "Orden de cambio")}</option>
                                  <option value="additional">{tt("Additional", "Adicional")}</option>
                                </select>
                              </label>
                              <label>
                                {tt("Reporting status", "Estado para reportes")}
                                <select
                                  value={contract.reportingStatus || "work_in_progress"}
                                  onChange={(event) => changeContract(index, "reportingStatus", event.target.value)}
                                >
                                  <option value="work_in_progress">{tt("Work in progress", "En progreso")}</option>
                                  <option value="closed">{tt("Closed", "Cerrado")}</option>
                                </select>
                              </label>
                              <label>
                                {tt("Agreement lifecycle", "Ciclo de vida del acuerdo")}
                                <select value={contract.lifecycleStatus || "draft"} onChange={(event) => changeContract(index, "lifecycleStatus", event.target.value)}>
                                  <option value="draft">{tt("Draft", "Borrador")}</option><option value="executed">{tt("Executed", "Ejecutado")}</option><option value="superseded">{tt("Superseded", "Reemplazado")}</option><option value="terminated">{tt("Terminated", "Terminado")}</option><option value="completed">{tt("Completed", "Completado")}</option>
                                </select>
                              </label>
                              <label>
                                {tt("Parent agreement", "Acuerdo principal")}
                                <select value={contract.parentContractId || ""} onChange={(event) => changeContract(index, "parentContractId", event.target.value)}>
                                  <option value="">{tt("No parent", "Sin principal")}</option>
                                  {(data.commercial.contracts || []).filter((candidate:any)=>candidate.id!==contract.id).map((candidate:any)=><option key={candidate.id} value={candidate.id}>{candidate.title || candidate.contractNumber || candidate.id}</option>)}
                                </select>
                              </label>
                              <label>{tt("Service relationship (optional)", "Relación de servicio (opcional)")}<select value={contract.engagementId || ""} onChange={(event)=>changeContract(index,"engagementId",event.target.value)}><option value="">{tt("No relationship selected", "Sin relación seleccionada")}</option>{(data.relationships?.engagements||[]).map((edge:any)=>{const provider=(data.relationships?.participants||[]).find((item:any)=>item.id===edge.providerParticipantId),customer=(data.relationships?.participants||[]).find((item:any)=>item.id===edge.customerParticipantId);return <option key={edge.id} value={edge.id}>{provider?.companyName||tt("Provider","Proveedor")} → {customer?.companyName||tt("Customer","Cliente")}</option>})}</select></label>
                              <label>
                                {tt("Perspective", "Perspectiva")}
                                <select
                                  value={contract.perspective}
                                  onChange={(event) =>
                                    changeContract(
                                      index,
                                      "perspective",
                                      event.target.value,
                                    )
                                  }
                                >
                                  <option value="downstream">
                                    {tt(
                                      "Commitment / subcontract",
                                      "Compromiso / subcontrato",
                                    )}
                                  </option>
                                  <option value="upstream">
                                    {tt(
                                      "Owner / prime contract",
                                      "Cliente / contrato principal",
                                    )}
                                  </option>
                                </select>
                              </label>
                              <label>
                                {tt("Contract type", "Tipo de contrato")}
                                <select
                                  value={contract.contractType}
                                  onChange={(event) =>
                                    changeContract(
                                      index,
                                      "contractType",
                                      event.target.value,
                                    )
                                  }
                                >
                                  <option value="subcontract">
                                    {tt("Subcontract", "Subcontrato")}
                                  </option>
                                  <option value="purchase_order">
                                    {tt("Purchase order", "Orden de compra")}
                                  </option>
                                  <option value="consultant_agreement">
                                    {tt(
                                      "Consultant agreement",
                                      "Contrato de consultor\u00eda",
                                    )}
                                  </option>
                                  <option value="owner_prime">
                                    {tt(
                                      "Owner prime contract",
                                      "Contrato principal con el cliente",
                                    )}
                                  </option>
                                  <option value="other_commitment">
                                    {tt("Other commitment", "Otro compromiso")}
                                  </option>
                                </select>
                              </label>
                            </div>
                          </div>
                        );
                      })}
                    <div className="ji-actions">
                      <button type="button" onClick={addContract}>
                        <Plus size={14} />
                        {tt(
                          "Add contract profile",
                          "Agregar perfil de contrato",
                        )}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="ji-lock">
                    {tt(
                      "Contracts & Commitments is not enabled for this user. The operational Intake can still be completed and activated.",
                      "Contratos y compromisos no está habilitado para este usuario. El ingreso operativo todavía puede completarse y activarse.",
                    )}
                  </div>
                )}
              </section>
              <section className="ji-card" id="ji-scope" hidden={active !== "scope"}>
                <h2>
                  3. {stageLabel("scope")} + {stageLabel("pricing")}
                </h2>
                <div className="ji-rate">
                  <strong>
                    {tt(
                      "Quantity is the single work amount and operational-hours baseline; unit describes how that work is sold.",
                      "La cantidad es el único monto de trabajo y la base de horas operativas; la unidad describe cómo se vende ese trabajo.",
                    )}
                  </strong>
                  {capabilities.costValuePlanner
                    ? tt(
                        "Quantity × the Contract Item unit rate = calculated value. A saved Cost & Value plan can be linked, but its total selling price never becomes a unit rate.",
                        "Cantidad × tarifa unitaria de la Partida de Contrato = valor calculado. Puede vincular un plan de Costo y Valor, pero su precio de venta total nunca se convierte en tarifa unitaria.",
                      )
                    : tt(
                        "Every user can define Contract Item Name and Quantity. Rates and APU links are optional Commercial features.",
                        "Todo usuario puede definir Nombre y Cantidad de la Partida de Contrato. Las tarifas y los vínculos APU son funciones comerciales opcionales.",
                      )}
                </div>
                {guide && (
                  <div className="ji-guide">
                    {capabilities.costValuePlanner
                      ? tt(
                          "Each draft row has a stable Contract Item ID. Activation creates the shared operational item and, when entitled, its APU-backed Commercial snapshot without a duplicate Intake store.",
                          "Cada fila del borrador tiene un ID estable de Partida de Contrato. La activación crea la partida operativa compartida y, cuando corresponde, su instantánea Comercial respaldada por APU sin duplicar el almacén de Ingreso.",
                        )
                      : tt(
                          "Add one Contract Item per deliverable or work package. Activation creates operational work items even without paid Commercial features.",
                          "Agregue una Partida de Contrato por cada entregable o paquete de trabajo. La activación crea partidas operativas aun sin funciones comerciales pagadas.",
                        )}
                  </div>
                )}
                {capabilities.costValuePlanner && (
                  <div className="ji-row" aria-label={tt("APU coverage by contract", "Cobertura APU por contrato")}>
                    <strong>{tt("APU coverage by contract", "Cobertura APU por contrato")}</strong>
                    <p className="ji-small">{tt(
                      "BIMLog automatically uses a saved APU only when exactly one compatible version exists. Multiple versions always require an explicit selection; existing selections are never overwritten.",
                      "BIMLog usa automáticamente un APU guardado solo cuando existe exactamente una versión compatible. Varias versiones siempre requieren una selección explícita; las selecciones existentes nunca se sobrescriben.",
                    )}</p>
                    {apuCoverage.map((entry) => (
                      <div key={entry.contractId} className={entry.status === "incomplete" ? "ji-missing" : "ji-lock"}>
                        <b>{entry.label}</b> — {entry.boundCount}/{entry.itemCount} {tt("Contract Items linked", "Partidas de Contrato vinculadas")}
                        {entry.versions.length ? ` · APU ${entry.versions.map((version) => `v${version}`).join(", ")}` : ""}
                      </div>
                    ))}
                  </div>
                )}
                <ContractItemBulkEditor
                  projectId={projectId}
                  request={api}
                  defaultClassification={data.classification}
                  readOnlyNavigation={canonicalReadOnly ? {
                    budgetHref: withIntakeReturn(`/projects/${projectId}/financial/budget`, projectId, "scope"),
                    apuHref: withIntakeReturn(`/projects/${projectId}/financial/apu`, projectId, "scope"),
                  } : undefined}
                  showDeliveryControls={false}
                  items={data.scopeItems}
                  setItems={setScopeItems}
                  currency={data.identity.currency}
                  defaultRate={capabilities.costValuePlanner ? latestRate : "0"}
                  defaultApuVersion={
                    capabilities.costValuePlanner ? latestApuVersion : null
                  }
                  apuVersions={capabilities.costValuePlanner ? apuVersions : []}
                  defaultWorkflow={data.delivery.workflowTemplate}
                  deliveryWorkflowOptions={deliveryWorkflowChoices.options ?? []}
                  deliveryWorkflowMode={deliveryWorkflowChoices.mode ?? "defaults_allowed"}
                  capabilities={capabilities}
                  contracts={data.commercial.contracts || []}
                  defaultContractId={
                    data.commercial.contracts?.[0]?.id || "PRIMARY"
                  }
                  budgetSnapshotId={data.commercial.budgetSnapshotId}
                  budgetLines={budgetLines}
                  onBudgetSnapshotChange={(id) => void selectSnapshot(id)}
                  snapshots={workspace?.snapshots ?? []}
                  onOpenCostValuePlanner={() =>
                    openCommercialPrerequisite(`/projects/${projectId}/financial/apu`, "scope", "ji-scope")
                  }
                  onOpenProjectBudget={() =>
                    openCommercialPrerequisite(`/projects/${projectId}/financial/budget`, "contract", "ji-contract")
                  }
                  tt={tt}
                  onError={setError}
                  onNotice={setNotice}
                />
                {(data.scopeItems || []).map((item:any, index:number)=><div className="ji-row" key={`owner-${item.id}`}><strong>{item.name || item.id}</strong><div className="ji-grid"><label>{tt("Responsible company", "Empresa responsable")}<select value={item.responsibleParticipantId || ""} onChange={(event)=>setScopeItems((items)=>items.map((candidate,itemIndex)=>itemIndex===index?{...candidate,responsibleParticipantId:event.target.value}:candidate))}><option value="">{tt("Unassigned", "Sin asignar")}</option>{(data.relationships?.participants || []).map((participant:any)=><option key={participant.id} value={participant.id}>{participant.companyName}</option>)}</select></label><label id={index===0?"ji-contract-item-assignment":undefined} data-assistant-label={tt("Contract Item agreement assignment", "Asignación contractual de la Partida")}>{tt("Authoritative agreement", "Acuerdo autorizado")}<select value={item.contractId || ""} onChange={(event)=>setScopeItems((items)=>items.map((candidate,itemIndex)=>itemIndex===index?{...candidate,contractId:event.target.value}:candidate))}>{(data.commercial.contracts || []).map((contract:any)=><option key={contract.id} value={contract.id}>{contract.title || contract.contractNumber || contract.id}</option>)}</select></label></div></div>)}
                <LegacyProjectClassificationNotice data={data} setData={setData} tt={tt} />

              </section>
              <section className="ji-card" id="ji-delivery" hidden={active !== "delivery"}>
                {canonicalReadOnly ? <Link className="ji-navigation-link" href={withIntakeReturn(`/projects/${projectId}/convention`, projectId, "delivery", "ji-delivery")}>{tt("Open Convention Builder and return here", "Abrir Constructor de Convenciones y volver aquí")}</Link> : <button type="button" onClick={() => openCommercialPrerequisite(`/projects/${projectId}/convention`, "delivery", "ji-delivery")}>{tt("Open Convention Builder and return here", "Abrir Constructor de Convenciones y volver aquí")}</button>}
                <h2>4. {stageLabel("delivery")}</h2>
                <p className="ji-small">{tt("Only eligible published workflows appear below. If none match, an authorized company administrator must publish one; your draft is saved before leaving and you can return to this step.", "Solo aparecen flujos publicados elegibles. Si ninguno corresponde, un administrador autorizado debe publicar uno; el borrador se guarda antes de salir y puede volver a este paso.")}</p>
                {canonicalReadOnly ? <Link className="ji-navigation-link" href={withIntakeReturn("/company-workflows", projectId, "delivery", "ji-delivery")}>{tt("Open company workflows and return here", "Abrir flujos de empresa y volver aquí")}</Link> : <button type="button" onClick={() => openCommercialPrerequisite("/company-workflows", "delivery", "ji-delivery")}>{tt("Open company workflows and return here", "Abrir flujos de empresa y volver aquí")}</button>}
                <IntakeDeliveryItems items={data.scopeItems || []} setItems={setScopeItems} tt={tt} defaultWorkflow={data.delivery.workflowTemplate} deliveryWorkflowOptions={deliveryWorkflowChoices.options ?? []} deliveryWorkflowMode={deliveryWorkflowChoices.mode} bimtechEligible={isBimtechDeliveryCompany([data.identity?.clientCompany, ...(data.relationships?.participants ?? []).map((participant:any) => participant.companyName || participant.name)])} scopeStructure={data.scopeStructure} projectDisciplines={data.projectDisciplines}/>
                <h3>{tt("Delivery locations and work packages", "Ubicaciones de entrega y paquetes de trabajo")}</h3>
                <WorkPackageBuilder items={data.scopeItems || []} setItems={setScopeItems} tt={tt} request={api} projectId={projectId} defaultClassification={data.classification}/>
                <div className="ji-guide" role="status">
                  <strong>{tt("What remains for this section", "Qué falta en esta sección")}</strong>
                  {missingForStage("delivery").length ? (
                    <ul>{missingForStage("delivery").map((item: any) => <li key={item.key}>{item.label}</li>)}</ul>
                  ) : stageConfirmationPending("deliveryConfirmed") ? (
                    <><p>{tt("The delivery fields are complete. Confirm the delivery workflow in Review & Activate to mark this section complete.", "Los campos de entrega están completos. Confirme el flujo en Revisar y activar para marcar esta sección como completa.")}</p><button type="button" onClick={openFinalReview}>{tt("Open final confirmations", "Abrir confirmaciones finales")}</button></>
                  ) : <p>{tt("Delivery workflow is complete.", "El flujo de entrega está completo.")}</p>}
                </div>
                {guide && (
                  <div className="ji-guide">
                    {tt(
                      "Describe how scope becomes shop drawings, submittals, reviews, distribution, and milestones. Activation preserves this workflow on every operational work item.",
                      "Describa cómo el alcance se convierte en planos de taller, submittals, revisiones, distribución e hitos. La activación conserva este flujo en cada partida operativa.",
                    )}
                  </div>
                )}
                <div className="ji-grid">
                  <label id="ji-budget-governance" data-assistant-label={tt("Budget governance", "Gobernanza del presupuesto")}>
                    {tt("Budget governance", "Gobernanza del presupuesto")}
                    <select
                      value={data.governance?.budgetPolicy || "standard"}
                      disabled={configurationPolicy.enforcementMode === "enforced"}
                      onChange={(e) => change("governance", "budgetPolicy", e.target.value)}
                    >
                      <option value="standard">{tt("BIMLog standard controls", "Controles estándar de BIMLog")}</option>
                      <option value="pmo-controlled">{tt("PMO controlled", "Controlado por PMO")}</option>
                      <option value="advisory">{tt("Advisory visibility", "Visibilidad consultiva")}</option>
                    </select>
                    <span className="ji-small">
                      {tt(
                        "This project-level reference is preserved at activation. Budget execution, baselines, and variance control remain in Job Operations.",
                        "Esta referencia del proyecto se conserva al activar. La ejecución, las líneas base y el control de variaciones permanecen en Operaciones del Trabajo.",
                      )}
                    </span>
                    <span className="ji-small">{configurationPolicy.source === "governed_policy" ? tt("Source: governed organization/project policy", "Fuente: política gobernada de empresa/proyecto") : tt("Source: BIMLog default", "Fuente: valor predeterminado de BIMLog")}</span>
                  </label>
                  <label>
                    {tt("Delivery method", "Método de entrega")}
                    <select
                      value={data.delivery.workflowTemplate}
                      disabled={configurationPolicy.enforcementMode === "enforced"}
                      onChange={(e) => setData((old: any) => ({
                        ...old,
                        delivery: selectDeliveryWorkflow(old.delivery, e.target.value),
                        review: { ...old.review, deliveryConfirmed: false },
                      }))}
                    >
                      <option value="bim-submittal">
                        {tt(
                          "BIM shop drawing / submittal",
                          "Plano de taller BIM / submittal",
                        )}
                      </option>
                      <option value="coordination-delivery">
                        {tt("Coordination delivery", "Entrega de coordinación")}
                      </option>
                      <option value="document-control">
                        {tt("Document control", "Control de documentos")}
                      </option>
                    </select>
                    <span className="ji-small">
                      {tt(
                        "BIMLog includes ready-to-use delivery methods. Company-managed configurations are optional and never required to start Intake.",
                        "BIMLog incluye métodos de entrega listos para usar. Las configuraciones administradas por la empresa son opcionales y nunca son necesarias para iniciar el Ingreso.",
                      )}
                    </span>
                  </label>
                </div>
              </section>
              <section className="ji-card" id="ji-team" hidden={active !== "team"}>
                <h2>5. {tt("Resource budget", "Presupuesto de recursos")}</h2>
                {data.team.projectLeaderUserId != null && <div className="ji-row"><p>{tt("The project leader from the saved setup is preserved. If that person is no longer available, leave the leader pending and choose one later in project administration.", "Se conserva el líder de la configuración guardada. Si ya no está disponible, déjelo pendiente y elíjalo después en la administración del proyecto.")}</p>{!isActivated && <button type="button" onClick={() => change("team", "projectLeaderUserId", null)}>{tt("Leave project leader pending", "Dejar líder del proyecto pendiente")}</button>}</div>}
                <GenericResourcePlan assignments={data.team.assignments} scopeItems={data.scopeItems} currency={data.identity.currency} budgetEnabled={capabilities.budget} canReleaseLegacyAssignment={!isActivated} tt={tt}
                  onChange={assignments => setData((old: any) => ({ ...old, team: { ...old.team, assignments }, review: { ...old.review, teamConfirmed: false } }))}/>
                <p className="ji-small">{tt("Unassigned scope hours remain pending for later staffing. They do not prevent activation.", "Las horas sin personal quedan pendientes para asignarlas después. No impiden la activación.")}</p>
              </section>
              <div hidden={active !== "team"}><EmailReadinessSection projectId={projectId} tt={tt} /></div>
              <section className="ji-card" id="ji-review" hidden={active !== "review"}>
                <h2>6. {stageLabel("review")}</h2>
                {isActivated && <p className="ji-small" role="note">{activeIntakeEditGuidance(canonicalReadOnly, language)}</p>}
                {guide && (
                  <div className="ji-guide">
                    {isActivated ? tt("This job is active. Review the saved setup here and open the job workspace to continue delivery. Saving setup changes does not approve or execute contracts.", "Este trabajo está activo. Revise aquí la configuración guardada y abra el espacio de trabajo para continuar la entrega. Guardar cambios de configuración no aprueba ni ejecuta contratos.") : tt(
                      "Save first, review each applicable statement, then activate. Core activation creates operational work items, delivery tasks, and resource assignments. With the complete Commercial package it creates one controlled draft per contract profile and its assigned Contract Items; it never approves or executes contracts.",
                      "Guarde primero, revise cada declaraci\u00f3n aplicable y luego active. La activaci\u00f3n b\u00e1sica crea partidas operativas, tareas de entrega y asignaciones de recursos. Con el paquete Comercial completo crea un borrador controlado por perfil de contrato y sus Partidas de Contrato asignadas; nunca aprueba ni ejecuta contratos.",
                    )}
                  </div>
                )}
                <IntakeCommercialReadiness capabilities={capabilities} errors={commercialLoadErrors} activated={isActivated} hasContracts={Boolean(intake.activatedContractId)} tt={tt} onRetry={() => void load()}/>
                {isActivated && <h3 className="ji-review-subheading">{activeIntakeConfirmationLabel(language)}</h3>}
                <div className="ji-grid">
                  {reviewItems.map(([field, label]) => (
                    <label className="ji-check" key={field}>
                      <input
                        type="checkbox"
                        checked={data.review[field]}
                        disabled={canonicalReadOnly}
                        onChange={(e) =>
                          change("review", field, e.target.checked)
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                {missingItems.length > 0 && (
                  <div className="ji-missing">
                    <strong>{tt("Still required", "Aún falta")}</strong>
                    <ul>
                      {missingItems.map(
                        (item: { key: string; label: string }) => (
                          <li key={item.key}><button type="button" onClick={() => openBlocker(item.key)}>{item.label}</button></li>
                        ),
                      )}
                    </ul>
                  </div>
                )}
                <div className="ji-activation" aria-label={tt("Resulting job structure", "Estructura resultante del trabajo")}>
                  <strong>{activationStructure.mode === "created" ? tt("What activation created", "Lo que creó la activación") : tt("What activation will create", "Lo que creará la activación")}</strong>
                  <div className="ji-activation-grid">
                    <div className="ji-stat"><strong>{activationStructure.workItems}</strong><div>{tt("Work items", "Partidas")}</div></div>
                    <div className="ji-stat"><strong>{activationStructure.tasks}</strong><div>{tt("Delivery tasks", "Tareas de entrega")}</div></div>
                    {activationStructure.mode === "preview" && <div className="ji-stat"><strong>{activationStructure.genericResourceDemands}</strong><div>{tt("Generic resource demands", "Demandas de recursos genéricos")}</div></div>}
                    <div className="ji-stat"><strong>{activationStructure.namedAssignments}</strong><div>{tt("Named assignments", "Asignaciones nominales")}</div></div>
                    {activationStructure.mode === "preview" && <div className="ji-stat"><strong>{activationStructure.unassignedHours}</strong><div>{tt("Hours pending future staffing", "Horas pendientes de personal futuro")}</div></div>}
                    {activationStructure.contractDrafts > 0 && <div className="ji-stat"><strong>{activationStructure.contractDrafts}</strong><div>{tt("Controlled contract drafts", "Borradores contractuales controlados")}</div></div>}
                  </div>
                  <p className="ji-small">{activationStructure.mode === "created" ? tt("This is the verified structure already created for the active job. Continue changes to delivery and staffing in Job Operations.", "Esta es la estructura verificada ya creada para el trabajo activo. Continúe los cambios de entrega y personal en Operaciones del Trabajo.") : tt("Future staffing remains pending and does not block activation. Named people can be assigned later in Job Operations.", "El personal futuro queda pendiente y no bloquea la activación. Las personas se pueden asignar después en Operaciones del Trabajo.")}</p>
                  {activationStructure.mode === "created" && <nav className="ji-actions" aria-label={tt("Continue active work", "Continuar trabajo activo")}>
                    {activeNextActions.map(action => <Link key={action.key} className="ji-navigation-link" href={action.href}>{tt(action.en, action.es)}</Link>)}
                  </nav>}
                </div>
                <div className="ji-actions">
                  {isActivated && !canEnrich ? <Link className="ji-navigation-link ji-primary-link" href={activeChangeDestinations.operations}><Zap size={15} /> {tt("Open job workspace", "Abrir espacio de trabajo")}</Link> : <button
                    className="primary"
                    disabled={
                      busy ||
                      !completion.ready ||
                      !reviewItems.every(([field]) => data.review[field]) ||
                      !activationReceiptCurrent
                    }
                    onClick={activate}
                  >
                    <Zap size={15} />{" "}
                    {isActivated
                      ? tt("Add Commercial records to active job", "Agregar registros Comerciales al trabajo activo")
                      : tt(
                          "Activate operational job",
                          "Activar trabajo operativo",
                        )}
                  </button>}
                </div>
                {isActivated && canEnrich && <p className="ji-small" role="note">{tt(
                  "This adds controlled Commercial drafts from the saved contract profiles. It does not duplicate work items, tasks, staffing, or activation.",
                  "Esto agrega borradores Comerciales controlados desde los perfiles contractuales guardados. No duplica partidas, tareas, personal ni la activación.",
                )}</p>}
              </section>
              </fieldset>
              <div className="ji-footer">
                <span>
                  <strong>{draftMatchesSaved ? completion.percent + "%" : tt("Updating…", "Actualizando…")}</strong> ·{" "}
                  {isActivated ? readinessLabel : firstMissing || readinessLabel} ·{" "}
                  <span
                    className={`ji-save-state ${saveState}`}
                    role="status"
                    aria-live="polite"
                  >
                    {tt(saveConfidence.en, saveConfidence.es)}
                  </span>
                </span>
                {canonicalReadOnly ? <Link className="ji-navigation-link ji-primary-link" href={activeChangeDestinations.operations}>{tt("Open job workspace", "Abrir espacio de trabajo")}</Link> : <button
                  className="primary"
                  disabled={
                    busy ||
                    saveState === "saving" ||
                    (isActivated && !canEnrich)
                  }
                  onClick={save}
                >
                  <Save size={15} /> {saveConfidence.canRetry ? tt("Retry save", "Reintentar guardado") : tt("Save now", "Guardar ahora")}
                </button>}
              </div>
            </div>
          </div>
        </fieldset>
        </div>
      </main>
    </FinancialProjectShell>
  );
}
