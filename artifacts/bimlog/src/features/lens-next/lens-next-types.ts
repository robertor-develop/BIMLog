export const LENS_NEXT_STATUSES = [
  "open",
  "follow_up",
  "waiting_design",
  "under_review",
  "approved",
  "resolved",
] as const;
export const LENS_NEXT_USER_SETTABLE_STATUSES = [
  "open",
  "follow_up",
  "waiting_design",
  "approved",
  "resolved",
] as const;
export const LENS_NEXT_LIFECYCLE_STATES = [
  "active",
  "superseded",
  "voided",
] as const;

export type LensNextStatus = (typeof LENS_NEXT_STATUSES)[number];
export type LensNextLifecycleState =
  (typeof LENS_NEXT_LIFECYCLE_STATES)[number];
export type LensNextConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "error";
export type LensNextRefreshState = "idle" | "refreshing" | "fresh" | "error";

export interface LensNextProjectOption {
  id: number;
  name: string;
  code?: string | null;
}

export interface LensNextImmutableIssueIdentity {
  projectId: number;
  serverId: number;
  viewpointId: string;
  lifecycleStatus: LensNextLifecycleState;
  revisionNumber: number;
}

export interface LensNextIssue {
  identity: LensNextImmutableIssueIdentity;
  mutationVersion: number;
  publishingAllowed: boolean;
  displayId: string | null;
  navisworksGuid: string | null;
  bimlogPhysicalId: string | null;
  issueGroupId: string | null;
  note: string | null;
  openItems: string | null;
  trade: string | null;
  floor: string | null;
  responsibleCompany: string | null;
  reportType: string | null;
  priority: number | null;
  status: LensNextStatus;
  capturedAt: string | null;
  syncedAt: string | null;
  supersedesId: number | null;
  supersedesCode: string | null;
  screenshotUrl: string | null;
  loadCapture?: (signal: AbortSignal) => Promise<string>;
  visualStateAvailable: boolean;
  visualStateDigest: string | null;
}

export type LensNextPublishAction =
  | { type: "status"; status: LensNextStatus }
  | { type: "comment"; comment: string }
  | { type: "assignment"; responsibleCompany: string };

export interface LensNextPublishResult {
  replayed: boolean;
  issue: {
    serverId: number;
    viewpointId: string;
    lifecycleStatus: LensNextLifecycleState;
    revisionNumber: number;
    mutationVersion: number;
    status: LensNextStatus;
    responsibleCompany: string | null;
  };
  receipt: { requestId: string; idempotencyKey: string; requestHash: string; actionType: LensNextPublishAction["type"]; recordedAt: string };
}

export interface LensNextFilters {
  search: string;
  status: LensNextStatus | "all";
  trade: string | "all";
  floor: string | "all";
  priority: number | "all";
  responsibleCompany: string | "all";
  reportType: string | "all";
  capturedFrom: string;
  capturedTo: string;
  screenshot: "all" | "captured" | "missing";
}

export const LENS_NEXT_DEFAULT_FILTERS: Readonly<LensNextFilters> =
  Object.freeze({
    search: "",
    status: "all",
    trade: "all",
    floor: "all",
    priority: "all",
    responsibleCompany: "all",
    reportType: "all",
    capturedFrom: "",
    capturedTo: "",
    screenshot: "all",
  });

export interface LensNextHistoryRevision {
  serverId: number;
  revisionNumber: number;
  note: string | null;
  trade: string | null;
  floor: string | null;
  lifecycleStatus: LensNextLifecycleState;
  supersedesId: number | null;
  updatedAt: string | null;
  createdAt: string | null;
}

export interface LensNextHistoryEvent {
  id: number;
  actionType: string;
  entityId: number;
  before: string | null;
  after: string | null;
  details: string | null;
  userFullName: string | null;
  userCompanyName: string | null;
  createdAt: string | null;
}

export type LensNextIssueResponseOutcome =
  | "cannot_complete"
  | "recommend_reassignment"
  | "needs_information"
  | "completed_work";
export type LensNextIssueResponseDecision =
  | "follow_up"
  | "waiting_design"
  | "reassign"
  | "resolve";
export interface LensNextIssueResponse {
  id: number;
  issueId: number;
  outcome: LensNextIssueResponseOutcome;
  response: string;
  recommendedCompany: string | null;
  reviewStatus: "pending_review" | "follow_up_required" | "waiting_design" | "reassigned" | "resolved";
  actorUserId: number;
  actorFullName: string | null;
  actorCompanyName: string | null;
  reviewerUserId: number | null;
  reviewDecision: LensNextIssueResponseDecision | null;
  reviewReason: string | null;
  reviewedAt: string | null;
  createdAt: string | null;
}

export interface LensNextIssueResponseDraft {
  clientRequestId: string;
  outcome: LensNextIssueResponseOutcome;
  response: string;
  recommendedCompany: string | null;
}

export interface LensNextIssueResponseReviewDraft {
  responseId: number;
  decision: LensNextIssueResponseDecision;
  reason: string;
  responsibleCompany: string | null;
}

export interface LensNextIssueResponseReceipt {
  replayed: boolean;
  responseId: number;
  status: "under_review";
  mutationVersion: number;
}

export interface LensNextIssueResponseReviewReceipt {
  responseId: number;
  status: LensNextStatus;
  responsibleCompany: string | null;
  mutationVersion: number;
}

export interface LensNextHistory {
  revisions: LensNextHistoryRevision[];
  responses: LensNextIssueResponse[];
  events: LensNextHistoryEvent[];
}

export interface LensNextOpenWorkingViewRequest {
  protocolVersion: 1;
  command: "open-working-view";
  requestId: string;
  idempotencyKey: string;
  fields: LensNextOpenWorkingViewFields;
}

export interface LensNextBridgeProjectContext {
  sessionId: string;
  projectId: number | null;
  modelFingerprint: string;
  modelBindingKey: string;
  displayName: string | null;
  bindingSource: "unbound" | "managed-marker" | "platform-binding" | "explicit-user-selection";
  managedViewpointCount: number;
}

export interface LensNextLocalViewpoint {
  projectId: number;
  serverId: number | null;
  viewpointId: string;
  displayId: string | null;
  bimlogPhysicalId: string | null;
  navisworksGuid: string;
  displayName: string;
  folderPath: string;
  note?: string | null;
  trade?: string | null;
  responsibleCompany?: string | null;
  reportType?: string | null;
  floor?: string | null;
  priority?: number | null;
  openItems?: string | null;
  status?: LensNextStatus;
  exactManagedIdentity: boolean;
  lensNextPublished?: boolean;
}

export interface LensNextLocalInventory {
  projectId: number | null;
  modelFingerprint: string;
  modelBindingKey: string;
  viewpoints: readonly LensNextLocalViewpoint[];
}

export interface LensNextLocalCapture {
  localViewpoint: LensNextLocalViewpoint;
  visualState: Record<string, unknown>;
}

export interface LensNextLocalUploadReceipt {
  serverId: number;
  viewpointId: string;
  navisworksGuid: string;
  visualStateDigest: string;
}

export interface LensNextCreateDraft {
  trade: string; note: string; responsibleCompany: string; reportType: string;
  floor: string; priority: number; openItems: string; status: LensNextStatus;
}

export interface LensNextCreateReceipt {
  serverId: number; viewpointId: string; visualStateDigest: string;
  revisionNumber: number; lifecycleStatus: LensNextLifecycleState; displayId: string; displayCode: string;
}
export type LensNextLinkedItemType = "rfi" | "submittal";
export interface LensNextLinkedItem {
  linkId: number;
  type: LensNextLinkedItemType;
  authoritativeId: number;
  displayId: string;
  title: string;
}
export interface LensNextLinkCandidate {
  type: LensNextLinkedItemType;
  authoritativeId: number;
  displayId: string;
  title: string;
}
export interface LensNextLinksResult {
  links: readonly LensNextLinkedItem[];
  eligible: readonly LensNextLinkCandidate[];
}
export interface LensNextReferenceAttachment {
  linkId: number; fileId: number; fileName: string; fileSize: number;
  mimeType: "application/pdf" | "image/png" | "image/jpeg";
  createdAt: string; downloadUrl: string;
}
export interface LensNextAttachmentsResult { attachments: readonly LensNextReferenceAttachment[]; }
export interface LensNextKnowledgeConflictType {
  id: string; revisionId: string; revision: number; code: string; name: string;
  description: string; disciplineA: string; disciplineB: string;
  elementTypeA: string; elementTypeB: string; category: string;
  coordinationStage?: string;
}
export interface LensNextKnowledgeClassificationSuggestion { conflictType:LensNextKnowledgeConflictType;score:number;reasons:readonly string[];matchingSource:"approved structured fields"; }
export interface LensNextKnowledgeRule {
  id: string; revisionId: string; revision: number; code: string; title: string; guidance: string;
}
export interface LensNextKnowledgeMethod {
  id: string; revisionId: string; revision: number; code: string; name: string;
  description: string; responsibleTrade: string | null; constraints: readonly string[];
  requiredApprovals: readonly string[]; rfiRequirement: string; preferred: boolean;
}
export interface LensNextKnowledgeCase {
  id: string; projectId: number; projectName: string; location: string | null;
  actualResolution: string; rfiState: string; status: "resolved" | "verified";
  similarityScore:number; similarityReasons:readonly string[];
}
export interface LensNextKnowledgeContext {
  canClassify: boolean;
  conflictType: LensNextKnowledgeConflictType | null;
  availableConflictTypes: readonly LensNextKnowledgeConflictType[];
  classificationSuggestions: readonly LensNextKnowledgeClassificationSuggestion[];
  rules: readonly LensNextKnowledgeRule[];
  methods: readonly LensNextKnowledgeMethod[];
  previousCases: readonly LensNextKnowledgeCase[];
}
export interface LensNextResolutionRecordRevision {
  id:string;revision:number;status:"draft"|"completed"|"verified";methodRevisionId:string|null;
  actualResolution:string|null;disciplineChanged:string|null;responsibleTrade:string|null;
  rfiRequired:boolean;rfiReference:string|null;drawingSubmittalReference:string|null;
  resolvedById:number|null;resolutionDate:string|null;verifiedById:number|null;verificationDate:string|null;
  reopenReason:string|null;createdAt:string|null;
}
export interface LensNextResolutionRecord extends LensNextResolutionRecordRevision {
  recordId:string;projectCaseId:string;history:readonly LensNextResolutionRecordRevision[];
}
export interface LensNextResolutionDraft {
  expectedRevision:number;status:"draft"|"completed";methodRevisionId:string|null;actualResolution:string|null;
  disciplineChanged:string|null;responsibleTrade:string|null;rfiRequired:boolean;rfiReference:string|null;
  drawingSubmittalReference:string|null;
}
export interface LensNextResolutionEvidence { id:string;revisionId:string;evidenceRole:"before"|"after"|"supporting";fileId:number;fileName:string;fileType:string;fileSize:number;metadata:Record<string,unknown>;modelViewReference:Record<string,unknown>;addedAt:string; }
export interface LensNextLessonProposal {
  id:string;status:"proposed"|"under_review"|"approved"|"rejected"|"merged";
  lesson:string;organizationalApplicability:string;evidenceCount:number;
  proposedAt:string|null;reviewRationale:string|null;
}
export interface LensNextXmlExportSummary {
  requestedCount: number | null;
  serializedCount: number | null;
  skippedCount: number | null;
  outputPath: string | null;
  outputWritten: boolean;
  validationResult: "PASS" | "FAIL";
  exportResult: "SUCCESS" | "PARTIAL_SUCCESS" | "FAIL";
  failureDetail: string | null;
}
export interface LensNextXmlExportDiagnostic {
  serverId: number;
  viewpointId: string;
  displayId: string | null;
  result: "EXPORTED" | "SKIPPED";
  reasonCode: string;
  reasonDetail: string | null;
}
export interface LensNextXmlExportOperationResult {
  cancelled: boolean;
  summary: LensNextXmlExportSummary | null;
  diagnostics: readonly LensNextXmlExportDiagnostic[];
}
export interface LensNextLayoutItem { navisworksGuid: string; folderPath: string; }
export interface LensNextLayoutReceipt { requested: number; moved: number; alreadyPlaced: number; }

export interface LensNextModelBindingResolution {
  projectId: number | null;
  modelBindingKey: string;
  source: "existing_registry" | "managed_metadata" | "explicit_user_selection" | "explicit_user_selection_required";
}

export interface LensNextInventorySummary {
  matched: number;
  platformOnly: number;
  navisworksOnly: number;
  conflicted: number;
  unresolved: number;
}

export type LensNextSyncDisposition =
  | "in_sync"
  | "confirm_local_identity"
  | "pull_from_bimlog"
  | "upload_to_bimlog"
  | "manual_conflict"
  | "blocked";

export interface LensNextSyncPlanItem {
  disposition: LensNextSyncDisposition;
  platformServerId: number | null;
  localNavisworksGuid: string | null;
  displayId: string;
  reason: string;
}

export interface LensNextSyncPlan {
  items: readonly LensNextSyncPlanItem[];
  inSync: number;
  confirmLocalIdentity: number;
  pullFromBimlog: number;
  uploadToBimlog: number;
  manualConflict: number;
  blocked: number;
  executable: boolean;
}

export interface LensNextOpenWorkingViewFields {
  sessionId: string;
  projectId: string;
  serverId: string;
  viewpointId: string;
  lifecycleStatus: LensNextLifecycleState;
  revisionNumber: string;
  modelFingerprint: string;
  bimlogPhysicalId?: string;
  navisworksGuid?: string;
}

export interface LensNextOpenWorkingViewResult {
  opened: true;
  requestId: string;
  identity: LensNextImmutableIssueIdentity;
}
