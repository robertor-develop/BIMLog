import { readInventory } from "./inventory-pages";
import {
  LENS_NEXT_STATUSES,
  type LensNextStatus,
} from "./lens-next-types.ts";
import {
  adaptLensNextHistoryResponse,
  adaptLensNextPullResponse,
  assertLensNextImmutableIdentity,
  assertLensNextProjectId,
  createLensNextOpenWorkingViewRequest,
} from "./lens-next-model.ts";
import type {
  LensNextBridgeProjectContext,
  LensNextHistory,
  LensNextImmutableIssueIdentity,
  LensNextIssue,
  LensNextLocalInventory,
  LensNextLocalCapture,
  LensNextLocalUploadReceipt,
  LensNextLocalViewpoint,
  LensNextCreateDraft,
  LensNextCreateReceipt,
  LensNextLayoutItem,
  LensNextLayoutReceipt,
  LensNextKnowledgeContext,
  LensNextResolutionDraft,
  LensNextResolutionRecord,
  LensNextResolutionEvidence,
  LensNextLessonProposal,
  LensNextLinksResult,
  LensNextAttachmentsResult,
  LensNextLinkedItemType,
  LensNextModelBindingResolution,
  LensNextOpenWorkingViewResult,
  LensNextPublishAction,
  LensNextPublishResult,
  LensNextIssueResponseDraft,
  LensNextIssueResponseReceipt,
  LensNextIssueResponseReviewDraft,
  LensNextIssueResponseReviewReceipt,
  LensNextXmlExportOperationResult,
} from "./lens-next-types.ts";

export const LENS_NEXT_BRIDGE_MIN_PORT = 8766;
export const LENS_NEXT_BRIDGE_MAX_PORT = 8865;

export function validateLensNextBridgeOrigin(value: string): string {
  let uri: URL;
  try { uri = new URL(value); } catch { throw new Error("Lens Next bridge origin is invalid"); }
  const port = Number(uri.port);
  if (uri.protocol !== "http:" || uri.hostname !== "127.0.0.1" ||
      !Number.isInteger(port) || port < LENS_NEXT_BRIDGE_MIN_PORT || port > LENS_NEXT_BRIDGE_MAX_PORT ||
      uri.username || uri.password || uri.pathname !== "/" || uri.search || uri.hash) {
    throw new Error("Lens Next bridge origin must be an approved 127.0.0.1 port");
  }
  return `http://127.0.0.1:${port}`;
}

export function lensNextBridgeOriginFromSearch(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const value = params.get("bridgeOrigin");
  if (!value) throw new Error("Lens Next bridge origin is required for Navisworks launch");
  return validateLensNextBridgeOrigin(value);
}

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function requiredToken(value: string, label: string): string {
  const token = value.trim();
  if (!token) throw new Error(`${label} is required`);
  return token;
}

function normalizeApiBase(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  if (!base) throw new Error("API base URL is required");
  return base;
}

export type LensNextClientDiagnosticCode =
  | "BRIDGE_RESPONSE_JSON_INVALID"
  | "BRIDGE_PROBE_FAILED"
  | "BRIDGE_SESSION_RENEWAL_REQUIRED";
export type LensNextClientDiagnosticReporter = (code: LensNextClientDiagnosticCode) => void;

const defaultLensNextClientDiagnosticReporter: LensNextClientDiagnosticReporter = (code) => {
  console.warn(`[BIMLogLensNext] ${code}`);
};

export class LensNextHttpError extends Error {constructor(message:string,public readonly status:number){super(message);this.name="LensNextHttpError";}}
async function jsonBody(
  response: Response,
  label: string,
  reporter: LensNextClientDiagnosticReporter = defaultLensNextClientDiagnosticReporter,
): Promise<unknown> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    reporter("BRIDGE_RESPONSE_JSON_INVALID");
  }
  if (!response.ok) {
    const detail =
      body && typeof body === "object" && "message" in body
        ? String((body as { message: unknown }).message)
        : "";
    const diagnostics = body && typeof body === "object" && "digestDiagnostics" in body
      ? (body as { digestDiagnostics?: { localDigest?: unknown; serverDigest?: unknown; firstMismatch?: { field?: unknown } | null } }).digestDiagnostics
      : null;
    const digestDetail = diagnostics
      ? ` [local=${String(diagnostics.localDigest ?? "missing").slice(0, 12)} server=${String(diagnostics.serverDigest ?? "missing").slice(0, 12)} first=${String(diagnostics.firstMismatch?.field ?? "undetermined")}]`
      : "";
    throw new LensNextHttpError(
      `${label} failed (${response.status})${detail ? `: ${detail}` : ""}${digestDetail}`,response.status,
    );
  }
  return body;
}

export interface LensNextApiClientOptions {
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: FetchLike;
}

export type LensNextIssueViewpoint = Readonly<{
  id: string;
  issueId: number;
  projectId: number;
  modelFingerprint: string | null;
  name: string;
  viewpointType: "coordination" | "detail" | "context" | "verification";
  displayOrder: number;
  isPrimary: boolean;
  lifecycleStatus: "active" | "archived";
  navisworksGuid: string | null;
  screenshotUrl: string | null;
  visualStateDigest: string | null;
  capturedAt: string;
}>;

export interface LensNextApiClient {
  resolveModelBinding(modelBindingKey: string, modelDisplayName: string | null, managedProjectId: number | null, explicitProjectId?: number | null, signal?: AbortSignal): Promise<LensNextModelBindingResolution>;
  loadIssues(projectId: number, signal?: AbortSignal): Promise<LensNextIssue[]>;
  loadReferenceData(projectId: number, signal?: AbortSignal): Promise<LensNextReferenceData>;
  registerProjectCompany(projectId: number, companyName: string, signal?: AbortSignal): Promise<{ id: number; name: string; reused: boolean; directoryEntryReused: boolean }>;
  editIssueFields(issue: LensNextIssue, fields: LensNextCreateDraft, reason: string, signal?: AbortSignal): Promise<number>;
  loadIssueViewpoints(issue: LensNextIssue, signal?: AbortSignal): Promise<readonly LensNextIssueViewpoint[]>;
  addIssueViewpoint(issue: LensNextIssue, input: { name: string; viewpointType: LensNextIssueViewpoint["viewpointType"]; modelFingerprint: string; visualStateJson: string; visualStateDigest: string; reason: string; idempotencyKey: string }, signal?: AbortSignal): Promise<LensNextIssueViewpoint>;
  updateIssueViewpoint(issue: LensNextIssue, issueViewpointId: string, input: { action: "rename" | "reorder" | "make_primary" | "archive"; reason: string; name?: string; orderedIds?: readonly string[] }, signal?: AbortSignal): Promise<void>;
  loadIssueViewpointVisualState(issue: LensNextIssue, issueViewpointId: string, signal?: AbortSignal): Promise<{ visualStateJson: string; visualStateDigest: string; modelFingerprint: string }>;
  loadIssueViewpointHistory(issue: LensNextIssue, issueViewpointId: string, signal?: AbortSignal): Promise<readonly Record<string, unknown>[]>;
  loadHistory(
    identity: LensNextImmutableIssueIdentity,
    signal?: AbortSignal,
  ): Promise<LensNextHistory>;
  submitIssueResponse(issue: LensNextIssue, draft: LensNextIssueResponseDraft, signal?: AbortSignal): Promise<LensNextIssueResponseReceipt>;
  reviewIssueResponse(issue: LensNextIssue, draft: LensNextIssueResponseReviewDraft, signal?: AbortSignal): Promise<LensNextIssueResponseReviewReceipt>;
  publishAction(issue: LensNextIssue, action: LensNextPublishAction, reason: string, idempotencyKey: string, modelFingerprint?: string | null, signal?: AbortSignal): Promise<LensNextPublishResult>;
  saveVisualState(issue: LensNextIssue, visualStateJson: string, visualStateDigest: string, confirmationReason: string, signal?: AbortSignal): Promise<void>;
  loadVisualState(issue: LensNextIssue, modelFingerprint?: string | null, signal?: AbortSignal): Promise<{ visualStateJson: string; visualStateDigest: string }>;
  uploadLocalViewpoint(localViewpoint: LensNextLocalViewpoint, modelFingerprint: string, visualState: Record<string, unknown>, confirmationReason: string, signal?: AbortSignal): Promise<LensNextLocalUploadReceipt>;
  createIssue(projectId: number, viewpointId: string, modelFingerprint: string, visualState: Record<string, unknown>, issue: LensNextCreateDraft, confirmationReason: string, signal?: AbortSignal): Promise<LensNextCreateReceipt>;
  confirmCreatedLocalViewpoint(projectId: number, receipt: LensNextCreateReceipt, navisworksGuid: string, confirmationReason: string, signal?: AbortSignal): Promise<void>;
  loadLinkedItems(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal): Promise<LensNextLinksResult>;
  linkBimlogItem(identity: LensNextImmutableIssueIdentity, targetType: LensNextLinkedItemType, targetId: number, signal?: AbortSignal): Promise<LensNextLinksResult>;
  removeLinkedItem(identity: LensNextImmutableIssueIdentity, linkId: number, signal?: AbortSignal): Promise<LensNextLinksResult>;
  loadReferenceAttachments(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal): Promise<LensNextAttachmentsResult>;
  uploadReferenceAttachment(identity: LensNextImmutableIssueIdentity, file: File, signal?: AbortSignal): Promise<LensNextAttachmentsResult>;
  removeReferenceAttachment(identity: LensNextImmutableIssueIdentity, attachmentId: number, signal?: AbortSignal): Promise<LensNextAttachmentsResult>;
  downloadReferenceAttachment(attachment: LensNextAttachmentsResult["attachments"][number], signal?: AbortSignal): Promise<Blob>;
  loadKnowledgeContext(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal): Promise<LensNextKnowledgeContext>;
  classifyKnowledgeContext(identity: LensNextImmutableIssueIdentity, conflictTypeRevisionId: string | null, expectedConflictTypeRevisionId: string | null, signal?: AbortSignal): Promise<LensNextKnowledgeContext>;
  loadResolutionRecord(identity: LensNextImmutableIssueIdentity, signal?:AbortSignal):Promise<LensNextResolutionRecord|null>;
  saveResolutionRecord(identity: LensNextImmutableIssueIdentity, draft:LensNextResolutionDraft, signal?:AbortSignal):Promise<LensNextResolutionRecord>;
  transitionResolutionRecord(identity:LensNextImmutableIssueIdentity,action:"verify"|"reopen",expectedRevision:number,reason?:string|null,signal?:AbortSignal):Promise<LensNextResolutionRecord>;
  loadResolutionEvidence(identity:LensNextImmutableIssueIdentity,signal?:AbortSignal):Promise<readonly LensNextResolutionEvidence[]>;
  addResolutionEvidence(identity:LensNextImmutableIssueIdentity,resolutionRevisionId:string,fileId:number,evidenceRole:"before"|"after"|"supporting",signal?:AbortSignal):Promise<readonly LensNextResolutionEvidence[]>;
  loadLessonProposal(identity:LensNextImmutableIssueIdentity,signal?:AbortSignal):Promise<LensNextLessonProposal|null>;
  proposeLesson(identity:LensNextImmutableIssueIdentity,lesson:string,organizationalApplicability:string,signal?:AbortSignal):Promise<LensNextLessonProposal>;
}

export type LensNextResponsibleCompanyOption = {
  id: number | null;
  label: string;
  historicalLabel: string;
  active: boolean;
  projectAuthorized: boolean;
  assignable: boolean;
  source: "project_directory" | "project_member" | "naming_convention" | "historical_issue";
  unavailabilityReason: "inactive" | "not_project_authorized" | "historical_only" | null;
};

export type LensNextReferenceData = {
  projectId: number;
  contractVersion: "lens-issue-catalog.v1";
  generatedAt: string;
  expiresAt: string;
  floors: string[];
  responsibleCompanies: string[];
  responsibleCompanyOptions: LensNextResponsibleCompanyOption[];
  customTrades: string[];
  missingValueGuidance: string;
};

export const LENS_NEXT_CATALOG_TTL_MS = 5 * 60 * 1000;

export function createLensNextApiClient(
  options: LensNextApiClientOptions,
): LensNextApiClient {
  const token = requiredToken(options.token, "authenticated BIMLog token");
  const base = normalizeApiBase(options.apiBaseUrl ?? "/api/v1");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const get = async (path: string, signal?: AbortSignal): Promise<unknown> => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      signal,
    });
    return jsonBody(response, "BIMLog read");
  };
  const inventory = (projectId: number, signal?: AbortSignal) =>
    readInventory(projectId, suffix => get(`/projects/${projectId}/clash-reports/lens-pull${suffix}`, signal));
  const post = async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "POST", credentials: "same-origin",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body), signal,
    });
    return jsonBody(response, "BIMLog controlled publish");
  };
  const patch = async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "PATCH", credentials: "same-origin",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body), signal,
    });
    return jsonBody(response, "BIMLog governed Issue edit");
  };
  const remove = async (path: string, signal?: AbortSignal): Promise<unknown> => {
    const response = await fetchImpl(`${base}${path}`, { method: "DELETE", credentials: "same-origin", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, signal });
    return jsonBody(response, "BIMLog controlled removal");
  };
  const adaptLinks = (raw: unknown): LensNextLinksResult => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).success !== true) throw new Error("BIMLog linked-items response is invalid");
    const body = raw as Record<string, unknown>;
    const adapt = (value: unknown, linked: boolean) => {
      if (!Array.isArray(value)) throw new Error("BIMLog linked-items response is invalid");
      return value.map(entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("BIMLog linked-items response is invalid");
        const item = entry as Record<string, unknown>, type = String(item.type ?? ""), authoritativeId = Number(item.authoritativeId), linkId = linked ? Number(item.linkId) : undefined;
        if (!(["rfi", "submittal"] as string[]).includes(type) || !Number.isSafeInteger(authoritativeId) || authoritativeId <= 0 || (linked && (!Number.isSafeInteger(linkId) || linkId! <= 0))) throw new Error("BIMLog linked-items response is invalid");
        return Object.freeze({ ...(linked ? { linkId } : {}), type, authoritativeId, displayId: String(item.displayId ?? ""), title: String(item.title ?? "") });
      });
    };
    return Object.freeze({ links: adapt(body.links, true) as LensNextLinksResult["links"], eligible: adapt(body.eligible, false) as LensNextLinksResult["eligible"] });
  };
  const adaptAttachments = (raw: unknown): LensNextAttachmentsResult => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).success !== true || !Array.isArray((raw as Record<string, unknown>).attachments)) throw new Error("BIMLog reference-attachments response is invalid");
    const attachments = ((raw as Record<string, unknown>).attachments as unknown[]).map(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("BIMLog reference-attachments response is invalid");
      const item = value as Record<string, unknown>, linkId = Number(item.linkId), fileId = Number(item.fileId), fileSize = Number(item.fileSize), mimeType = String(item.mimeType);
      if (![linkId, fileId].every(id => Number.isSafeInteger(id) && id > 0) || !Number.isSafeInteger(fileSize) || fileSize < 0 || !["application/pdf", "image/png", "image/jpeg"].includes(mimeType)) throw new Error("BIMLog reference-attachments response is invalid");
      return Object.freeze({ linkId, fileId, fileName: String(item.fileName ?? ""), fileSize, mimeType: mimeType as "application/pdf" | "image/png" | "image/jpeg", createdAt: String(item.createdAt ?? ""), downloadUrl: String(item.downloadUrl ?? "") });
    });
    return Object.freeze({ attachments });
  };
  const adaptResolutionRevision=(value:unknown)=>{
    if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Resolution Record response is invalid");
    const item=value as Record<string,unknown>,revision=Number(item.revision),status=String(item.status);
    if(!Number.isSafeInteger(revision)||revision<1||!["draft","completed","verified"].includes(status)||!String(item.id??""))throw new Error("Resolution Record response is invalid");
    return {id:String(item.id),revision,status:status as "draft"|"completed"|"verified",methodRevisionId:item.method_revision_id==null?null:String(item.method_revision_id),actualResolution:item.actual_resolution==null?null:String(item.actual_resolution),disciplineChanged:item.discipline_changed==null?null:String(item.discipline_changed),responsibleTrade:item.responsible_trade==null?null:String(item.responsible_trade),rfiRequired:item.rfi_required===true,rfiReference:item.rfi_reference==null?null:String(item.rfi_reference),drawingSubmittalReference:item.drawing_submittal_reference==null?null:String(item.drawing_submittal_reference),resolvedById:item.resolved_by_id==null?null:Number(item.resolved_by_id),resolutionDate:item.resolution_date==null?null:String(item.resolution_date),verifiedById:item.verified_by_id==null?null:Number(item.verified_by_id),verificationDate:item.verification_date==null?null:String(item.verification_date),reopenReason:item.reopen_reason==null?null:String(item.reopen_reason),createdAt:item.revision_created_at==null?(item.created_at==null?null:String(item.created_at)):String(item.revision_created_at)};
  };
  const adaptResolutionRecord=(value:unknown):LensNextResolutionRecord|null=>{
    if(value==null)return null;if(typeof value!=="object"||Array.isArray(value))throw new Error("Resolution Record response is invalid");
    const item=value as Record<string,unknown>,current=adaptResolutionRevision(item),history=Array.isArray(item.history)?item.history.map(adaptResolutionRevision):[];
    return Object.freeze({...current,recordId:String(item.id),projectCaseId:String(item.project_case_id),history:Object.freeze(history)});
  };
  const adaptResolutionEvidence=(raw:unknown):readonly LensNextResolutionEvidence[]=>{if(!raw||typeof raw!=="object"||Array.isArray(raw)||!Array.isArray((raw as Record<string,unknown>).items))throw new Error("Resolution evidence response is invalid");return Object.freeze(((raw as Record<string,unknown>).items as unknown[]).map(value=>{if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Resolution evidence response is invalid");const item=value as Record<string,unknown>,fileId=Number(item.file_id),role=String(item.evidence_role);if(!Number.isSafeInteger(fileId)||fileId<1||!["before","after","supporting"].includes(role))throw new Error("Resolution evidence response is invalid");return Object.freeze({id:String(item.id),revisionId:String(item.revision_id),evidenceRole:role as "before"|"after"|"supporting",fileId,fileName:String(item.file_name),fileType:String(item.file_type),fileSize:Number(item.file_size),metadata:typeof item.metadata==="object"&&item.metadata!==null&&!Array.isArray(item.metadata)?item.metadata as Record<string,unknown>:{},modelViewReference:typeof item.model_view_reference==="object"&&item.model_view_reference!==null&&!Array.isArray(item.model_view_reference)?item.model_view_reference as Record<string,unknown>:{},addedAt:String(item.added_at)});}));};
  const adaptLessonProposal=(value:unknown):LensNextLessonProposal|null=>{if(value==null)return null;if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Lesson proposal response is invalid");const item=value as Record<string,unknown>,proposal=item.proposal;if(!proposal||typeof proposal!=="object"||Array.isArray(proposal))throw new Error("Lesson proposal response is invalid");const content=proposal as Record<string,unknown>,status=String(item.status);if(!item.id||!["proposed","under_review","approved","rejected","merged"].includes(status)||!String(content.lesson??"").trim()||!String(content.organizationalApplicability??"").trim())throw new Error("Lesson proposal response is invalid");return Object.freeze({id:String(item.id),status:status as LensNextLessonProposal["status"],lesson:String(content.lesson),organizationalApplicability:String(content.organizationalApplicability),evidenceCount:Number(item.evidence_count??0),proposedAt:item.proposed_at==null?null:String(item.proposed_at),reviewRationale:item.review_rationale==null?null:String(item.review_rationale)});};
  return Object.freeze({
    async resolveModelBinding(modelBindingKey: string, modelDisplayName: string | null, managedProjectId: number | null, explicitProjectId: number | null = null, signal?: AbortSignal) {
      const raw = await post("/lens-next/model-bindings/resolve", { modelBindingKey, modelDisplayName, managedProjectId, explicitProjectId }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog model binding response is invalid");
      const body = raw as Record<string, unknown>;
      const projectId = body.projectId == null ? null : Number(body.projectId);
      const source = String(body.source ?? "") as LensNextModelBindingResolution["source"];
      const requiresSelection = source === "explicit_user_selection_required";
      if ((requiresSelection ? projectId !== null : projectId === null || !Number.isSafeInteger(projectId) || projectId <= 0) || String(body.modelBindingKey ?? "") !== modelBindingKey || !["existing_registry", "managed_metadata", "explicit_user_selection", "explicit_user_selection_required"].includes(source)) throw new Error("BIMLog model binding response is invalid");
      return Object.freeze({ projectId, modelBindingKey, source });
    },
    async loadIssues(projectId: number, signal?: AbortSignal) {
      const exactProjectId = assertLensNextProjectId(projectId);
      const body = await inventory(exactProjectId, signal);
      const captures = new Set(body.viewpoints.filter(row => row.hasCapture).map(row => row.id));
      return adaptLensNextPullResponse(body, exactProjectId).map(issue => {
        const id = issue.identity.serverId;
        if (!captures.has(id)) return issue;
        const version = issue.mutationVersion;
        const path = `/projects/${exactProjectId}/clash-reports/lens-capture/${id}?version=${version}`;
        return Object.freeze({ ...issue, screenshotUrl: path, async loadCapture(abort: AbortSignal) {
          const image = await get(path, abort) as Record<string, unknown>;
          if (image.id !== id || image.projectId !== exactProjectId || image.version !== version ||
              typeof image.screenshotUrl !== "string" || !/^(data:image\/(png|jpeg|webp|gif);base64,|https?:\/\/|\/(?!\/))/i.test(image.screenshotUrl))
            throw Error("Invalid Lens capture");
          return image.screenshotUrl;
        } });
      });
    },
    async loadReferenceData(projectId: number, signal?: AbortSignal) {
      const exactProjectId = assertLensNextProjectId(projectId);
      const [levelsRaw, directoryRaw] = await Promise.all([
        get(`/projects/${exactProjectId}/levels`, signal),
        get(`/projects/${exactProjectId}/clash-reports/lens-viewpoints/responsible-companies`, signal),
      ]);
      const levelsBody = levelsRaw && typeof levelsRaw === "object" && !Array.isArray(levelsRaw)
        ? levelsRaw as Record<string, unknown>
        : null;
      const floors = Array.isArray(levelsBody?.levels)
        ? levelsBody.levels.map(value => String(value).trim()).filter(Boolean)
        : [];
      const directoryBody = directoryRaw && typeof directoryRaw === "object" && !Array.isArray(directoryRaw)
        ? directoryRaw as Record<string, unknown> : null;
      if (directoryBody?.contractVersion !== "lens-issue-catalog.v1" || Number(directoryBody.projectId) !== exactProjectId) {
        throw new Error("BIMLog governed catalog contract is unavailable; existing values remain visible but new assignments are disabled.");
      }
      const customTrades = Array.isArray(directoryBody?.trades)
        ? directoryBody.trades.filter((value): value is string => typeof value === "string")
            .map(value => value.trim()).filter(Boolean)
        : [];
      const companyOptions: LensNextResponsibleCompanyOption[] = Array.isArray(directoryBody.companyOptions)
        ? directoryBody.companyOptions.flatMap(value => {
            if (!value || typeof value !== "object" || Array.isArray(value)) return [];
            const item = value as Record<string, unknown>;
            const label = String(item.label ?? "").trim();
            const source = String(item.source ?? "") as LensNextResponsibleCompanyOption["source"];
            const reason = item.unavailabilityReason == null ? null : String(item.unavailabilityReason) as LensNextResponsibleCompanyOption["unavailabilityReason"];
            if (!label || !["project_directory", "project_member", "naming_convention", "historical_issue"].includes(source)) return [];
            if (reason !== null && !["inactive", "not_project_authorized", "historical_only"].includes(reason)) return [];
            const id = item.id == null ? null : Number(item.id);
            if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) return [];
            return [{ id, label, historicalLabel: String(item.historicalLabel ?? label), active: item.active === true,
              projectAuthorized: item.projectAuthorized === true, assignable: item.assignable === true, source, unavailabilityReason: reason }];
          })
        : [];
      const responsibleCompanies = companyOptions.filter(option => option.assignable).map(option => option.label);
      const generatedAt = String(directoryBody.generatedAt ?? "");
      const generatedTime = Date.parse(generatedAt);
      if (!Number.isFinite(generatedTime)) throw new Error("BIMLog governed catalog timestamp is invalid");
      return Object.freeze({
        projectId: exactProjectId,
        contractVersion: "lens-issue-catalog.v1" as const,
        generatedAt,
        expiresAt: new Date(generatedTime + LENS_NEXT_CATALOG_TTL_MS).toISOString(),
        floors: [...new Set(floors)].sort(),
        responsibleCompanies: [...new Set(responsibleCompanies)].sort(),
        responsibleCompanyOptions: companyOptions,
        customTrades: [...new Set(customTrades)].sort(),
        missingValueGuidance: String(directoryBody.missingValueGuidance ?? ""),
      });
    },
    async registerProjectCompany(projectId: number, companyName: string, signal?: AbortSignal) {
      const exactProjectId = assertLensNextProjectId(projectId);
      const exactName = companyName.trim().replace(/\s+/g, " ");
      if (exactName.length < 2 || exactName.length > 160) throw new Error("Company name must contain 2 to 160 characters.");
      const raw = await post(`/projects/${exactProjectId}/directory/companies`, {
        company_name: exactName,
        source_application: "Lens Next",
      }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog project company receipt is invalid");
      const body = raw as Record<string, unknown>;
      const id = Number(body.id);
      const name = String(body.name ?? "").trim();
      if (!Number.isSafeInteger(id) || id <= 0 || !name) throw new Error("BIMLog project company receipt is invalid");
      return Object.freeze({ id, name, reused: body.reused === true, directoryEntryReused: body.directoryEntryReused === true });
    },
    async editIssueFields(issue: LensNextIssue, fields: LensNextCreateDraft, reason: string, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await patch(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/fields`, {
        contractVersion: "lens-issue-edit.v1", mutationVersion: issue.mutationVersion, reason,
        fields: { trade: fields.trade, floor: fields.floor, responsibleCompany: fields.responsibleCompany,
          reportType: fields.reportType, priority: fields.priority, status: fields.status,
          instruction: fields.note, openItems: fields.openItems },
      }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).success !== true
        || (raw as Record<string, unknown>).contractVersion !== "lens-issue-edit.v1") throw new Error("BIMLog governed Issue edit receipt is invalid");
      const edited = (raw as Record<string, unknown>).issue as Record<string, unknown> | undefined;
      const mutationVersion = Number(edited?.mutationVersion);
      if (!Number.isSafeInteger(mutationVersion) || mutationVersion <= issue.mutationVersion) throw new Error("BIMLog governed Issue edit version did not advance");
      return mutationVersion;
    },
    async loadIssueViewpoints(issue: LensNextIssue, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await get(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/viewpoints`, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog Issue viewpoints response is invalid");
      const body = raw as Record<string, unknown>;
      if (body.success !== true || body.contractVersion !== "lens-issue-viewpoints.v1" || Number(body.issueId) !== identity.serverId || !Array.isArray(body.viewpoints)) throw new Error("BIMLog Issue viewpoints response is invalid");
      return Object.freeze(body.viewpoints.map(rawViewpoint => {
        const item = rawViewpoint as Record<string, unknown>;
        const viewpointType = String(item.viewpoint_type ?? item.viewpointType);
        const lifecycleStatus = String(item.lifecycle_status ?? item.lifecycleStatus);
        const id = String(item.id ?? "");
        if (!id || !["coordination", "detail", "context", "verification"].includes(viewpointType) || !["active", "archived"].includes(lifecycleStatus)) throw new Error("BIMLog Issue viewpoint item is invalid");
        if(Number(item.issue_id??item.issueId)!==identity.serverId||Number(item.project_id??item.projectId)!==identity.projectId)throw new Error("BIMLog Issue viewpoint identity mismatch");
        return Object.freeze({ id, issueId: Number(item.issue_id ?? item.issueId), projectId: Number(item.project_id ?? item.projectId), modelFingerprint: item.model_fingerprint == null && item.modelFingerprint == null ? null : String(item.model_fingerprint ?? item.modelFingerprint), name: String(item.name ?? ""), viewpointType: viewpointType as LensNextIssueViewpoint["viewpointType"], displayOrder: Number(item.display_order ?? item.displayOrder), isPrimary: item.is_primary === true || item.isPrimary === true, lifecycleStatus: lifecycleStatus as LensNextIssueViewpoint["lifecycleStatus"], navisworksGuid: item.navisworks_guid == null && item.navisworksGuid == null ? null : String(item.navisworks_guid ?? item.navisworksGuid), screenshotUrl: item.screenshot_url == null && item.screenshotUrl == null ? null : String(item.screenshot_url ?? item.screenshotUrl), visualStateDigest: item.visual_state_digest == null && item.visualStateDigest == null ? null : String(item.visual_state_digest ?? item.visualStateDigest), capturedAt: String(item.captured_at ?? item.capturedAt ?? "") });
      }));
    },
    async addIssueViewpoint(issue: LensNextIssue, input: { name: string; viewpointType: LensNextIssueViewpoint["viewpointType"]; modelFingerprint: string; visualStateJson: string; visualStateDigest: string; reason: string; idempotencyKey: string }, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await post(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/viewpoints`, { contractVersion: "lens-issue-viewpoints.v1", expectedMutationVersion: issue.mutationVersion, ...input }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).success !== true) throw new Error("BIMLog did not confirm the added Issue viewpoint");
      const item = (raw as Record<string, unknown>).viewpoint as Record<string, unknown> | undefined;
      if (!item || !String(item.id ?? "") || Number(item.issueId ?? identity.serverId) !== identity.serverId) throw new Error("BIMLog added Issue viewpoint receipt is invalid");
      return Object.freeze({ id: String(item.id), issueId: identity.serverId, projectId: identity.projectId, modelFingerprint: String(item.modelFingerprint ?? input.modelFingerprint), name: String(item.name ?? input.name), viewpointType: String(item.viewpointType ?? input.viewpointType) as LensNextIssueViewpoint["viewpointType"], displayOrder: Number(item.displayOrder), isPrimary: item.isPrimary === true, lifecycleStatus: String(item.lifecycleStatus ?? "active") as LensNextIssueViewpoint["lifecycleStatus"], navisworksGuid: null, screenshotUrl: null, visualStateDigest: String(item.visualStateDigest ?? input.visualStateDigest), capturedAt: String(item.capturedAt ?? new Date().toISOString()) });
    },
    async updateIssueViewpoint(issue: LensNextIssue, issueViewpointId: string, input: { action: "rename" | "reorder" | "make_primary" | "archive"; reason: string; name?: string; orderedIds?: readonly string[] }, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await patch(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/viewpoints/${encodeURIComponent(issueViewpointId)}`, { contractVersion: "lens-issue-viewpoints.v1", ...input }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).success !== true) throw new Error("BIMLog did not confirm the Issue viewpoint update");
    },
    async loadIssueViewpointVisualState(issue: LensNextIssue, issueViewpointId: string, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await get(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/viewpoints/${encodeURIComponent(issueViewpointId)}/visual-state`, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog Issue viewpoint visual state is invalid");
      const body = raw as Record<string, unknown>, visualStateJson = String(body.visualStateJson ?? ""), visualStateDigest = String(body.visualStateDigest ?? "").toLowerCase(), modelFingerprint = String(body.modelFingerprint ?? "").toLowerCase();
      if (body.success !== true || !visualStateJson || !/^[0-9a-f]{64}$/.test(visualStateDigest) || !modelFingerprint) throw new Error("BIMLog Issue viewpoint visual state is incomplete");
      return Object.freeze({ visualStateJson, visualStateDigest, modelFingerprint });
    },
    async loadIssueViewpointHistory(issue: LensNextIssue, issueViewpointId: string, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await get(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/viewpoints/${encodeURIComponent(issueViewpointId)}/history`, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).contractVersion !== "lens-issue-viewpoint-history.v1" || !Array.isArray((raw as Record<string, unknown>).revisions)) throw new Error("BIMLog Issue viewpoint history is invalid");
      return Object.freeze((raw as { revisions: Record<string, unknown>[] }).revisions.map(item => Object.freeze({ ...item })));
    },
    async loadHistory(
      identity: LensNextImmutableIssueIdentity,
      signal?: AbortSignal,
    ) {
      const exactIdentity = assertLensNextImmutableIdentity(identity);
      const body = await get(
        `/projects/${exactIdentity.projectId}/clash-reports/lens-viewpoints/${exactIdentity.serverId}/history`,
        signal,
      );
      return adaptLensNextHistoryResponse(body, exactIdentity);
    },
    async submitIssueResponse(issue: LensNextIssue, draft: LensNextIssueResponseDraft, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await post(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/responses`, {
        contractVersion: "lens-issue-response.v1",
        clientRequestId: draft.clientRequestId,
        mutationVersion: issue.mutationVersion,
        outcome: draft.outcome,
        response: draft.response,
        recommendedCompany: draft.outcome === "recommend_reassignment" ? draft.recommendedCompany : null,
      }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog response receipt is invalid");
      const body = raw as Record<string, any>, responseId = Number(body.response?.id), mutationVersion = Number(body.issue?.mutationVersion);
      if (body.success !== true || !Number.isSafeInteger(responseId) || responseId <= 0 || body.issue?.serverId !== identity.serverId || body.issue?.status !== "under_review" || !Number.isSafeInteger(mutationVersion) || mutationVersion <= issue.mutationVersion)
        throw new Error("BIMLog response receipt is invalid");
      return Object.freeze({ replayed: body.replayed === true, responseId, status: "under_review" as const, mutationVersion });
    },
    async reviewIssueResponse(issue: LensNextIssue, draft: LensNextIssueResponseReviewDraft, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await post(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/responses/review`, {
        contractVersion: "lens-issue-response-review.v1",
        responseId: draft.responseId,
        mutationVersion: issue.mutationVersion,
        decision: draft.decision,
        reason: draft.reason,
        responsibleCompany: draft.decision === "reassign" ? draft.responsibleCompany : null,
      }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog response review receipt is invalid");
      const body = raw as Record<string, any>, responseId = Number(body.response?.id), mutationVersion = Number(body.issue?.mutationVersion), status = String(body.issue?.status);
      if (body.success !== true || responseId !== draft.responseId || body.issue?.serverId !== identity.serverId || !(LENS_NEXT_STATUSES as readonly string[]).includes(status) || status === "under_review" || !Number.isSafeInteger(mutationVersion) || mutationVersion <= issue.mutationVersion)
        throw new Error("BIMLog response review receipt is invalid");
      return Object.freeze({ responseId, status: status as LensNextStatus, responsibleCompany: body.issue?.responsibleCompany == null ? null : String(body.issue.responsibleCompany), mutationVersion });
    },
    async publishAction(issue: LensNextIssue, action: LensNextPublishAction, reason: string, idempotencyKey: string, modelFingerprint?: string | null, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const requestId = defaultRequestId();
      const raw = await post(`/projects/${identity.projectId}/clash-reports/lens-next/issues/${identity.serverId}/publish`, {
        contractVersion: "lens-next-publish.v1",
        requestId,
        idempotencyKey,
        identity: { ...identity, mutationVersion: issue.mutationVersion },
        action,
        reason: reason.trim(),
        modelFingerprint: modelFingerprint?.trim() || null,
      }, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Controlled publish receipt is invalid");
      const body = raw as Record<string, any>;
      if (body.success !== true || body.contractVersion !== "lens-next-publish.v1" || !body.receipt || !body.issue) throw new Error("Controlled publish receipt is invalid");
      return body as LensNextPublishResult;
    },
    async saveVisualState(issue: LensNextIssue, visualStateJson: string, visualStateDigest: string, confirmationReason: string, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const raw = await post(`/projects/${identity.projectId}/clash-reports/lens-viewpoints/${identity.serverId}/visual-state`, {
        identity, visualStateJson, visualStateDigest, confirmationReason,
      }, signal);
      if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).success !== true)
        throw new Error("BIMLog did not confirm visual-state persistence");
    },
    async loadVisualState(issue: LensNextIssue, modelFingerprint?: string | null, signal?: AbortSignal) {
      const identity = assertLensNextImmutableIdentity(issue.identity);
      const fingerprint = String(modelFingerprint ?? "").trim().toLowerCase();
      const query = fingerprint ? `?modelFingerprint=${encodeURIComponent(fingerprint)}` : "";
      const raw = await get(`/projects/${identity.projectId}/clash-reports/lens-viewpoints/${identity.serverId}/visual-state${query}`, signal);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BIMLog visual-state response is invalid");
      const body = raw as Record<string, unknown>;
      const echoedIdentity = assertLensNextImmutableIdentity(body.identity);
      if (!sameIdentity(identity, echoedIdentity)) throw new Error("BIMLog visual-state identity mismatch");
      const visualStateJson = String(body.visualStateJson ?? "");
      const visualStateDigest = String(body.visualStateDigest ?? "").toLowerCase();
      if (!visualStateJson || !/^[0-9a-f]{64}$/.test(visualStateDigest)) throw new Error("BIMLog visual-state package is incomplete");
      const identityReboundFromCapturePlaceholder = body.identityReboundFromCapturePlaceholder === true;
      const previousVisualStateDigest = String(body.previousVisualStateDigest ?? "").trim().toLowerCase();
      if (!issue.visualStateDigest || (visualStateDigest !== issue.visualStateDigest.toLowerCase() && (!identityReboundFromCapturePlaceholder || previousVisualStateDigest !== issue.visualStateDigest.toLowerCase()))) throw new Error("BIMLog visual-state digest changed after inventory refresh");
      let embeddedDigest = "";
      try {
        const visualState = JSON.parse(visualStateJson) as Record<string, unknown>;
        embeddedDigest = String(visualState.DigestSha256 ?? visualState.digestSha256 ?? "").toLowerCase();
      } catch {
        throw new Error("BIMLog visual-state JSON is invalid");
      }
      if (embeddedDigest !== visualStateDigest) throw new Error("BIMLog visual-state package digest is inconsistent");
      return Object.freeze({ visualStateJson, visualStateDigest });
    },
    async uploadLocalViewpoint(localViewpoint: LensNextLocalViewpoint, modelFingerprint: string, visualState: Record<string, unknown>, confirmationReason: string, signal?: AbortSignal) {
      if (!localViewpoint.exactManagedIdentity || localViewpoint.serverId !== null) throw new Error("Only an exact local-only managed viewpoint can be uploaded");
      let raw:unknown;
      try{raw = await post(`/projects/${assertLensNextProjectId(localViewpoint.projectId)}/clash-reports/lens-next/local-viewpoints/upload`, {
        contractVersion: "lens-next-local-upload.v1", confirmed: true, confirmationReason: confirmationReason.trim(),
        modelFingerprint, localViewpoint, visualState,
      }, signal);}catch(failure){
        if(signal?.aborted)throw failure;
        try{
          const projectId=assertLensNextProjectId(localViewpoint.projectId);
          const saved=adaptLensNextPullResponse(await inventory(projectId,signal),projectId).find(row=>row.identity.viewpointId===localViewpoint.viewpointId&&row.navisworksGuid?.toLowerCase()===localViewpoint.navisworksGuid.toLowerCase());
          if(saved?.visualStateAvailable&&/^[a-f0-9]{64}$/i.test(saved.visualStateDigest??"")&&saved.identity.lifecycleStatus==="active"){
            const packageRaw=await get(`/projects/${projectId}/clash-reports/lens-viewpoints/${saved.identity.serverId}/visual-state?modelFingerprint=${encodeURIComponent(modelFingerprint)}`,signal) as Record<string,unknown>;
            const captured=JSON.parse(String(packageRaw.visualStateJson??"")) as Record<string,unknown>;
            if(packageRaw.success===true&&sameIdentity(saved.identity,assertLensNextImmutableIdentity(packageRaw.identity))&&String(packageRaw.visualStateDigest??"").toLowerCase()===saved.visualStateDigest!.toLowerCase()&&String(captured.ModelFingerprint??captured.modelFingerprint??"").toLowerCase()===modelFingerprint.toLowerCase())return Object.freeze({serverId:saved.identity.serverId,viewpointId:localViewpoint.viewpointId,navisworksGuid:localViewpoint.navisworksGuid,visualStateDigest:saved.visualStateDigest!});
          }
        }catch(recoveryFailure){void recoveryFailure;}
        throw failure;
      }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Atomic local upload receipt is invalid");
      const body = raw as Record<string, any>, result = body.result as Record<string, unknown>;
      const receipt = { serverId: Number(result?.serverId), viewpointId: String(result?.viewpointId ?? ""), navisworksGuid: String(result?.navisworksGuid ?? ""), visualStateDigest: String(result?.visualStateDigest ?? "") };
      if (body.success !== true || body.created !== true || !Number.isSafeInteger(receipt.serverId) || receipt.serverId <= 0 || receipt.viewpointId !== localViewpoint.viewpointId || receipt.navisworksGuid.toLowerCase() !== localViewpoint.navisworksGuid.toLowerCase() || !/^[a-f0-9]{64}$/.test(receipt.visualStateDigest)) throw new Error("Atomic local upload receipt is invalid");
      return Object.freeze(receipt);
    },
    async createIssue(projectId: number, viewpointId: string, modelFingerprint: string, visualState: Record<string, unknown>, issue: LensNextCreateDraft, confirmationReason: string, signal?: AbortSignal) {
      let raw:unknown;
      try{raw = await post(`/projects/${assertLensNextProjectId(projectId)}/clash-reports/lens-next/issues/create`, {
        contractVersion: "lens-next-create.v1", confirmed: true, confirmationReason: confirmationReason.trim(), viewpointId, modelFingerprint, visualState, issue,
      }, signal);}catch(failure){
        if(signal?.aborted)throw failure;
        try{
          const saved=adaptLensNextPullResponse(await inventory(assertLensNextProjectId(projectId),signal),projectId).find(row=>row.identity.viewpointId===viewpointId);
          if(saved&&saved.identity.lifecycleStatus==="active"&&saved.identity.revisionNumber===1&&saved.visualStateAvailable&&/^[a-f0-9]{64}$/i.test(saved.visualStateDigest??"")&&saved.displayId&&saved.note===issue.note.trim()&&saved.trade===issue.trade.trim()&&saved.floor===issue.floor.trim()&&saved.reportType===issue.reportType.trim()&&saved.priority===issue.priority&&saved.status===issue.status&&(saved.responsibleCompany??"")===(issue.responsibleCompany??"").trim()&&(saved.openItems??"")===(issue.openItems??"").trim()){
            const packageRaw=await get(`/projects/${projectId}/clash-reports/lens-viewpoints/${saved.identity.serverId}/visual-state?modelFingerprint=${encodeURIComponent(modelFingerprint)}`,signal) as Record<string,unknown>;
            const captured=JSON.parse(String(packageRaw.visualStateJson??"")) as Record<string,unknown>;
            if(packageRaw.success!==true||!sameIdentity(saved.identity,assertLensNextImmutableIdentity(packageRaw.identity))||String(packageRaw.visualStateDigest??"").toLowerCase()!==saved.visualStateDigest!.toLowerCase()||String(captured.ModelFingerprint??captured.modelFingerprint??"").toLowerCase()!==modelFingerprint.toLowerCase())throw new Error("Saved creation recovery model identity mismatch");
            return Object.freeze({serverId:saved.identity.serverId,viewpointId,visualStateDigest:saved.visualStateDigest!,revisionNumber:1,lifecycleStatus:"active",displayId:saved.displayId,displayCode:saved.displayId}) as LensNextCreateReceipt;
          }
        }catch(recoveryFailure){void recoveryFailure;}
        throw failure;
      }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Atomic issue creation receipt is invalid");
      const body = raw as Record<string, any>, result = body.result as Record<string, unknown>;
      const receipt = { serverId: Number(result?.serverId), viewpointId: String(result?.viewpointId ?? ""), visualStateDigest: String(result?.visualStateDigest ?? ""), revisionNumber: Number(result?.revisionNumber), lifecycleStatus: String(result?.lifecycleStatus ?? ""), displayId: String(result?.displayId ?? ""), displayCode: String(result?.displayCode ?? "") };
      if (body.success !== true || body.created !== true || !Number.isSafeInteger(receipt.serverId) || receipt.serverId <= 0 || receipt.viewpointId !== viewpointId || !/^[a-f0-9]{64}$/.test(receipt.visualStateDigest) || receipt.revisionNumber !== 1 || receipt.lifecycleStatus !== "active" || !receipt.displayId || receipt.displayCode !== receipt.displayId) throw new Error("Atomic issue creation receipt is invalid");
      return Object.freeze(receipt) as LensNextCreateReceipt;
    },
    async confirmCreatedLocalViewpoint(projectId: number, receipt: LensNextCreateReceipt, navisworksGuid: string, confirmationReason: string, signal?: AbortSignal) {
      const raw = await post(`/projects/${assertLensNextProjectId(projectId)}/clash-reports/lens-next/issues/${receipt.serverId}/local-viewpoint`, { contractVersion: "lens-next-local-confirm.v1", viewpointId: receipt.viewpointId, navisworksGuid, visualStateDigest: receipt.visualStateDigest, confirmationReason: confirmationReason.trim() }, signal);
      if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).success !== true || String((raw as Record<string, unknown>).navisworksGuid ?? "").toLowerCase() !== navisworksGuid.toLowerCase()) throw new Error("BIMLog did not confirm the local Saved Viewpoint identity");
    },
    async loadLinkedItems(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity);
      return adaptLinks(await get(`/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/links`, signal));
    },
    async loadKnowledgeContext(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal) {
      const exact=assertLensNextImmutableIdentity(identity);
      const raw=await get(`/coordination-knowledge/lens-context/${exact.serverId}?projectId=${exact.projectId}`,signal);
      if(!raw||typeof raw!=="object"||Array.isArray(raw)) throw new Error("Coordination Knowledge response is invalid");
      const body=raw as Record<string,unknown>;
      if(!Array.isArray(body.availableConflictTypes)||!Array.isArray(body.classificationSuggestions)||!Array.isArray(body.rules)||!Array.isArray(body.methods)||!Array.isArray(body.previousCases)||typeof body.canClassify!=="boolean") throw new Error("Coordination Knowledge response is invalid");
      return body as unknown as LensNextKnowledgeContext;
    },
    async classifyKnowledgeContext(identity: LensNextImmutableIssueIdentity, conflictTypeRevisionId: string | null, expectedConflictTypeRevisionId: string | null, signal?: AbortSignal) {
      const exact=assertLensNextImmutableIdentity(identity);
      const response=await fetchImpl(`${base}/coordination-knowledge/lens-context/${exact.serverId}/classification?projectId=${exact.projectId}`,{method:"PUT",credentials:"same-origin",headers:{Accept:"application/json","Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({conflictTypeRevisionId,expectedConflictTypeRevisionId}),signal});
      const body=await jsonBody(response,"BIMLog classification");
      if(!body||typeof body!=="object"||Array.isArray(body)) throw new Error("Coordination Knowledge response is invalid");
      return body as unknown as LensNextKnowledgeContext;
    },
    async loadResolutionRecord(identity:LensNextImmutableIssueIdentity,signal?:AbortSignal){
      const exact=assertLensNextImmutableIdentity(identity),raw=await get(`/coordination-knowledge/lens-context/${exact.serverId}/resolution?projectId=${exact.projectId}`,signal);
      if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Resolution Record response is invalid");
      return adaptResolutionRecord((raw as Record<string,unknown>).item);
    },
    async saveResolutionRecord(identity:LensNextImmutableIssueIdentity,draft:LensNextResolutionDraft,signal?:AbortSignal){
      const exact=assertLensNextImmutableIdentity(identity);
      const response=await fetchImpl(`${base}/coordination-knowledge/lens-context/${exact.serverId}/resolution?projectId=${exact.projectId}`,{method:"PUT",credentials:"same-origin",headers:{Accept:"application/json","Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify(draft),signal});
      const raw=await jsonBody(response,"BIMLog resolution record");if(!raw||typeof raw!=="object"||Array.isArray(raw)||(raw as Record<string,unknown>).item==null)throw new Error("Resolution Record save receipt is invalid");
      const refreshed=await get(`/coordination-knowledge/lens-context/${exact.serverId}/resolution?projectId=${exact.projectId}`,signal),saved=refreshed&&typeof refreshed==="object"&&!Array.isArray(refreshed)?adaptResolutionRecord((refreshed as Record<string,unknown>).item):null;
      if(!saved)throw new Error("Resolution Record did not persist after save");return saved;
    },
    async transitionResolutionRecord(identity:LensNextImmutableIssueIdentity,action:"verify"|"reopen",expectedRevision:number,reason:string|null=null,signal?:AbortSignal){
      const exact=assertLensNextImmutableIdentity(identity);if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)throw new Error("A current Resolution Record revision is required");
      const response=await fetchImpl(`${base}/coordination-knowledge/lens-context/${exact.serverId}/resolution/${action}?projectId=${exact.projectId}`,{method:"POST",credentials:"same-origin",headers:{Accept:"application/json","Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({expectedRevision,reason}),signal});
      await jsonBody(response,action==="verify"?"BIMLog resolution verification":"BIMLog resolution reopening");
      const refreshed=await get(`/coordination-knowledge/lens-context/${exact.serverId}/resolution?projectId=${exact.projectId}`,signal),saved=refreshed&&typeof refreshed==="object"&&!Array.isArray(refreshed)?adaptResolutionRecord((refreshed as Record<string,unknown>).item):null;
      if(!saved)throw new Error("Resolution Record transition did not persist");return saved;
    },
    async loadResolutionEvidence(identity:LensNextImmutableIssueIdentity,signal?:AbortSignal){const exact=assertLensNextImmutableIdentity(identity);return adaptResolutionEvidence(await get(`/coordination-knowledge/lens-context/${exact.serverId}/resolution/evidence?projectId=${exact.projectId}`,signal));},
    async addResolutionEvidence(identity:LensNextImmutableIssueIdentity,resolutionRevisionId:string,fileId:number,evidenceRole:"before"|"after"|"supporting",signal?:AbortSignal){
      const exact=assertLensNextImmutableIdentity(identity);if(!resolutionRevisionId||!Number.isSafeInteger(fileId)||fileId<1)throw new Error("A saved resolution revision and project file are required");
      await post(`/coordination-knowledge/lens-context/${exact.serverId}/resolution/evidence?projectId=${exact.projectId}`,{resolutionRevisionId,fileId,evidenceRole,metadata:{source:"lens-next-resolution"},modelViewReference:{viewpointId:exact.viewpointId,revisionNumber:exact.revisionNumber}},signal);
      return adaptResolutionEvidence(await get(`/coordination-knowledge/lens-context/${exact.serverId}/resolution/evidence?projectId=${exact.projectId}`,signal));
    },
    async loadLessonProposal(identity:LensNextImmutableIssueIdentity,signal?:AbortSignal){const exact=assertLensNextImmutableIdentity(identity),raw=await get(`/coordination-knowledge/lens-context/${exact.serverId}/lesson-proposal?projectId=${exact.projectId}`,signal);if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Lesson proposal response is invalid");return adaptLessonProposal((raw as Record<string,unknown>).item);},
    async proposeLesson(identity:LensNextImmutableIssueIdentity,lesson:string,organizationalApplicability:string,signal?:AbortSignal){const exact=assertLensNextImmutableIdentity(identity),raw=await post(`/coordination-knowledge/lens-context/${exact.serverId}/lesson-proposal?projectId=${exact.projectId}`,{lesson,organizationalApplicability},signal);if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Lesson proposal receipt is invalid");const item=adaptLessonProposal((raw as Record<string,unknown>).item);if(!item)throw new Error("Lesson proposal did not persist");return item;},
    async linkBimlogItem(identity: LensNextImmutableIssueIdentity, targetType: LensNextLinkedItemType, targetId: number, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity);
      if (!["rfi", "submittal"].includes(targetType) || !Number.isSafeInteger(targetId) || targetId <= 0) throw new Error("A valid authoritative BIMLog item is required");
      return adaptLinks(await post(`/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/links`, { targetType, targetId }, signal));
    },
    async removeLinkedItem(identity: LensNextImmutableIssueIdentity, linkId: number, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity);
      if (!Number.isSafeInteger(linkId) || linkId <= 0) throw new Error("A valid BIMLog link is required");
      return adaptLinks(await remove(`/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/links/${linkId}`, signal));
    },
    async loadReferenceAttachments(identity: LensNextImmutableIssueIdentity, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity);
      return adaptAttachments(await get(`/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/attachments`, signal));
    },
    async uploadReferenceAttachment(identity: LensNextImmutableIssueIdentity, file: File, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity), form = new FormData(); form.append("file", file, file.name);
      const response = await fetchImpl(`${base}/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/attachments`, { method: "POST", credentials: "same-origin", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, body: form, signal });
      return adaptAttachments(await jsonBody(response, "BIMLog reference upload"));
    },
    async removeReferenceAttachment(identity: LensNextImmutableIssueIdentity, attachmentId: number, signal?: AbortSignal) {
      const exact = assertLensNextImmutableIdentity(identity);
      if (!Number.isSafeInteger(attachmentId) || attachmentId <= 0) throw new Error("Attachment identity is invalid");
      return adaptAttachments(await remove(`/projects/${exact.projectId}/clash-reports/lens-next/issues/${exact.serverId}/attachments/${attachmentId}`, signal));
    },
    async downloadReferenceAttachment(attachment: LensNextAttachmentsResult["attachments"][number], signal?: AbortSignal) {
      if (!attachment.downloadUrl.startsWith("/api/v1/projects/")) throw new Error("Attachment download path is invalid");
      const response = await fetchImpl(attachment.downloadUrl, { method: "GET", credentials: "same-origin", headers: { Authorization: `Bearer ${token}` }, signal });
      if (!response.ok) throw new Error(`BIMLog reference download failed (${response.status})`);
      return response.blob();
    },
  });
}


export interface LensNextBridgeBootstrapSession {
  protocolVersion: 1;
  source: "lens-next-native-host";
  token: string;
  sessionId: string;
  issuedAt: string;
  expiresAt: string;
}

export async function bootstrapLensNextBridgeSession(
  bridgeOriginOrFetch: string | FetchLike = "http://127.0.0.1:8766",
  fetchOrSignal?: FetchLike | AbortSignal,
  signalOverride?: AbortSignal,
): Promise<LensNextBridgeBootstrapSession> {
  const bridgeOrigin = typeof bridgeOriginOrFetch === "string"
    ? bridgeOriginOrFetch
    : "http://127.0.0.1:8766";
  const fetchImpl = typeof bridgeOriginOrFetch === "function"
    ? bridgeOriginOrFetch
    : typeof fetchOrSignal === "function"
      ? fetchOrSignal
      : globalThis.fetch.bind(globalThis);
  const signal = fetchOrSignal instanceof AbortSignal
    ? fetchOrSignal
    : signalOverride;
  const origin = validateLensNextBridgeOrigin(bridgeOrigin);
  const response = await fetchImpl(`${origin}/v1/session`, {
    method: "GET",
    mode: "cors",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });
  const raw = await jsonBody(response, "Lens Next bridge session");
  const payload = bridgePayload(raw, "session");
  const protocolVersion = Number(payload.protocolVersion);
  const source = String(payload.source ?? "");
  const token = String(payload.token ?? "").trim();
  const sessionId = String(payload.sessionId ?? "").trim();
  const issuedAt = String(payload.issuedAt ?? "").trim();
  const expiresAt = String(payload.expiresAt ?? "").trim();
  if (
    protocolVersion !== 1 ||
    source !== "lens-next-native-host" ||
    !/^[A-Za-z0-9._~-]{32,512}$/.test(token) ||
    !sessionId ||
    !Number.isFinite(Date.parse(issuedAt)) ||
    !Number.isFinite(Date.parse(expiresAt))
  ) {
    throw new Error("Lens Next bridge session response is invalid");
  }
  return Object.freeze({
    protocolVersion: 1,
    source: "lens-next-native-host" as const,
    token,
    sessionId,
    issuedAt,
    expiresAt,
  });
}

export interface LensNextBridgeClientOptions {
  sessionToken: string;
  bridgeOrigin?: string;
  fetchImpl?: FetchLike;
  requestIdFactory?: () => string;
  diagnosticReporter?: LensNextClientDiagnosticReporter;
}

export interface LensNextBridgeClient {
  probe(signal?: AbortSignal): Promise<boolean>;
  loadProjectContext(
    signal?: AbortSignal,
  ): Promise<LensNextBridgeProjectContext>;
  loadLocalInventory(signal?: AbortSignal): Promise<LensNextLocalInventory>;
  bindProject(projectId: number, bindingSource: "platform-binding" | "explicit-user-selection", signal?: AbortSignal): Promise<LensNextBridgeProjectContext>;
  openWorkingView(
    issue: LensNextIssue,
    context: LensNextBridgeProjectContext,
    signal?: AbortSignal,
  ): Promise<LensNextOpenWorkingViewResult>;
  applyPlatformWorkingView(
    issue: LensNextIssue,
    context: LensNextBridgeProjectContext,
    visualStateJson: string,
    visualStateDigest: string,
    signal?: AbortSignal,
    legacyModelContinuityConfirmed?: boolean,
  ): Promise<LensNextOpenWorkingViewResult>;
  captureCurrentVisualState(
    issue: LensNextIssue,
    context: LensNextBridgeProjectContext,
    signal?: AbortSignal,
  ): Promise<{ visualStateJson: string; visualStateDigest: string }>;
  captureLocalViewpoint(localViewpoint: LensNextLocalViewpoint, context: LensNextBridgeProjectContext, signal?: AbortSignal): Promise<LensNextLocalCapture>;
  captureNewIssueNavigationView(viewpointId: string, context: LensNextBridgeProjectContext, signal?: AbortSignal): Promise<Record<string, unknown>>;
  createLocalSavedViewpoint(receipt: LensNextCreateReceipt, context: LensNextBridgeProjectContext, confirmationReason: string, signal?: AbortSignal): Promise<string>;
  materializeMyView(items: readonly LensNextLayoutItem[], context: LensNextBridgeProjectContext, confirmationReason: string, signal?: AbortSignal): Promise<LensNextLayoutReceipt>;
  exportViewpointsXml(issues: readonly LensNextIssue[], packages: ReadonlyMap<number, { visualStateJson: string; visualStateDigest: string }>, context: LensNextBridgeProjectContext, signal?: AbortSignal): Promise<LensNextXmlExportOperationResult>;
}

function defaultRequestId(): string {
  return `lens-next-${Date.now().toString(36)}-${crypto.randomUUID()}`;
}

function sameIdentity(
  left: LensNextImmutableIssueIdentity,
  right: LensNextImmutableIssueIdentity,
): boolean {
  return (
    left.projectId === right.projectId &&
    left.serverId === right.serverId &&
    left.viewpointId === right.viewpointId &&
    left.lifecycleStatus === right.lifecycleStatus &&
    left.revisionNumber === right.revisionNumber
  );
}

function bridgePayload(
  value: unknown,
  expectedCode: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid bridge response");
  }
  const body = value as Record<string, unknown>;
  if (body.success !== true || body.code !== expectedCode) {
    const message = typeof body.message === "string" ? body.message : "";
    throw new Error(message || `bridge did not confirm ${expectedCode}`);
  }
  if (
    body.payload === null ||
    typeof body.payload !== "object" ||
    Array.isArray(body.payload)
  ) {
    throw new Error("bridge response payload is missing");
  }
  return body.payload as Record<string, unknown>;
}

export function createLensNextBridgeClient(
  options: LensNextBridgeClientOptions,
): LensNextBridgeClient {
  let sessionToken = requiredToken(
    options.sessionToken,
    "Lens Next bridge session token",
  );
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const bridgeOrigin = validateLensNextBridgeOrigin(
    options.bridgeOrigin ?? "http://127.0.0.1:8766",
  );
  const requestIdFactory = options.requestIdFactory ?? defaultRequestId;
  const diagnosticReporter = options.diagnosticReporter ?? defaultLensNextClientDiagnosticReporter;
  const requestHeaders = () => ({
    Accept: "application/json",
    Authorization: `Bearer ${sessionToken}`,
    "Content-Type": "application/json; charset=utf-8",
    "X-BIMLog-Lens-Next-Protocol": "1",
  });
  const fetchWithSessionRenewal: FetchLike = async (input, init) => {
    let response = await fetchImpl(input, init);
    if (response.status !== 401) return response;
    diagnosticReporter("BRIDGE_SESSION_RENEWAL_REQUIRED");
    const renewed = await bootstrapLensNextBridgeSession(
      bridgeOrigin,
      fetchImpl,
      init?.signal ?? undefined,
    );
    sessionToken = renewed.token;
    headers.Authorization = `Bearer ${sessionToken}`;
    const renewedHeaders = new Headers(init?.headers);
    renewedHeaders.set("Authorization", `Bearer ${sessionToken}`);
    response = await fetchImpl(input, { ...init, headers: renewedHeaders });
    return response;
  };
  const headers = requestHeaders();
  return Object.freeze({
    async probe(signal?: AbortSignal) {
      try {
        const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/ping`, {
          method: "GET",
          headers,
          signal,
        });
        if (!response.ok) return false;
        const body = await jsonBody(response, "Lens Next bridge probe", diagnosticReporter);
        return bridgePayload(body, "pong").protocolVersion === 1;
      } catch {
        diagnosticReporter("BRIDGE_PROBE_FAILED");
        return false;
      }
    },
    async loadProjectContext(signal?: AbortSignal) {
      const response = await fetchWithSessionRenewal(
        `${bridgeOrigin}/v1/project-context`,
        { method: "GET", headers, signal },
      );
      const raw = await jsonBody(response, "Lens Next project-context");
      const payload = bridgePayload(raw, "project_context");
      const sessionId = String(payload.sessionId ?? "").trim();
      const modelFingerprint = String(payload.modelFingerprint ?? "").trim();
      const modelBindingKey = String(payload.modelBindingKey ?? "").trim();
      const projectId = payload.projectId == null ? null : Number(payload.projectId);
      const managedViewpointCount = Number(payload.managedViewpointCount);
      const bindingSource = String(payload.bindingSource ?? "");
      if (
        !sessionId ||
        !modelFingerprint ||
        (projectId !== null && (!Number.isSafeInteger(projectId) || projectId <= 0)) ||
        !modelBindingKey ||
        !Number.isSafeInteger(managedViewpointCount) ||
        managedViewpointCount < 0 ||
        !["unbound", "managed-marker", "platform-binding", "explicit-user-selection"].includes(bindingSource)
      ) {
        throw new Error("bridge project context is incomplete");
      }
      return Object.freeze({
        sessionId,
        projectId,
        modelFingerprint,
        modelBindingKey,
        displayName:
          typeof payload.displayName === "string" && payload.displayName.trim()
            ? payload.displayName.trim()
            : null,
        bindingSource: bindingSource as LensNextBridgeProjectContext["bindingSource"],
        managedViewpointCount,
      });
    },
    async loadLocalInventory(signal?: AbortSignal) {
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/local-inventory`, {
        method: "GET", headers, signal,
      });
      const raw = await jsonBody(response, "Lens Next local inventory");
      const payload = bridgePayload(raw, "local_inventory");
      const projectId = payload.projectId == null ? null : Number(payload.projectId);
      const modelFingerprint = String(payload.modelFingerprint ?? "").trim();
      const modelBindingKey = String(payload.modelBindingKey ?? "").trim();
      if ((projectId !== null && (!Number.isSafeInteger(projectId) || projectId <= 0)) || !modelBindingKey || !/^[0-9a-f]{64}$/i.test(modelFingerprint) || !Array.isArray(payload.viewpoints))
        throw new Error("bridge local inventory is incomplete");
      const viewpoints = payload.viewpoints.map((rawView): LensNextLocalInventory["viewpoints"][number] => {
        if (!rawView || typeof rawView !== "object" || Array.isArray(rawView)) throw new Error("bridge local viewpoint is invalid");
        const view = rawView as Record<string, unknown>;
        const localProjectId = Number(view.ProjectId ?? view.projectId);
        const serverValue = view.ServerId ?? view.serverId;
        const serverId = serverValue == null || String(serverValue).trim() === "" ? null : Number(serverValue);
        const navisworksGuid = String(view.NavisworksGuid ?? view.navisworksGuid ?? "").trim();
        const viewpointId = String(view.ViewpointId ?? view.viewpointId ?? "").trim();
        const localStatus = String(view.Status ?? view.status ?? "open").trim().toLowerCase();
        const priorityText = String(view.Priority ?? view.priority ?? "").replace(/^P/i, "");
        const localPriority = priorityText ? Number(priorityText) : null;
        if ((projectId !== null && localProjectId !== projectId) || !Number.isSafeInteger(localProjectId) || localProjectId <= 0 || (serverId !== null && (!Number.isSafeInteger(serverId) || serverId <= 0)) || !navisworksGuid || !viewpointId)
          throw new Error("bridge local viewpoint identity is incomplete");
        return Object.freeze({
          projectId: localProjectId,
          serverId,
          viewpointId,
          displayId: String(view.DisplayId ?? view.displayId ?? "").trim() || null,
          bimlogPhysicalId: String(view.BimlogPhysicalId ?? view.bimlogPhysicalId ?? "").trim() || null,
          navisworksGuid,
          displayName: String(view.DisplayName ?? view.displayName ?? viewpointId).trim(),
          folderPath: String(view.FolderPath ?? view.folderPath ?? "").trim(),
          note: String(view.Note ?? view.note ?? "").trim() || null,
          trade: String(view.Trade ?? view.trade ?? "").trim() || null,
          responsibleCompany: String(view.ResponsibleCompany ?? view.responsibleCompany ?? "").trim() || null,
          reportType: String(view.ReportType ?? view.reportType ?? "").trim() || null,
          floor: String(view.Floor ?? view.floor ?? "").trim() || null,
          priority: localPriority !== null && Number.isInteger(localPriority) && localPriority >= 1 && localPriority <= 5 ? localPriority : null,
          openItems: String(view.OpenItems ?? view.openItems ?? "").trim() || null,
          status: LENS_NEXT_STATUSES.includes(localStatus as LensNextStatus) ? localStatus as LensNextStatus : "open",
          exactManagedIdentity: Boolean(view.ExactManagedIdentity ?? view.exactManagedIdentity),
          lensNextPublished: Boolean(view.LensNextPublished ?? view.lensNextPublished),
        });
      });
      return Object.freeze({ projectId, modelFingerprint: modelFingerprint.toLowerCase(), modelBindingKey, viewpoints: Object.freeze(viewpoints) });
    },
    async bindProject(projectId: number, bindingSource: "platform-binding" | "explicit-user-selection", signal?: AbortSignal) {
      const exactProjectId = assertLensNextProjectId(projectId);
      if (!["platform-binding", "explicit-user-selection"].includes(bindingSource)) throw new Error("Lens Next bridge project binding source is invalid");
      const requestId = requestIdFactory();
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/project-binding`, {
        method: "POST", headers, signal,
        body: JSON.stringify({ protocolVersion: 1, command: "bind-project", requestId, idempotencyKey: requestId, fields: { projectId: String(exactProjectId), bindingSource } }),
      });
      const raw = await jsonBody(response, "Lens Next project binding");
      const payload = bridgePayload(raw, "project_bound");
      const context = await this.loadProjectContext(signal);
      if (context.projectId !== exactProjectId || Number(payload.projectId) !== exactProjectId) throw new Error("Lens Next bridge project binding mismatch");
      return context;
    },
    async openWorkingView(
      issue: LensNextIssue,
      context: LensNextBridgeProjectContext,
      signal?: AbortSignal,
    ) {
      const request = createLensNextOpenWorkingViewRequest(
        issue.identity,
        context,
        {
          bimlogPhysicalId: issue.bimlogPhysicalId,
          navisworksGuid: issue.navisworksGuid,
        },
        requestIdFactory(),
      );
      const response = await fetchWithSessionRenewal(
        `${bridgeOrigin}/v1/open-working-view`,
        {
          method: "POST",
          headers: { ...headers, "X-Request-Id": request.requestId },
          body: JSON.stringify(request),
          signal,
        },
      );
      const raw = await jsonBody(response, "Lens Next open-working-view");
      const body = bridgePayload(raw, "working_view_opened");
      if (body.opened !== true || body.requestId !== request.requestId) {
        throw new Error(
          "bridge did not confirm the exact open-working-view request",
        );
      }
      const echoedIdentity = assertLensNextImmutableIdentity(body.identity);
      if (!sameIdentity(issue.identity, echoedIdentity))
        throw new Error("bridge identity echo does not match the request");
      return Object.freeze({
        opened: true,
        requestId: request.requestId,
        identity: echoedIdentity,
      });
    },
    async applyPlatformWorkingView(
      issue: LensNextIssue,
      context: LensNextBridgeProjectContext,
      visualStateJson: string,
      visualStateDigest: string,
      signal?: AbortSignal,
      legacyModelContinuityConfirmed = false,
    ) {
      if (!visualStateJson.trim()) throw new Error("platform_visual_state_unavailable");
      if (!/^[0-9a-f]{64}$/i.test(visualStateDigest)) throw new Error("platform_visual_state_digest_invalid");
      const request = createLensNextOpenWorkingViewRequest(
        issue.identity,
        context,
        { bimlogPhysicalId: issue.bimlogPhysicalId, navisworksGuid: issue.navisworksGuid },
        requestIdFactory(),
      );
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/apply-working-view`, {
        method: "POST",
        headers: { ...headers, "X-Request-Id": request.requestId },
        body: JSON.stringify({
          ...request,
          command: "apply-working-view",
          fields: { ...request.fields, visualStateDigest: visualStateDigest.toLowerCase(), visualStateJson,
            ...(legacyModelContinuityConfirmed ? { legacyModelContinuityConfirmed: "true" } : {}) },
        }),
        signal,
      });
      const raw = await jsonBody(response, "Lens Next apply-working-view");
      const body = bridgePayload(raw, "working_view_applied");
      const result = body.result as Record<string, unknown> | undefined;
      if (body.requestId !== request.requestId || (result?.Applied !== true && result?.applied !== true))
        throw new Error("bridge did not confirm the reconstructed working view");
      const echoedIdentity = assertLensNextImmutableIdentity(body.identity);
      if (!sameIdentity(issue.identity, echoedIdentity))
        throw new Error("bridge identity echo does not match the request");
      return Object.freeze({ opened: true, requestId: request.requestId, identity: echoedIdentity });
    },
    async captureCurrentVisualState(issue: LensNextIssue, context: LensNextBridgeProjectContext, signal?: AbortSignal) {
      const request = createLensNextOpenWorkingViewRequest(issue.identity, context, {
        bimlogPhysicalId: issue.bimlogPhysicalId, navisworksGuid: issue.navisworksGuid,
      }, requestIdFactory());
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/capture-visual-state`, {
        method: "POST",
        headers: { ...headers, "X-Request-Id": request.requestId },
        body: JSON.stringify({ ...request, command: "capture-visual-state", fields: { ...request.fields, includeScreenshot: "true" } }),
        signal,
      });
      const raw = await jsonBody(response, "Lens Next capture-visual-state");
      const body = bridgePayload(raw, "visual_state_captured");
      const state = body.visualState;
      if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("bridge visual-state payload is invalid");
      const digest = String((state as Record<string, unknown>).DigestSha256 ?? (state as Record<string, unknown>).digestSha256 ?? "").trim();
      if (!/^[0-9a-f]{64}$/i.test(digest)) throw new Error("bridge visual-state digest is invalid");
      return Object.freeze({ visualStateJson: JSON.stringify(state), visualStateDigest: digest.toLowerCase() });
    },
    async exportViewpointsXml(
      issues: readonly LensNextIssue[],
      packages: ReadonlyMap<number, { visualStateJson: string; visualStateDigest: string }>,
      context: LensNextBridgeProjectContext,
      signal?: AbortSignal,
    ) {
      if (!context.projectId) throw new Error("A bound BIMLog project is required for XML export");
      const records = issues.map(issue => {
        if (issue.identity.projectId !== context.projectId) throw new Error("Cross-project XML export is forbidden");
        const stored = packages.get(issue.identity.serverId);
        if (!stored) throw new Error(`The authoritative Visual Package for ${issue.displayId ?? issue.identity.viewpointId} is unavailable`);
        const parsed = JSON.parse(stored.visualStateJson) as Record<string, unknown>;
        return {
          ProjectId: issue.identity.projectId, ServerId: issue.identity.serverId,
          ViewpointId: issue.identity.viewpointId, LifecycleStatus: issue.identity.lifecycleStatus,
          WorkflowStatus: issue.status,
          RevisionNumber: issue.identity.revisionNumber, DisplayId: issue.displayId, Note: issue.note,
          Floor: issue.floor, ResponsibleCompany: issue.responsibleCompany,
          Priority: issue.priority, CapturedAt: issue.capturedAt, VisualStateDigest: stored.visualStateDigest,
          Package: {
            ProjectId: parsed.ProjectId ?? parsed.projectId, ServerId: parsed.ServerId ?? parsed.serverId,
            ViewpointId: parsed.ViewpointId ?? parsed.viewpointId, LifecycleStatus: parsed.LifecycleStatus ?? parsed.lifecycleStatus,
            RevisionNumber: parsed.RevisionNumber ?? parsed.revisionNumber, Camera: parsed.Camera ?? parsed.camera,
            SectioningJson: parsed.SectioningJson ?? parsed.sectioningJson,
            DigestSha256: parsed.DigestSha256 ?? parsed.digestSha256,
          },
        };
      });
      const requestId = requestIdFactory();
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/export-viewpoints-xml`, {
        method: "POST", headers: { ...headers, "X-Request-Id": requestId }, signal,
        body: JSON.stringify({ protocolVersion: 1, command: "export-viewpoints-xml", requestId, idempotencyKey: requestId,
          fields: { sessionId: context.sessionId, projectId: String(context.projectId), modelFingerprint: context.modelFingerprint, recordsJson: JSON.stringify(records) } }),
      });
      const raw = await jsonBody(response, "Lens Next XML export");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("XML export response is invalid");
      const envelope = raw as Record<string, unknown>;
      const code = String(envelope.code ?? "");
      if (envelope.success !== true || !["xml_export_result", "xml_export_cancelled"].includes(code))
        throw new Error(String(envelope.message ?? "XML export failed"));
      const payload = envelope.payload as Record<string, unknown> | null;
      if (!payload) throw new Error("XML export result is missing");
      const summaryRaw = (payload.Summary ?? payload.summary) as Record<string, unknown> | null;
      const diagnosticsRaw = (payload.Diagnostics ?? payload.diagnostics) as unknown;
      const summary = summaryRaw ? {
        requestedCount: summaryRaw.RequestedCount == null ? null : Number(summaryRaw.RequestedCount),
        serializedCount: summaryRaw.SerializedCount == null ? null : Number(summaryRaw.SerializedCount),
        skippedCount: summaryRaw.SkippedCount == null ? null : Number(summaryRaw.SkippedCount),
        outputPath: String(summaryRaw.OutputPath ?? "") || null,
        outputWritten: Boolean(summaryRaw.OutputWritten), validationResult: String(summaryRaw.ValidationResult) as "PASS" | "FAIL",
        exportResult: String(summaryRaw.ExportResult) as "SUCCESS" | "PARTIAL_SUCCESS" | "FAIL",
        failureDetail: String(summaryRaw.FailureDetail ?? "") || null,
      } : null;
      const diagnostics = Array.isArray(diagnosticsRaw) ? diagnosticsRaw.map(value => {
        const item = value as Record<string, unknown>;
        return { serverId: Number(item.ServerId), viewpointId: String(item.ViewpointId), displayId: String(item.DisplayId ?? "") || null,
          result: String(item.Result) as "EXPORTED" | "SKIPPED", reasonCode: String(item.ReasonCode), reasonDetail: String(item.ReasonDetail ?? "") || null };
      }) : [];
      return Object.freeze({ cancelled: Boolean(payload.Cancelled ?? payload.cancelled), summary, diagnostics: Object.freeze(diagnostics) });
    },
    async captureLocalViewpoint(localViewpoint: LensNextLocalViewpoint, context: LensNextBridgeProjectContext, signal?: AbortSignal) {
      if (!localViewpoint.exactManagedIdentity || localViewpoint.serverId !== null || localViewpoint.projectId !== context.projectId) throw new Error("Exact local-only viewpoint context is required");
      const requestId = requestIdFactory();
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/capture-local-viewpoint`, { method: "POST", headers: { ...headers, "X-Request-Id": requestId }, signal,
        body: JSON.stringify({ protocolVersion: 1, command: "capture-local-viewpoint", requestId, idempotencyKey: requestId, fields: { sessionId: context.sessionId, projectId: String(localViewpoint.projectId), navisworksGuid: localViewpoint.navisworksGuid, modelFingerprint: context.modelFingerprint, includeScreenshot: "false" } }) });
      const raw = await jsonBody(response, "Lens Next exact local capture"), body = bridgePayload(raw, "local_viewpoint_captured");
      const echoed = body.localViewpoint as Record<string, unknown>, visualState = body.visualState;
      if (!echoed || !visualState || typeof visualState !== "object" || Array.isArray(visualState) || String(echoed.NavisworksGuid ?? echoed.navisworksGuid).toLowerCase() !== localViewpoint.navisworksGuid.toLowerCase()) throw new Error("Bridge local capture identity mismatch");
      return Object.freeze({ localViewpoint, visualState: visualState as Record<string, unknown> });
    },
    async captureNewIssueNavigationView(viewpointId: string, context: LensNextBridgeProjectContext, signal?: AbortSignal) {
      if (!context.projectId) throw new Error("A bound BIMLog project is required");
      const requestId = requestIdFactory();
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/capture-new-viewpoint`, { method: "POST", headers: { ...headers, "X-Request-Id": requestId }, signal,
        body: JSON.stringify({ protocolVersion: 1, command: "capture-new-viewpoint", requestId, idempotencyKey: requestId, fields: { sessionId: context.sessionId, projectId: String(context.projectId), viewpointId, modelFingerprint: context.modelFingerprint, includeScreenshot: "true" } }) });
      const raw = await jsonBody(response, "Lens Next new issue navigation capture"), body = bridgePayload(raw, "new_viewpoint_captured");
      const navigation = body.navigationView;
      if (!navigation || typeof navigation !== "object" || Array.isArray(navigation)) throw new Error("Bridge new issue navigation capture is invalid");
      const contract = String((navigation as Record<string, unknown>).ContractVersion ?? (navigation as Record<string, unknown>).contractVersion ?? "");
      if (contract !== "lens-next-navigation.v1") throw new Error("Bridge returned the wrong navigation contract");
      return navigation as Record<string, unknown>;
    },
    async createLocalSavedViewpoint(receipt: LensNextCreateReceipt, context: LensNextBridgeProjectContext, confirmationReason: string, signal?: AbortSignal) {
      if (!context.projectId) throw new Error("A bound BIMLog project is required");
      const requestId = requestIdFactory();
      const fields = { sessionId: context.sessionId, projectId: String(context.projectId), serverId: String(receipt.serverId), viewpointId: receipt.viewpointId, lifecycleStatus: receipt.lifecycleStatus, revisionNumber: String(receipt.revisionNumber), modelFingerprint: context.modelFingerprint, displayName: receipt.displayCode, confirmationReason, operationId: requestId, expectedVisualDigest: receipt.visualStateDigest, updateExisting: "false", publishedRecordId: "", publishedNavisworksGuid: "", publishVersion: "" };
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/publish-working-view`, { method: "POST", headers: { ...headers, "X-Request-Id": requestId }, signal, body: JSON.stringify({ protocolVersion: 1, command: "publish-working-view", requestId, idempotencyKey: requestId, fields }) });
      const raw = await jsonBody(response, "Lens Next local Saved Viewpoint creation");
      const body = bridgePayload(raw, "viewpoint_published"), result = body.result as Record<string, unknown> | undefined;
      const navisworksGuid = String(result?.NavisworksGuid ?? result?.navisworksGuid ?? "").toLowerCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(navisworksGuid)) throw new Error("Navisworks did not return the created Saved Viewpoint identity");
      return navisworksGuid;
    },
    async materializeMyView(items: readonly LensNextLayoutItem[], context: LensNextBridgeProjectContext, confirmationReason: string, signal?: AbortSignal) {
      if (!context.projectId || items.length === 0) throw new Error("At least one exact local Lens Next viewpoint is required");
      const requestId = requestIdFactory();
      const response = await fetchWithSessionRenewal(`${bridgeOrigin}/v1/materialize-my-view`, { method: "POST", headers: { ...headers, "X-Request-Id": requestId }, signal, body: JSON.stringify({ protocolVersion: 1, command: "materialize-my-view", requestId, idempotencyKey: requestId, fields: { sessionId: context.sessionId, projectId: String(context.projectId), modelFingerprint: context.modelFingerprint, layoutJson: JSON.stringify(items), confirmationReason } }) });
      const raw = await jsonBody(response, "Lens Next My View materialization"), body = bridgePayload(raw, "my_view_materialized");
      const receipt = { requested: Number(body.Requested ?? body.requested), moved: Number(body.Moved ?? body.moved), alreadyPlaced: Number(body.AlreadyPlaced ?? body.alreadyPlaced) };
      if (!Number.isSafeInteger(receipt.requested) || receipt.requested !== items.length || !Number.isSafeInteger(receipt.moved) || !Number.isSafeInteger(receipt.alreadyPlaced) || receipt.moved + receipt.alreadyPlaced !== receipt.requested) throw new Error("Navisworks returned an invalid My View layout receipt");
      return Object.freeze(receipt);
    },
  });
}
