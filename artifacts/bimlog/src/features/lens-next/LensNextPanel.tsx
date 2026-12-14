import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {executeLensNextCreation,type LensNextCreationAttempt,type LensNextCreationHolder} from "./lens-next-create-attempt";
import {executeLensNextUpload,type LensNextUploadAttempt} from "./lens-next-upload-attempt";
import { LensNextPanelView } from "./LensNextPanelView";
import {
  createLensNextApiClient,
  createLensNextBridgeClient,
  LensNextHttpError,
  type LensNextApiClient,
  type LensNextBridgeClient,
  type LensNextResponsibleCompanyOption,
  type LensNextIssueViewpoint,
} from "./lens-next-client";
import {
  activeLensNextIssues,
  assertAuthorizedLensNextProject,
  filterLensNextIssues,
  sortLensNextIssuesBy,
  type LensNextIssueSort,
  normalizeLensNextProjects,
  reconcileLensNextRefresh,
  reconcileLensNextInventories,
  planLensNextSynchronization,
} from "./lens-next-model";
import {
  LENS_NEXT_DEFAULT_FILTERS,
  type LensNextBridgeProjectContext,
  type LensNextConnectionState,
  type LensNextCreateDraft,
  type LensNextFilters,
  type LensNextHistory,
  type LensNextIssue,
  type LensNextIssueResponseDraft,
  type LensNextIssueResponseReviewDraft,
  type LensNextLocalInventory,
  type LensNextLocalViewpoint,
  type LensNextLayoutItem,
  type LensNextCreateReceipt,
  type LensNextPublishAction,
  type LensNextLinksResult,
  type LensNextAttachmentsResult,
  type LensNextReferenceAttachment,
  type LensNextLinkedItemType,
  type LensNextProjectOption,
  type LensNextRefreshState,
  type LensNextKnowledgeContext,
  type LensNextResolutionDraft,
  type LensNextResolutionRecord,
  type LensNextResolutionEvidence,
  type LensNextStatus,
} from "./lens-next-types";
import {
  buildLensNextIssueGroups,
  LENS_NEXT_VIEW_PRESETS,
  type LensNextViewDimension,
  type LensNextViewPresetId,
  type LensNextViewSettings,
} from "./lens-next-view-settings";
import "./lens-next-panel.css";
import { openBimlogWorkingView, repairBimlogWorkingViewFromCurrent } from "./lens-next-working-view";
import { loadExportableLensNextPackages, lensNextXmlSkippedSummary } from "./lens-next-xml-export-selection";
import { mergeLensTradeOptions } from "./lens-trade-options";
import { DEFAULT_REVIT_BRIDGE_ORIGIN, openLensIssueInRevit, type RevitOpenState } from "./lens-next-revit-client";

const LENS_NEXT_REPORT_TYPE_OPTIONS = ["SHOP", "SLEEVE", "COORDINATION", "FIELD", "OTHER"] as const;
const LENS_NEXT_FALLBACK_FLOORS = ["CELLAR", "1", "2", "3", "4", "5", "ROOF", "Other"] as const;
const ISSUE_VIEWPOINT_CAPTURE_TIMEOUT_MS = 75_000;
const ISSUE_VIEWPOINT_SAVE_TIMEOUT_MS = 45_000;
const LENS_NEXT_PENDING_CREATION_KEY = "bimlog.lens-next.pending-creation.v1";

function pendingCreationStorage(): Pick<LensNextCreationHolder,"load"|"save"> {
  return {
    load(_fingerprint) {
      try {
        const raw=sessionStorage.getItem(LENS_NEXT_PENDING_CREATION_KEY);
        if(!raw)return null;
        const value=JSON.parse(raw) as Partial<LensNextCreationAttempt>;
        if(typeof value.fingerprint!=="string"||!value.fingerprint||typeof value.viewpointId!=="string"||!value.viewpointId)return null;
        const receipt=value.receipt;
        if(receipt&&(!Number.isSafeInteger(receipt.serverId)||receipt.serverId<=0||receipt.viewpointId!==value.viewpointId||!receipt.displayId||!receipt.displayCode||receipt.displayId!==receipt.displayCode||receipt.revisionNumber!==1||receipt.lifecycleStatus!=="active"||!/^[a-f0-9]{64}$/i.test(receipt.visualStateDigest)))return null;
        return {fingerprint:value.fingerprint,viewpointId:value.viewpointId,submitted:value.submitted===true,receipt};
      } catch (error) {
        console.warn("Lens issue recovery state could not be read; in-memory recovery remains active.",error instanceof Error?error.name:"StorageError");
        return null;
      }
    },
    save(attempt) {
      try {
        if(!attempt){sessionStorage.removeItem(LENS_NEXT_PENDING_CREATION_KEY);return;}
        sessionStorage.setItem(LENS_NEXT_PENDING_CREATION_KEY,JSON.stringify({fingerprint:attempt.fingerprint,viewpointId:attempt.viewpointId,submitted:attempt.submitted===true,receipt:attempt.receipt}));
      } catch (error) {
        console.warn("Lens issue recovery state could not be persisted; in-memory recovery remains active.",error instanceof Error?error.name:"StorageError");
      }
    },
  };
}

async function withIssueViewpointTimeout<T>(
  stage: "capture" | "save",
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await operation(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(stage === "capture"
        ? "Navisworks did not finish capturing the viewpoint. The save was cancelled safely; reconnect the bridge and try again."
        : "BIMLog did not confirm the viewpoint save in time. Nothing was submitted twice; try again to verify or finish the same save.");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface LensNextPanelProps {
  projects: readonly LensNextProjectOption[];
  selectedProjectId: number | null;
  onProjectChange(projectId: number): void;
  projectLocked?: boolean;
  authToken: string;
  bridgeSessionToken: string;
  bridgeOrigin: string;
  apiBaseUrl?: string;
  autoRefreshMs?: number;
  fetchImpl?: typeof fetch;
}

export function LensNextPanel({
  projects,
  selectedProjectId,
  onProjectChange,
  projectLocked = false,
  authToken,
  bridgeSessionToken,
  bridgeOrigin,
  apiBaseUrl = "/api/v1",
  autoRefreshMs = 10_000,
  fetchImpl,
}: LensNextPanelProps) {
  const authorizedProjects = useMemo(
    () => normalizeLensNextProjects(projects),
    [projects],
  );
  const apiClient = useMemo<LensNextApiClient | null>(() => {
    if (!authToken.trim()) return null;
    return createLensNextApiClient({ token: authToken, apiBaseUrl, fetchImpl });
  }, [apiBaseUrl, authToken, fetchImpl]);
  const bridgeClient = useMemo<LensNextBridgeClient | null>(() => {
    if (!bridgeSessionToken.trim()) return null;
    return createLensNextBridgeClient({
      sessionToken: bridgeSessionToken,
      bridgeOrigin,
      fetchImpl,
    });
  }, [bridgeOrigin, bridgeSessionToken, fetchImpl]);

  const [issues, setIssues] = useState<readonly LensNextIssue[]>([]);
  const [referenceFloors, setReferenceFloors] = useState<readonly string[]>([]);
  const [responsibleCompanies, setResponsibleCompanies] = useState<readonly string[]>([]);
  const [responsibleCompanyOptions, setResponsibleCompanyOptions] = useState<readonly LensNextResponsibleCompanyOption[]>([]);
  const [customTrades, setCustomTrades] = useState<readonly string[]>([]);
  const [catalogState, setCatalogState] = useState<"idle" | "loading" | "current" | "stale" | "error">("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogSyncedAt, setCatalogSyncedAt] = useState<string | null>(null);
  const [catalogExpiresAt, setCatalogExpiresAt] = useState<string | null>(null);
  const [companyRegistrationState, setCompanyRegistrationState] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [companyRegistrationMessage, setCompanyRegistrationMessage] = useState<string | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<number | null>(null);
  const [filters, setFilters] = useState<LensNextFilters>({
    ...LENS_NEXT_DEFAULT_FILTERS,
  });
  const [issueSort,setIssueSort]=useState<LensNextIssueSort>("priority");
  const [issuePage,setIssuePage]=useState(1);const [issuePageSize,setIssuePageSize]=useState(20);
  const [viewPreset, setViewPreset] = useState<LensNextViewPresetId>("status_only");
  const [customGroupBy, setCustomGroupBy] = useState<readonly LensNextViewDimension[]>([
    "status",
    "floor",
    "trade",
  ]);
  const [apiState, setApiState] = useState<LensNextConnectionState>("idle");
  const [bridgeState, setBridgeState] =
    useState<LensNextConnectionState>("idle");
  const [bridgeContext, setBridgeContext] =
    useState<LensNextBridgeProjectContext | null>(null);
  const [localInventory, setLocalInventory] = useState<LensNextLocalInventory | null>(null);
  const [refreshState, setRefreshState] =
    useState<LensNextRefreshState>("idle");
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [history, setHistory] = useState<LensNextHistory | "loading" | null>(
    null,
  );
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [issueViewpoints, setIssueViewpoints] = useState<readonly LensNextIssueViewpoint[]>([]);
  const [issueViewpointsState, setIssueViewpointsState] = useState<"idle" | "loading" | "saving" | "error">("idle");
  const [issueViewpointsMessage, setIssueViewpointsMessage] = useState<string | null>(null);
  const [selectedIssueViewpointId, setSelectedIssueViewpointId] = useState<string | null>(null);
  const [issueViewpointHistory, setIssueViewpointHistory] = useState<readonly Record<string, unknown>[] | "loading" | null>(null);
  const issueViewpointSaveInFlight = useRef(false);
  const creationInFlight=useRef(false),pendingCreation=useRef<LensNextCreationHolder>({current:null,...pendingCreationStorage()});
  const uploadInFlight=useRef(false),pendingLocalUpload=useRef<LensNextUploadAttempt|null>(null);
  const pendingIssueViewpointSave = useRef<{
    fingerprint: string;
    input: { name: string; viewpointType: LensNextIssueViewpoint["viewpointType"]; modelFingerprint: string; visualStateJson: string; visualStateDigest: string; reason: string; idempotencyKey: string };
  } | null>(null);
  const [linkedItems, setLinkedItems] = useState<LensNextLinksResult | "loading" | null>(null);
  const [linkedItemsError, setLinkedItemsError] = useState<string | null>(null);
  const [referenceAttachments, setReferenceAttachments] = useState<LensNextAttachmentsResult | "loading" | null>(null);
  const [referenceAttachmentsError, setReferenceAttachmentsError] = useState<string | null>(null);
  const refreshSequence = useRef(0);
  const publishAttempt = useRef<{ fingerprint: string; idempotencyKey: string } | null>(null);
  const quickAssignmentAttempts = useRef(new Map<number, { fingerprint: string; idempotencyKey: string }>());
  const quickStatusAttempts = useRef(new Map<number, { fingerprint: string; idempotencyKey: string }>());
  const [publishState, setPublishState] = useState<"idle" | "publishing" | "published" | "error">("idle");
  const [publishMessage, setPublishMessage] = useState<string | null>(null);
  const [localUploadState, setLocalUploadState] = useState<"idle" | "capturing" | "uploading" | "success" | "error">("idle");
  const [localUploadMessage, setLocalUploadMessage] = useState<string | null>(null);
  const [createState, setCreateState] = useState<"idle" | "capturing" | "creating" | "success" | "error">("idle");
  const [createMessage, setCreateMessage] = useState<string | null>(null);
  const [editState, setEditState] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [editMessage, setEditMessage] = useState<string | null>(null);
  const [createdIssueServerId, setCreatedIssueServerId] = useState<number | null>(null);
  const [layoutState, setLayoutState] = useState<"idle" | "running" | "success" | "error">("idle");
  const [layoutMessage, setLayoutMessage] = useState<string | null>(null);
  const [reconciliationState, setReconciliationState] = useState<"idle" | "running" | "success" | "error">("idle");
  const [reconciliationMessage, setReconciliationMessage] = useState<string | null>(null);
  const [platformPullState, setPlatformPullState] = useState<"idle" | "running" | "success" | "error">("idle");
  const [platformPullMessage, setPlatformPullMessage] = useState<string | null>(null);
  const [xmlExportState, setXmlExportState] = useState<"idle" | "loading" | "exporting" | "success" | "error">("idle");
  const [xmlExportMessage, setXmlExportMessage] = useState<string | null>(null);
  const [visualRepairState, setVisualRepairState] = useState<"idle" | "repairing" | "success" | "error">("idle");
  const [visualRepairMessage, setVisualRepairMessage] = useState<string | null>(null);
  const workingViewInFlight = useRef(false);
  const [workingViewState, setWorkingViewState] = useState<"idle" | "opening" | "success" | "error">("idle");
  const [revitOpenState,setRevitOpenState]=useState<RevitOpenState>("idle");
  const [revitOpenMessage,setRevitOpenMessage]=useState<string|null>(null);
  const [knowledgeContext,setKnowledgeContext]=useState<LensNextKnowledgeContext|"loading"|null>(null);
  const [knowledgeError,setKnowledgeError]=useState<string|null>(null);
  const [resolutionRecord,setResolutionRecord]=useState<LensNextResolutionRecord|"loading"|null>(null);
  const [resolutionError,setResolutionError]=useState<string|null>(null);
  const [resolutionEvidence,setResolutionEvidence]=useState<readonly LensNextResolutionEvidence[]|"loading">([]);
  const [lessonProposal,setLessonProposal]=useState<import("./lens-next-types").LensNextLessonProposal|"loading"|null>(null);

  const authorizedProjectId = useMemo(() => {
    if (selectedProjectId === null) return null;
    try {
      return assertAuthorizedLensNextProject(
        selectedProjectId,
        authorizedProjects,
      );
    } catch {
      return null;
    }
  }, [authorizedProjects, selectedProjectId]);

  const selectedIssue = useMemo(
    () =>
      issues.find((issue) => issue.identity.serverId === selectedServerId && issue.identity.lifecycleStatus === "active") ??
      null,
    [issues, selectedServerId],
  );
  const openInRevit=useCallback(async()=>{
    if(!selectedIssue||!selectedIssue.visualStateDigest||!authorizedProjectId)return;
    setRevitOpenState("connecting");setRevitOpenMessage(null);
    try{
      setRevitOpenState("opening");
      const result=await openLensIssueInRevit({apiBaseUrl,authToken,bridgeOrigin:DEFAULT_REVIT_BRIDGE_ORIGIN,projectId:authorizedProjectId,issueId:selectedIssue.identity.serverId,viewpointId:selectedIssue.identity.viewpointId,visualStateDigest:selectedIssue.visualStateDigest,fetchImpl});
      setRevitOpenState("success");setRevitOpenMessage(`Opened the exact Revit 2026.5+ location${result.elementsSelected?` and selected ${result.elementsSelected} element(s)`:""}.`);
    }catch(error){setRevitOpenState("error");setRevitOpenMessage(error instanceof Error?error.message:"Open in Revit failed");}
  },[apiBaseUrl,authToken,authorizedProjectId,fetchImpl,selectedIssue]);
  const activeIssues = useMemo(() => activeLensNextIssues(issues), [issues]);
  const creationContextScope=useRef({client:apiClient,project:authorizedProjectId,bridge:bridgeContext});
  if(creationContextScope.current.client!==apiClient||creationContextScope.current.project!==authorizedProjectId||creationContextScope.current.bridge!==bridgeContext)creationContextScope.current={client:apiClient,project:authorizedProjectId,bridge:bridgeContext};
  const issueSelectionScope=useRef({issue:selectedIssue,client:apiClient});
  if(issueSelectionScope.current.issue!==selectedIssue||issueSelectionScope.current.client!==apiClient)issueSelectionScope.current={issue:selectedIssue,client:apiClient};
  const filteredIssues = useMemo(
    () => sortLensNextIssuesBy(filterLensNextIssues(activeIssues, filters),issueSort),
    [activeIssues, filters,issueSort],
  );
  const pageCount=Math.max(1,Math.ceil(filteredIssues.length/issuePageSize));
  const currentPage=Math.min(issuePage,pageCount);
  const visibleIssues=useMemo(()=>filteredIssues.slice((currentPage-1)*issuePageSize,currentPage*issuePageSize),[currentPage,filteredIssues,issuePageSize]);
  useEffect(()=>setIssuePage(1),[filters,issueSort,issuePageSize,authorizedProjectId]);
  useEffect(()=>{if(selectedServerId===null)return;const index=filteredIssues.findIndex(issue=>issue.identity.serverId===selectedServerId);if(index>=0)setIssuePage(Math.floor(index/issuePageSize)+1);},[filteredIssues,issuePageSize,selectedServerId]);
  const inventorySummary = useMemo(
    () => reconcileLensNextInventories(issues, localInventory),
    [issues, localInventory],
  );
  const synchronizationPlan = useMemo(
    () => planLensNextSynchronization(filteredIssues, localInventory, issues),
    [filteredIssues, issues, localInventory],
  );
  const uploadableLocalViewpoints = useMemo(() => {
    if (!localInventory) return [];
    const guids = new Set(synchronizationPlan.items.filter(item => item.disposition === "upload_to_bimlog" && item.localNavisworksGuid).map(item => item.localNavisworksGuid!.toLowerCase()));
    return localInventory.viewpoints.filter(viewpoint => viewpoint.exactManagedIdentity && viewpoint.serverId === null && guids.has(viewpoint.navisworksGuid.toLowerCase()));
  }, [localInventory, synchronizationPlan]);

  useEffect(() => {
    if (authorizedProjectId === null) return;
    try {
      const raw = window.localStorage.getItem(`bimlog.lens_next.view.${authorizedProjectId}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as { preset?: LensNextViewPresetId; groupBy?: LensNextViewDimension[] };
      if (saved.preset && (saved.preset === "custom" || Object.prototype.hasOwnProperty.call(LENS_NEXT_VIEW_PRESETS, saved.preset))) {
        setViewPreset(saved.preset);
      }
      if (Array.isArray(saved.groupBy) && saved.groupBy.length > 0) setCustomGroupBy(saved.groupBy.slice(0, 4));
    } catch {
      // Personal presentation settings are non-authoritative; invalid local state is ignored.
    }
  }, [authorizedProjectId]);

  useEffect(() => {
    if (authorizedProjectId === null) return;
    try {
      window.localStorage.setItem(
        `bimlog.lens_next.view.${authorizedProjectId}`,
        JSON.stringify({ preset: viewPreset, groupBy: customGroupBy }),
      );
    } catch {
      // View settings remain usable in-memory when browser persistence is unavailable.
    }
  }, [authorizedProjectId, customGroupBy, viewPreset]);

  const viewSettings = useMemo<LensNextViewSettings | null>(() => {
    if (authorizedProjectId === null) return null;
    return {
      id: `panel-view:${authorizedProjectId}`,
      name: "My coordination view",
      scope: "personal",
      preset: viewPreset,
      groupBy: viewPreset === "custom" ? customGroupBy : LENS_NEXT_VIEW_PRESETS[viewPreset],
      hideResolved: false,
      statuses: [],
      priorityMaximum: null,
      ownerUserId: "current-user",
      projectId: authorizedProjectId,
      updatedAt: new Date().toISOString(),
    };
  }, [authorizedProjectId, customGroupBy, viewPreset]);

  const issueGroups = useMemo(
    () => (viewSettings ? buildLensNextIssueGroups(visibleIssues, viewSettings) : []),
    [visibleIssues, viewSettings],
  );
  const trades = useMemo(
    () => mergeLensTradeOptions([...issues.map((issue) => issue.trade), ...customTrades]),
    [issues, customTrades],
  );
  const floors = useMemo(
    () =>
      [
        ...new Set(
          [...(referenceFloors.length ? referenceFloors : LENS_NEXT_FALLBACK_FLOORS), ...issues
            .map((issue) => issue.floor)
            .filter((value): value is string => Boolean(value))],
        ),
      ].sort(),
    [issues, referenceFloors],
  );
  const createResponsibleCompanies = useMemo(
    () => [...new Set(responsibleCompanies)].sort(),
    [responsibleCompanies],
  );
  const filterCompanies = useMemo(
    () => [...new Set(activeIssues.map(issue => issue.responsibleCompany?.trim()).filter((value): value is string => Boolean(value)))].sort(),
    [activeIssues],
  );
  const filterReportTypes = useMemo(
    () => [...new Set(activeIssues.map(issue => issue.reportType?.trim()).filter((value): value is string => Boolean(value)))].sort(),
    [activeIssues],
  );

  const loadIssues = useCallback(
    async (mode: "initial" | "refresh", signal?: AbortSignal, expected?:{serverId:number;viewpointId:string}) => {
      const sequence = ++refreshSequence.current;
      if (!apiClient || authorizedProjectId === null) {
        setIssues([]);
        setApiState(authToken.trim() ? "error" : "disconnected");
        setRefreshState("idle");
        setApiError(
          authToken.trim()
            ? "Select an authenticated project."
            : "Authenticated BIMLog session required.",
        );
        return false;
      }
      if (mode === "initial") setApiState("connecting");
      setRefreshState("refreshing");
      setCatalogState("loading");
      setApiError(null);
      setCatalogError(null);
      try {
        const [issuesResult, catalogResult] = await Promise.allSettled([
          apiClient.loadIssues(authorizedProjectId, signal),
          apiClient.loadReferenceData(authorizedProjectId, signal),
        ]);
        if ((!expected && sequence !== refreshSequence.current) || signal?.aborted) return false;
        if (issuesResult.status === "rejected") throw issuesResult.reason;
        const incoming = issuesResult.value;
        if(expected&&!incoming.some(issue=>issue.identity.serverId===expected.serverId&&issue.identity.viewpointId===expected.viewpointId))throw new Error("Saved creation identity was not present in refreshed project records.");
        setIssues((current) => reconcileLensNextRefresh(current, incoming));
        if (catalogResult.status === "fulfilled") {
          const referenceData = catalogResult.value;
          setReferenceFloors(referenceData.floors);
          setResponsibleCompanies(referenceData.responsibleCompanies);
          setResponsibleCompanyOptions(referenceData.responsibleCompanyOptions);
          setCustomTrades(referenceData.customTrades);
          setCatalogSyncedAt(referenceData.generatedAt);
          setCatalogExpiresAt(referenceData.expiresAt);
          setCatalogState(Date.parse(referenceData.expiresAt) > Date.now() ? "current" : "stale");
        } else {
          setCatalogState(current => current === "current" || current === "stale" ? "stale" : "error");
          setCatalogError(catalogResult.reason instanceof Error ? catalogResult.reason.message : "Governed catalogs are unavailable");
        }
        setSelectedServerId((current) =>
          current !== null &&
          incoming.some((issue) => issue.identity.serverId === current)
            ? current
            : null,
        );
        setApiState("connected");
        setRefreshState("fresh");
        setLastRefreshedAt(new Date().toISOString());
        return true;
      } catch (error) {
        if (signal?.aborted || (!expected && sequence !== refreshSequence.current)) return false;
        if(error instanceof LensNextHttpError&&[401,403].includes(error.status)){setIssues([]);setSelectedServerId(null);setHistory(null);setLinkedItems(null);setReferenceAttachments(null);}
        else setIssues(current=>current.map(issue=>({...issue,publishingAllowed:false})));
        setApiState("error");
        setRefreshState("error");
        setApiError(
          error instanceof Error ? error.message : "BIMLog read failed",
        );
        return false;
      }
    },
    [apiClient, authToken, authorizedProjectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIssues([]);
    setReferenceFloors([]);
    setResponsibleCompanies([]);
    setResponsibleCompanyOptions([]);
    setCustomTrades([]);
    setCatalogState("loading");
    setCatalogError(null);
    setCatalogSyncedAt(null);
    setCatalogExpiresAt(null);
    setSelectedServerId(null);
    setHistory(null);
    setHistoryError(null);
    void loadIssues("initial", controller.signal);
    return () => controller.abort();
  }, [loadIssues]);

  useEffect(() => {
    if (!catalogExpiresAt || catalogState !== "current") return;
    const remaining = Date.parse(catalogExpiresAt) - Date.now();
    if (remaining <= 0) { setCatalogState("stale"); return; }
    const timer = window.setTimeout(() => setCatalogState("stale"), remaining);
    return () => window.clearTimeout(timer);
  }, [catalogExpiresAt, catalogState]);

  const registerProjectCompany = useCallback(async (companyName: string) => {
    if (!apiClient || authorizedProjectId === null) {
      setCompanyRegistrationState("error");
      setCompanyRegistrationMessage("Select an authenticated BIMLog project first.");
      return false;
    }
    setCompanyRegistrationState("saving");
    setCompanyRegistrationMessage(null);
    try {
      const receipt = await apiClient.registerProjectCompany(authorizedProjectId, companyName);
      await loadIssues("refresh");
      setCompanyRegistrationState("success");
      setCompanyRegistrationMessage(receipt.directoryEntryReused
        ? `${receipt.name} is already authorized for this project and is available in Lens.`
        : `${receipt.name} was added to this project, recorded in activity history, and is now available in Lens.`);
      return true;
    } catch (error) {
      setCompanyRegistrationState("error");
      setCompanyRegistrationMessage(error instanceof Error ? error.message : "Company registration failed.");
      return false;
    }
  }, [apiClient, authorizedProjectId, loadIssues]);

  useEffect(() => {
    if (autoRefreshMs < 10_000 || authorizedProjectId === null || !apiClient)
      return;
    let stopped = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    const schedule = () => {
      timer = window.setTimeout(async () => {
        controller = new AbortController();
        await loadIssues("refresh", controller.signal);
        controller = null;
        if (!stopped) schedule();
      }, autoRefreshMs);
    };
    schedule();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [apiClient, authorizedProjectId, autoRefreshMs, loadIssues]);

  useEffect(() => {
    const controller = new AbortController();
    if (!bridgeClient) {
      setBridgeState("disconnected");
      setBridgeContext(null);
      setLocalInventory(null);
      setBridgeError("Lens Next bridge session unavailable.");
      return () => controller.abort();
    }
    setBridgeState("connecting");
    setBridgeError(null);
    void (async () => {
      try {
        const connected = await bridgeClient.probe(controller.signal);
        if (!connected)
          throw new Error(
            `Lens Next bridge is not reachable at ${bridgeOrigin}.`,
          );
        const context = await bridgeClient.loadProjectContext(
          controller.signal,
        );
        const inventory = await bridgeClient.loadLocalInventory(controller.signal);
        if (controller.signal.aborted) return;
        if (inventory.projectId !== context.projectId || inventory.modelFingerprint !== context.modelFingerprint.toLowerCase())
          throw new Error("Navisworks binding and local inventory disagree; read-only startup was refused.");
        setBridgeContext(context);
        setLocalInventory(inventory);
        setBridgeState("connected");
      } catch (error) {
        if (controller.signal.aborted) return;
        setBridgeContext(null);
        setLocalInventory(null);
        setBridgeState("error");
        setBridgeError(
          error instanceof Error
            ? error.message
            : "Lens Next bridge connection failed.",
        );
      }
    })();
    return () => controller.abort();
  }, [bridgeClient]);

  const loadHistory = useCallback(async () => {
    if (!apiClient || !selectedIssue) return;
    setHistory("loading");
    setHistoryError(null);
    try {
      setHistory(await apiClient.loadHistory(selectedIssue.identity));
    } catch (error) {
      setHistory(null);
      setHistoryError(
        error instanceof Error ? error.message : "History read failed",
      );
    }
  }, [apiClient, selectedIssue]);

  const submitIssueResponse = useCallback(async (draft: LensNextIssueResponseDraft) => {
    if (!apiClient || !selectedIssue) throw new Error("Select an active BIMLog issue before responding.");
    const issue = selectedIssue;
    const receipt = await apiClient.submitIssueResponse(issue, draft);
    setIssues(current => current.map(item => item.identity.serverId === issue.identity.serverId ? {
      ...item, status: receipt.status, mutationVersion: receipt.mutationVersion,
    } : item));
    setHistory(await apiClient.loadHistory(issue.identity));
  }, [apiClient, selectedIssue]);

  const reviewIssueResponse = useCallback(async (draft: LensNextIssueResponseReviewDraft) => {
    if (!apiClient || !selectedIssue || !selectedIssue.publishingAllowed) throw new Error("Only a coordinator or administrator may decide this response.");
    const issue = selectedIssue;
    const receipt = await apiClient.reviewIssueResponse(issue, draft);
    setIssues(current => current.map(item => item.identity.serverId === issue.identity.serverId ? {
      ...item, status: receipt.status, responsibleCompany: receipt.responsibleCompany, mutationVersion: receipt.mutationVersion,
    } : item));
    setHistory(await apiClient.loadHistory(issue.identity));
  }, [apiClient, selectedIssue]);

  const loadIssueViewpoints = useCallback(async (signal?: AbortSignal) => {
    const selection=issueSelectionScope.current;
    if (!apiClient || !selectedIssue) { setIssueViewpoints([]); setSelectedIssueViewpointId(null); setIssueViewpointsState("idle"); return false; }
    setIssueViewpointsState("loading"); setIssueViewpointsMessage(null);setIssueViewpointHistory(null);
    try {
      const loaded = await apiClient.loadIssueViewpoints(selectedIssue, signal);
      if(signal?.aborted||selection!==issueSelectionScope.current)return false;
      setIssueViewpoints(loaded);
      setSelectedIssueViewpointId(current => loaded.some(item => item.id === current) ? current : (loaded.find(item => item.isPrimary && item.lifecycleStatus === "active") ?? loaded.find(item => item.lifecycleStatus === "active") ?? loaded[0])?.id ?? null);
      setIssueViewpointsState("idle");
      return true;
    } catch (error) { if (!signal?.aborted&&selection===issueSelectionScope.current) {setIssueViewpoints([]);setSelectedIssueViewpointId(null);setIssueViewpointHistory(null); setIssueViewpointsState("error"); setIssueViewpointsMessage(error instanceof Error ? error.message : "Issue viewpoints could not be loaded"); } return false; }
  }, [apiClient, selectedIssue]);
  useEffect(() => { const controller = new AbortController(); void loadIssueViewpoints(controller.signal); return () => controller.abort(); }, [loadIssueViewpoints]);

  const addIssueViewpoint = useCallback(async (name: string, viewpointType: LensNextIssueViewpoint["viewpointType"], reason: string) => {
    const selection=issueSelectionScope.current;
    if (!apiClient || !bridgeClient || !bridgeContext || !selectedIssue || selectedIssue.identity.projectId !== bridgeContext.projectId || issueViewpointSaveInFlight.current) return;
    issueViewpointSaveInFlight.current = true;
    setIssueViewpointsState("saving"); setIssueViewpointsMessage(null);
    try {
      const fingerprint = JSON.stringify([selectedIssue.identity.projectId,selectedIssue.identity.serverId, name, viewpointType, reason, bridgeContext.modelFingerprint]);
      let pending = pendingIssueViewpointSave.current;
      if (!pending || pending.fingerprint !== fingerprint) {
        const captured = await withIssueViewpointTimeout("capture", ISSUE_VIEWPOINT_CAPTURE_TIMEOUT_MS,
          signal => bridgeClient.captureCurrentVisualState(selectedIssue, bridgeContext, signal));
        if(selection!==issueSelectionScope.current)return;
        pending = { fingerprint, input: { name, viewpointType, modelFingerprint: bridgeContext.modelFingerprint, visualStateJson: captured.visualStateJson, visualStateDigest: captured.visualStateDigest, reason, idempotencyKey: crypto.randomUUID() } };
        pendingIssueViewpointSave.current = pending;
      }
      const added = await withIssueViewpointTimeout("save", ISSUE_VIEWPOINT_SAVE_TIMEOUT_MS,
        signal => apiClient.addIssueViewpoint(selectedIssue, pending!.input, signal));
      if(selection!==issueSelectionScope.current)return;
      const verified=await withIssueViewpointTimeout("save", ISSUE_VIEWPOINT_SAVE_TIMEOUT_MS, signal => loadIssueViewpoints(signal));
      if(!verified)throw new Error("Save response received, but saved viewpoints could not be reopened. Retry the unchanged request to recover its saved identity.");
      pendingIssueViewpointSave.current = null;
      setSelectedIssueViewpointId(added.id); setIssueViewpointsMessage("Viewpoint captured and added to this Issue.");
    } catch (error) { if(selection===issueSelectionScope.current){setIssueViewpointsState("error"); setIssueViewpointsMessage(error instanceof Error ? error.message : "Viewpoint capture failed");} }
    finally { issueViewpointSaveInFlight.current = false; }
  }, [apiClient, bridgeClient, bridgeContext, loadIssueViewpoints, selectedIssue]);

  const updateIssueViewpoint = useCallback(async (issueViewpointId: string, input: { action: "rename" | "reorder" | "make_primary" | "archive"; reason: string; name?: string; orderedIds?: readonly string[] }) => {
    const selection=issueSelectionScope.current;
    if (!apiClient || !selectedIssue || !selectedIssue.publishingAllowed || issueViewpointSaveInFlight.current) return;
    issueViewpointSaveInFlight.current=true;
    setIssueViewpointsState("saving"); setIssueViewpointsMessage(null);
    try { await apiClient.updateIssueViewpoint(selectedIssue, issueViewpointId, input);if(selection!==issueSelectionScope.current)return; if(!await loadIssueViewpoints())throw new Error("Update response received, but saved viewpoints could not be reopened. Reload before another change.");if(selection!==issueSelectionScope.current)return; setIssueViewpointsMessage("Issue viewpoint updated."); }
    catch (error) {if(selection===issueSelectionScope.current){ setIssueViewpointsState("error"); setIssueViewpointsMessage(error instanceof Error ? error.message : "Issue viewpoint update failed");} }
    finally {issueViewpointSaveInFlight.current=false;}
  }, [apiClient, loadIssueViewpoints, selectedIssue]);

  const openSelectedIssueViewpoint = useCallback(async () => {
    if (!apiClient || !bridgeClient || !bridgeContext || !selectedIssue || !selectedIssueViewpointId) return;
    setIssueViewpointsState("saving"); setIssueViewpointsMessage(null);
    try { const stored = await apiClient.loadIssueViewpointVisualState(selectedIssue, selectedIssueViewpointId); await bridgeClient.applyPlatformWorkingView(selectedIssue, bridgeContext, stored.visualStateJson, stored.visualStateDigest); setIssueViewpointsState("idle"); setIssueViewpointsMessage("Selected Issue viewpoint opened in Navisworks."); }
    catch (error) { setIssueViewpointsState("error"); setIssueViewpointsMessage(error instanceof Error ? error.message : "Selected Issue viewpoint could not be opened"); }
  }, [apiClient, bridgeClient, bridgeContext, selectedIssue, selectedIssueViewpointId]);

  const loadSelectedIssueViewpointHistory = useCallback(async () => {
    if (!apiClient || !selectedIssue || !selectedIssueViewpointId) return;
    setIssueViewpointHistory("loading");
    try { setIssueViewpointHistory(await apiClient.loadIssueViewpointHistory(selectedIssue, selectedIssueViewpointId)); }
    catch (error) { setIssueViewpointHistory(null); setIssueViewpointsMessage(error instanceof Error ? error.message : "Viewpoint history could not be loaded"); }
  }, [apiClient, selectedIssue, selectedIssueViewpointId]);

  const loadKnowledge=useCallback(async(signal?:AbortSignal)=>{
    if(!apiClient||!selectedIssue){setKnowledgeContext(null);setKnowledgeError(null);return;}
    setKnowledgeContext("loading");setKnowledgeError(null);
    try{setKnowledgeContext(await apiClient.loadKnowledgeContext(selectedIssue.identity,signal));}
    catch(error){if(!signal?.aborted){setKnowledgeContext(null);setKnowledgeError(error instanceof Error?error.message:"Coordination Knowledge could not be loaded");}}
  },[apiClient,selectedIssue]);
  useEffect(()=>{const controller=new AbortController();void loadKnowledge(controller.signal);return()=>controller.abort();},[loadKnowledge]);
  const loadResolution=useCallback(async(signal?:AbortSignal)=>{
    if(!apiClient||!selectedIssue){setResolutionRecord(null);setResolutionEvidence([]);setLessonProposal(null);setResolutionError(null);return;}
    setResolutionRecord("loading");setResolutionEvidence("loading");setLessonProposal("loading");setResolutionError(null);
    try{const [record,evidence,proposal]=await Promise.all([apiClient.loadResolutionRecord(selectedIssue.identity,signal),apiClient.loadResolutionEvidence(selectedIssue.identity,signal),apiClient.loadLessonProposal(selectedIssue.identity,signal)]);setResolutionRecord(record);setResolutionEvidence(evidence);setLessonProposal(proposal);}
    catch(error){if(!signal?.aborted){setResolutionRecord(null);setResolutionError(error instanceof Error?error.message:"Resolution Record could not be loaded");}}
  },[apiClient,selectedIssue]);
  useEffect(()=>{const controller=new AbortController();void loadResolution(controller.signal);return()=>controller.abort();},[loadResolution]);
  const saveResolution=useCallback(async(draft:LensNextResolutionDraft)=>{if(!apiClient||!selectedIssue)throw new Error("Select an active issue first.");const saved=await apiClient.saveResolutionRecord(selectedIssue.identity,draft);setResolutionRecord(saved);setResolutionError(null);},[apiClient,selectedIssue]);
  const transitionResolution=useCallback(async(action:"verify"|"reopen",expectedRevision:number,reason:string|null=null)=>{if(!apiClient||!selectedIssue)throw new Error("Select an active issue first.");const saved=await apiClient.transitionResolutionRecord(selectedIssue.identity,action,expectedRevision,reason);setResolutionRecord(saved);setResolutionError(null);},[apiClient,selectedIssue]);
  const addResolutionEvidence=useCallback(async(fileId:number,role:"before"|"after"|"supporting")=>{if(!apiClient||!selectedIssue||!resolutionRecord||resolutionRecord==="loading")throw new Error("Save the Resolution Record before linking evidence.");const items=await apiClient.addResolutionEvidence(selectedIssue.identity,resolutionRecord.id,fileId,role);setResolutionEvidence(items);},[apiClient,selectedIssue,resolutionRecord]);
  const proposeLesson=useCallback(async(lesson:string,organizationalApplicability:string)=>{if(!apiClient||!selectedIssue)throw new Error("Select an active issue first.");setLessonProposal(await apiClient.proposeLesson(selectedIssue.identity,lesson,organizationalApplicability));},[apiClient,selectedIssue]);

  useEffect(() => {
    if (!apiClient || !selectedIssue) { setLinkedItems(null); setLinkedItemsError(null); return; }
    const controller = new AbortController();
    setLinkedItems("loading"); setLinkedItemsError(null);
    apiClient.loadLinkedItems(selectedIssue.identity, controller.signal).then(setLinkedItems).catch(error => {
      if (!controller.signal.aborted) { setLinkedItems(null); setLinkedItemsError(error instanceof Error ? error.message : "Linked BIMLog items could not be loaded"); }
    });
    return () => controller.abort();
  }, [apiClient, selectedIssue]);

  useEffect(() => {
    if (!apiClient || !selectedIssue) { setReferenceAttachments(null); setReferenceAttachmentsError(null); return; }
    const controller = new AbortController(); setReferenceAttachments("loading"); setReferenceAttachmentsError(null);
    apiClient.loadReferenceAttachments(selectedIssue.identity, controller.signal).then(setReferenceAttachments).catch(error => {
      if (!controller.signal.aborted) { setReferenceAttachments(null); setReferenceAttachmentsError(error instanceof Error ? error.message : "Reference attachments could not be loaded"); }
    });
    return () => controller.abort();
  }, [apiClient, selectedIssue]);

  const uploadReferenceAttachment = useCallback(async (file: File) => {
    if (!apiClient || !selectedIssue || selectedIssue.identity.projectId !== authorizedProjectId) return;
    setReferenceAttachmentsError(null);
    try { setReferenceAttachments(await apiClient.uploadReferenceAttachment(selectedIssue.identity, file)); }
    catch (error) { setReferenceAttachmentsError(error instanceof Error ? error.message : "Reference upload failed"); }
  }, [apiClient, authorizedProjectId, selectedIssue]);

  const removeReferenceAttachment = useCallback(async (attachmentId: number) => {
    if (!apiClient || !selectedIssue || selectedIssue.identity.projectId !== authorizedProjectId) return;
    setReferenceAttachmentsError(null);
    try { setReferenceAttachments(await apiClient.removeReferenceAttachment(selectedIssue.identity, attachmentId)); }
    catch (error) { setReferenceAttachmentsError(error instanceof Error ? error.message : "Reference removal failed"); }
  }, [apiClient, authorizedProjectId, selectedIssue]);

  const openReferenceAttachment = useCallback(async (attachment: LensNextReferenceAttachment) => {
    if (!apiClient) return;
    setReferenceAttachmentsError(null);
    try {
      const blob = await apiClient.downloadReferenceAttachment(attachment), url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = attachment.fileName; anchor.rel = "noopener"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) { setReferenceAttachmentsError(error instanceof Error ? error.message : "Reference download failed"); }
  }, [apiClient]);

  const linkBimlogItem = useCallback(async (type: LensNextLinkedItemType, id: number) => {
    if (!apiClient || !selectedIssue || selectedIssue.identity.projectId !== authorizedProjectId) return;
    setLinkedItemsError(null);
    try { setLinkedItems(await apiClient.linkBimlogItem(selectedIssue.identity, type, id)); }
    catch (error) { setLinkedItemsError(error instanceof Error ? error.message : "BIMLog item link failed"); }
  }, [apiClient, authorizedProjectId, selectedIssue]);

  const removeLinkedItem = useCallback(async (linkId: number) => {
    if (!apiClient || !selectedIssue || selectedIssue.identity.projectId !== authorizedProjectId) return;
    setLinkedItemsError(null);
    try { setLinkedItems(await apiClient.removeLinkedItem(selectedIssue.identity, linkId)); }
    catch (error) { setLinkedItemsError(error instanceof Error ? error.message : "BIMLog item unlink failed"); }
  }, [apiClient, authorizedProjectId, selectedIssue]);

  const openWorkingView = useCallback(async (targetIssue: LensNextIssue | null = selectedIssue) => {
    if (workingViewInFlight.current) return;
    if (
      !bridgeClient ||
      !bridgeContext ||
      !targetIssue ||
      authorizedProjectId === null
    )
      return;
    if (targetIssue.identity.projectId !== authorizedProjectId) {
      setBridgeError(
        "Selected issue identity does not belong to the authenticated project.",
      );
      return;
    }
    if (bridgeContext.projectId !== authorizedProjectId) {
      setBridgeError(
        "The active Navisworks model is not bound to the selected BIMLog project.",
      );
      return;
    }
    workingViewInFlight.current = true;
    setWorkingViewState("opening");
    setBridgeError(null);
    try {
      if (!apiClient) throw new Error("BIMLog visual-state client is unavailable");
      const result = await openBimlogWorkingView(
        { apiClient, bridgeClient, confirmLegacyModelContinuity: (issue, context) => window.confirm(
          `BIMLog issue ${issue.displayId ?? issue.identity.viewpointId} was captured before this model file changed. Is ${context.displayName} the same project model?\n\nConfirm only if it is the same model. This opens a temporary Working View and does not change the BIMLog package or save the Navisworks file.`
        ) },
        targetIssue,
        bridgeContext,
      );
      if (result.migratedHistoricalIssue) {
        setBridgeError("Historical BIMLog issue recovered by exact identity and stored in Lens Next.");
        await loadIssues("refresh");
      }
      setWorkingViewState("success");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Exact-identity open failed";
      setBridgeError(message);
      setWorkingViewState("error");
    } finally {
      workingViewInFlight.current = false;
    }
  }, [apiClient, authorizedProjectId, bridgeClient, bridgeContext, loadIssues, selectedIssue]);

  const repairCurrentWorkingView = useCallback(async () => {
    if (!apiClient || !bridgeClient || !bridgeContext || !selectedIssue || authorizedProjectId === null) return;
    if (selectedIssue.identity.projectId !== authorizedProjectId || bridgeContext.projectId !== authorizedProjectId) {
      setVisualRepairState("error");
      setVisualRepairMessage("Project/model identity mismatch; visual repair refused.");
      return;
    }
    const displayId = selectedIssue.displayId ?? selectedIssue.identity.viewpointId;
    const reason = window.prompt(`Confirm that Navisworks is displaying the exact original view for ${displayId}. Enter the repair reason:`)?.trim();
    if (!reason || !window.confirm(`Attach the CURRENT Navisworks camera, selection, hidden items, appearance overrides, model references, and clipping planes to platform record ${displayId}? This updates that exact BIMLog record and creates no duplicate.`)) return;
    setVisualRepairState("repairing");
    setVisualRepairMessage(null);
    try {
      const result = await repairBimlogWorkingViewFromCurrent({ apiClient, bridgeClient }, selectedIssue, bridgeContext, reason);
      await loadIssues("refresh");
      setVisualRepairState("success");
      setVisualRepairMessage(`BIMLog Visual Package repaired and round-trip verified (${result.visualStateDigest.slice(0, 12)}…). Open Working View is now available.`);
    } catch (error) {
      setVisualRepairState("error");
      setVisualRepairMessage(error instanceof Error ? error.message : "Platform visual repair failed.");
    }
  }, [apiClient, authorizedProjectId, bridgeClient, bridgeContext, loadIssues, selectedIssue]);

  const publishAction = useCallback(async (action: LensNextPublishAction, reason: string) => {
    if (!apiClient || !selectedIssue || !selectedIssue.publishingAllowed) return;
    const fingerprint = JSON.stringify({ serverId: selectedIssue.identity.serverId, mutationVersion: selectedIssue.mutationVersion, action, reason });
    if (!publishAttempt.current || publishAttempt.current.fingerprint !== fingerprint) {
      publishAttempt.current = { fingerprint, idempotencyKey: `lens-next-ui-${crypto.randomUUID()}` };
    }
    setPublishState("publishing");
    setPublishMessage(null);
    try {
      const result = await apiClient.publishAction(selectedIssue, action, reason, publishAttempt.current.idempotencyKey, bridgeContext?.modelFingerprint ?? null);
      setIssues(current => current.map(issue => issue.identity.serverId === result.issue.serverId ? {
        ...issue,
        mutationVersion: result.issue.mutationVersion,
        status: result.issue.status,
        responsibleCompany: result.issue.responsibleCompany,
      } : issue));
      publishAttempt.current = null;
      setPublishState("published");
      setPublishMessage(result.replayed ? "The prior verified publication receipt was returned." : "Published with an immutable BIMLog audit receipt.");
      setHistory(null);
    } catch (error) {
      setPublishState("error");
      setPublishMessage(error instanceof Error ? error.message : "Controlled publication failed");
    }
  }, [apiClient, bridgeContext?.modelFingerprint, selectedIssue]);

  const quickAssignResponsibleCompany = useCallback(async (issue: LensNextIssue, responsibleCompany: string) => {
    if (!apiClient || !issue.publishingAllowed) throw new Error("Your current project role cannot assign responsible companies.");
    const action: LensNextPublishAction = { type: "assignment", responsibleCompany };
    const reason = "Quick assignment from Lens Next Issue Browser";
    const fingerprint = JSON.stringify({ serverId: issue.identity.serverId, mutationVersion: issue.mutationVersion, action, reason });
    const pending = quickAssignmentAttempts.current.get(issue.identity.serverId);
    const attempt = pending?.fingerprint === fingerprint ? pending : { fingerprint, idempotencyKey: `lens-next-ui-${crypto.randomUUID()}` };
    quickAssignmentAttempts.current.set(issue.identity.serverId, attempt);
    try {
      const result = await apiClient.publishAction(issue, action, reason, attempt.idempotencyKey, bridgeContext?.modelFingerprint ?? null);
      setIssues(current => current.map(currentIssue => currentIssue.identity.serverId === result.issue.serverId ? {
        ...currentIssue,
        mutationVersion: result.issue.mutationVersion,
        status: result.issue.status,
        responsibleCompany: result.issue.responsibleCompany,
      } : currentIssue));
      quickAssignmentAttempts.current.delete(issue.identity.serverId);
      setHistory(null);
    } catch (error) {
      throw error instanceof Error ? error : new Error("Responsible company assignment failed.");
    }
  }, [apiClient, bridgeContext?.modelFingerprint]);

  const quickUpdateStatus = useCallback(async (issue: LensNextIssue, status: LensNextStatus) => {
    if (!apiClient || !issue.publishingAllowed) throw new Error("Your current project role cannot update Issue status.");
    if (issue.status === "under_review" || status === "under_review" || status === "approved") {
      throw new Error("Use the existing Issue workflow for review or approval transitions.");
    }
    const action: LensNextPublishAction = { type: "status", status };
    const reason = "Quick status update from Lens Next Issue Browser";
    const fingerprint = JSON.stringify({ serverId: issue.identity.serverId, mutationVersion: issue.mutationVersion, action, reason });
    const pending = quickStatusAttempts.current.get(issue.identity.serverId);
    const attempt = pending?.fingerprint === fingerprint ? pending : { fingerprint, idempotencyKey: `lens-next-ui-${crypto.randomUUID()}` };
    quickStatusAttempts.current.set(issue.identity.serverId, attempt);
    try {
      const result = await apiClient.publishAction(issue, action, reason, attempt.idempotencyKey, bridgeContext?.modelFingerprint ?? null);
      setIssues(current => current.map(currentIssue => currentIssue.identity.serverId === result.issue.serverId ? {
        ...currentIssue,
        mutationVersion: result.issue.mutationVersion,
        status: result.issue.status,
        responsibleCompany: result.issue.responsibleCompany,
      } : currentIssue));
      quickStatusAttempts.current.delete(issue.identity.serverId);
      setHistory(null);
    } catch (error) {
      throw error instanceof Error ? error : new Error("Issue status update failed.");
    }
  }, [apiClient, bridgeContext?.modelFingerprint]);

  const uploadLocalViewpoint = useCallback(async (viewpoint: LensNextLocalViewpoint) => {
    if (!apiClient || !bridgeClient || !bridgeContext || authorizedProjectId === null || uploadInFlight.current) return;
    if (viewpoint.projectId !== authorizedProjectId || bridgeContext.projectId !== authorizedProjectId) { setLocalUploadState("error"); setLocalUploadMessage("Project/model identity mismatch; upload refused."); return; }
    const reason = window.prompt(`Reason for uploading ${viewpoint.displayId ?? viewpoint.viewpointId} from Navisworks into BIMLog:`)?.trim();
    if (!reason || !window.confirm(`Create one new BIMLog record and visual package for ${viewpoint.displayId ?? viewpoint.viewpointId}? Existing BIMLog records will not be overwritten.`)) return;
    uploadInFlight.current=true;const current=creationContextScope.current;
    setLocalUploadMessage(null); setLocalUploadState("capturing");
    try {
      const receipt=await executeLensNextUpload(pendingLocalUpload,JSON.stringify([authToken,authorizedProjectId,bridgeContext.modelFingerprint,viewpoint.navisworksGuid,viewpoint.viewpointId]),{isCurrent:()=>current===creationContextScope.current,upload:async()=>{const captured=await bridgeClient.captureLocalViewpoint(viewpoint,bridgeContext);if(current!==creationContextScope.current)throw new Error("Project/model changed during capture; no upload was submitted.");setLocalUploadState("uploading");return apiClient.uploadLocalViewpoint(viewpoint,bridgeContext.modelFingerprint,captured.visualState,reason);},reopen:async receipt=>{if(!await loadIssues("refresh",undefined,receipt))return false;const inventory=await bridgeClient.loadLocalInventory();if(current!==creationContextScope.current)return false;setLocalInventory(inventory);return true;}});
      if(current!==creationContextScope.current)return;setLocalUploadState("success");setLocalUploadMessage(`Verified saved BIMLog issue ${receipt.serverId} and its Visual Package after reopening.`);
    } catch (error) {if(current===creationContextScope.current){ setLocalUploadState("error"); setLocalUploadMessage(error instanceof Error ? error.message : "Upload outcome could not be confirmed. Inspect BIMLog before retrying the same viewpoint.");} }
    finally{uploadInFlight.current=false;}
  }, [apiClient, authorizedProjectId,authToken, bridgeClient, bridgeContext, loadIssues]);

  const createIssue = useCallback(async (draft: LensNextCreateDraft, reason: string, reviewerId?: string) => {
    if (!apiClient || !bridgeClient || !bridgeContext || authorizedProjectId === null || bridgeContext.projectId !== authorizedProjectId || creationInFlight.current) return;
    const current=creationContextScope.current;creationInFlight.current=true;
    const auditReason = reason.trim() || "Created through Lens Next";
    setCreatedIssueServerId(null);
    setCreateMessage(null); setCreateState("capturing");
    try {
      const receipt=await executeLensNextCreation(pendingCreation.current,{projectId:authorizedProjectId,modelFingerprint:bridgeContext.modelFingerprint,authorityKey:authToken,draft,reason:auditReason,reviewerId},{newIdentity:()=>crypto.randomUUID(),isCurrent:()=>current===creationContextScope.current,capture:viewpointId=>bridgeClient.captureNewIssueNavigationView(viewpointId,bridgeContext),create:(viewpointId,navigationView)=>{setCreateState("creating");return apiClient.createIssue(authorizedProjectId,viewpointId,bridgeContext.modelFingerprint,navigationView,draft,auditReason);},reopen:receipt=>loadIssues("refresh",undefined,receipt)});
      if(current!==creationContextScope.current)return;
      setSelectedServerId(receipt.serverId);
      setCreatedIssueServerId(receipt.serverId);
      if (reviewerId && receipt.viewpointId === reviewerId) {
        const host = window as Window & { chrome?: { webview?: { postMessage(message: unknown): void } } };
        host.chrome?.webview?.postMessage({
          type: "bimlog-reviewer-imported",
          viewpointId: receipt.viewpointId,
          serverId: receipt.serverId,
        });
      }
      setCreateState("success");
      setCreateMessage(`Created issue ${receipt.displayId} in BIMLog with its lightweight navigation view and screenshot. Open Working View returns to the captured camera. No local Saved Viewpoint was created.`);
    } catch (error) {
      if(current===creationContextScope.current){setCreateState("error");setCreateMessage(error instanceof Error ? error.message : "Issue creation failed");}
    }
    finally{creationInFlight.current=false;}
  }, [apiClient, authorizedProjectId,authToken, bridgeClient, bridgeContext, loadIssues]);

  const editIssue = useCallback(async (draft: LensNextCreateDraft, reason: string) => {
    if (!apiClient || !selectedIssue) return;
    setEditState("saving"); setEditMessage(null);
    try {
      await apiClient.editIssueFields(selectedIssue, draft, reason);
      await loadIssues("refresh");
      setEditState("success"); setEditMessage("Issue fields saved in BIMLog with immutable audit history.");
    } catch (error) {
      setEditState("error"); setEditMessage(error instanceof Error ? error.message : "Governed Issue edit failed");
    }
  }, [apiClient, loadIssues, selectedIssue]);

  const materializeMyView = useCallback(async () => {
    if (!bridgeClient || !bridgeContext || authorizedProjectId === null || bridgeContext.projectId !== authorizedProjectId || !viewSettings) return;
    const dimensions = viewSettings.groupBy;
    const value = (issue: LensNextIssue, dimension: LensNextViewDimension) => dimension === "status" ? issue.status : dimension === "floor" ? issue.floor : dimension === "trade" ? issue.trade : dimension === "responsibleCompany" ? issue.responsibleCompany : dimension === "priority" ? (issue.priority ? `P${issue.priority}` : null) : dimension === "reportType" ? issue.reportType : null;
    const publishedGuids = new Set((localInventory?.viewpoints ?? []).filter(viewpoint => viewpoint.lensNextPublished).map(viewpoint => viewpoint.navisworksGuid.toLowerCase()));
    const items: LensNextLayoutItem[] = filteredIssues.filter(issue => Boolean(issue.navisworksGuid) && publishedGuids.has(issue.navisworksGuid!.toLowerCase())).map(issue => ({ navisworksGuid: issue.navisworksGuid!, folderPath: dimensions.map(dimension => value(issue, dimension)?.trim() || `Unassigned ${dimension}`).join("/") }));
    if (!items.length) { setLayoutState("error"); setLayoutMessage("No exact local Lens Next-published viewpoints are available for this My View."); return; }
    const reason = window.prompt("Reason for materializing this My View folder layout in Navisworks:")?.trim();
    if (!reason || !window.confirm(`Organize ${items.length} exact Lens Next-published Saved Viewpoint(s) under the dedicated My View root? Migration-only and unmanaged folders will not be changed.`)) return;
    setLayoutState("running"); setLayoutMessage(null);
    try { const receipt = await bridgeClient.materializeMyView(items, bridgeContext, reason); setLayoutState("success"); setLayoutMessage(`My View organized: ${receipt.moved} moved, ${receipt.alreadyPlaced} already placed. Save the NWF/NWD when ready.`); setLocalInventory(await bridgeClient.loadLocalInventory()); }
    catch (error) { setLayoutState("error"); setLayoutMessage(error instanceof Error ? error.message : "My View materialization failed"); }
  }, [authorizedProjectId, bridgeClient, bridgeContext, filteredIssues, localInventory, viewSettings]);

  const runReconciliation = useCallback(async () => {
    if (!apiClient || !bridgeClient || !bridgeContext || !localInventory || authorizedProjectId === null || bridgeContext.projectId !== authorizedProjectId) return;
    if (synchronizationPlan.manualConflict > 0 || synchronizationPlan.blocked > 0 || !synchronizationPlan.executable) {
      setReconciliationState("error");
      setReconciliationMessage("Reconciliation refused before mutation: every manual-review and blocked item must be resolved first.");
      return;
    }
    const confirmations = synchronizationPlan.items.filter(item => item.disposition === "confirm_local_identity");
    const pulls = synchronizationPlan.items.filter(item => item.disposition === "pull_from_bimlog");
    const uploads = synchronizationPlan.items.filter(item => item.disposition === "upload_to_bimlog");
    const reason = window.prompt(`Reason for reconciling ${confirmations.length} recovered identity confirmation(s), ${pulls.length} BIMLog pull(s), and ${uploads.length} Navisworks upload(s):`)?.trim();
    if (!reason || !window.confirm(`Run one reconciliation now? BIMLog packages will be pulled first, then exact local-only managed viewpoints will be uploaded. Existing records will not be overwritten and the NWF/NWD will not be saved automatically.`)) return;
    setReconciliationState("running"); setReconciliationMessage(null);
    let confirmed = 0; let pulled = 0; let uploaded = 0;
    try {
      for (const item of confirmations) {
        const issue = issues.find(candidate => candidate.identity.serverId === item.platformServerId);
        const viewpoint = localInventory.viewpoints.find(candidate => candidate.navisworksGuid.toLowerCase() === item.localNavisworksGuid?.toLowerCase());
        if (!issue || issue.navisworksGuid || !issue.visualStateDigest || !viewpoint || viewpoint.serverId !== issue.identity.serverId || !viewpoint.exactManagedIdentity) throw new Error(`${item.displayId} is no longer an exact recoverable identity; the run stopped.`);
        const receipt: LensNextCreateReceipt = { serverId: issue.identity.serverId, viewpointId: issue.identity.viewpointId, visualStateDigest: issue.visualStateDigest, revisionNumber: issue.identity.revisionNumber, lifecycleStatus: issue.identity.lifecycleStatus, displayId: issue.displayId ?? issue.identity.viewpointId, displayCode: issue.displayId ?? issue.identity.viewpointId };
        await apiClient.confirmCreatedLocalViewpoint(authorizedProjectId, receipt, viewpoint.navisworksGuid, reason);
        confirmed += 1;
      }
      for (const item of pulls) {
        const issue = issues.find(candidate => candidate.identity.serverId === item.platformServerId);
        if (!issue || issue.navisworksGuid || !issue.visualStateAvailable || !issue.visualStateDigest) throw new Error(`${item.displayId} is no longer an unbound BIMLog package; the run stopped.`);
        const stored = await apiClient.loadVisualState(issue);
        await bridgeClient.applyPlatformWorkingView(issue, bridgeContext, stored.visualStateJson, stored.visualStateDigest);
        const receipt: LensNextCreateReceipt = { serverId: issue.identity.serverId, viewpointId: issue.identity.viewpointId, visualStateDigest: stored.visualStateDigest, revisionNumber: issue.identity.revisionNumber, lifecycleStatus: issue.identity.lifecycleStatus, displayId: issue.displayId ?? issue.identity.viewpointId, displayCode: issue.displayId ?? issue.identity.viewpointId };
        const navisworksGuid = await bridgeClient.createLocalSavedViewpoint(receipt, bridgeContext, reason);
        await apiClient.confirmCreatedLocalViewpoint(authorizedProjectId, receipt, navisworksGuid, reason);
        pulled += 1;
      }
      for (const item of uploads) {
        const viewpoint = localInventory.viewpoints.find(candidate => candidate.navisworksGuid.toLowerCase() === item.localNavisworksGuid?.toLowerCase());
        if (!viewpoint || !viewpoint.exactManagedIdentity || viewpoint.serverId !== null) throw new Error(`${item.displayId} is no longer an exact local-only managed viewpoint; the run stopped.`);
        const captured = await bridgeClient.captureLocalViewpoint(viewpoint, bridgeContext);
        await apiClient.uploadLocalViewpoint(viewpoint, bridgeContext.modelFingerprint, captured.visualState, reason);
        uploaded += 1;
      }
      setLocalInventory(await bridgeClient.loadLocalInventory());
      await loadIssues("refresh");
      setReconciliationState("success");
      setReconciliationMessage(`Reconciliation complete: ${confirmed} recovered identity confirmation(s), ${pulled} pulled from BIMLog, ${uploaded} uploaded to BIMLog. Save the NWF/NWD when ready.`);
    } catch (error) {
      setReconciliationState("error");
      setReconciliationMessage(`Reconciliation stopped after ${confirmed} recovered confirmation(s), ${pulled} pull(s), and ${uploaded} upload(s): ${error instanceof Error ? error.message : "controlled reconciliation failed"}. Refresh before retrying; do not create duplicates.`);
      try { setLocalInventory(await bridgeClient.loadLocalInventory()); await loadIssues("refresh"); } catch { /* Preserve the primary failure. */ }
    }
  }, [apiClient, authorizedProjectId, bridgeClient, bridgeContext, issues, loadIssues, localInventory, synchronizationPlan]);

  const pullPlatformViewpoints = useCallback(async () => {
    if (!apiClient || !bridgeClient || !bridgeContext || authorizedProjectId === null || bridgeContext.projectId !== authorizedProjectId) return;
    const pulls = synchronizationPlan.items.filter(item => item.disposition === "pull_from_bimlog");
    if (!pulls.length) {
      setPlatformPullState("success");
      setPlatformPullMessage("Every eligible BIMLog viewpoint is already present in Navisworks. Conflicts, blocked records, and records without complete visual packages were not changed.");
      return;
    }
    const reason = window.prompt(`Reason for creating ${pulls.length} BIMLog-authoritative Saved Viewpoint(s) in Navisworks:`)?.trim();
    if (!reason || !window.confirm(`Create ${pulls.length} exact BIMLog viewpoint(s) in Navisworks now? Existing Saved Viewpoints will not be overwritten, unmanaged folders will not be changed, and the model will not be saved automatically.`)) return;
    setPlatformPullState("running");
    setPlatformPullMessage(null);
    let pulled = 0;
    try {
      for (const item of pulls) {
        const issue = issues.find(candidate => candidate.identity.serverId === item.platformServerId);
        if (!issue || issue.navisworksGuid || !issue.visualStateAvailable || !issue.visualStateDigest) throw new Error(`${item.displayId} is no longer an eligible BIMLog-only visual package; refresh and retry.`);
        const stored = await apiClient.loadVisualState(issue);
        await bridgeClient.applyPlatformWorkingView(issue, bridgeContext, stored.visualStateJson, stored.visualStateDigest);
        const receipt: LensNextCreateReceipt = { serverId: issue.identity.serverId, viewpointId: issue.identity.viewpointId, visualStateDigest: stored.visualStateDigest, revisionNumber: issue.identity.revisionNumber, lifecycleStatus: issue.identity.lifecycleStatus, displayId: issue.displayId ?? issue.identity.viewpointId, displayCode: issue.displayId ?? issue.identity.viewpointId };
        const navisworksGuid = await bridgeClient.createLocalSavedViewpoint(receipt, bridgeContext, reason);
        await apiClient.confirmCreatedLocalViewpoint(authorizedProjectId, receipt, navisworksGuid, reason);
        pulled += 1;
      }
      setLocalInventory(await bridgeClient.loadLocalInventory());
      await loadIssues("refresh");
      setPlatformPullState("success");
      setPlatformPullMessage(`Created ${pulled} BIMLog-authoritative Saved Viewpoint(s) in Navisworks. Save the NWF/NWD when ready.`);
    } catch (error) {
      setPlatformPullState("error");
      setPlatformPullMessage(`Platform pull stopped after ${pulled} viewpoint(s): ${error instanceof Error ? error.message : "controlled platform pull failed"}. Existing viewpoints were preserved; refresh before retrying.`);
      try { setLocalInventory(await bridgeClient.loadLocalInventory()); await loadIssues("refresh"); } catch { /* Preserve the primary failure. */ }
    }
  }, [apiClient, authorizedProjectId, bridgeClient, bridgeContext, issues, loadIssues, synchronizationPlan]);

  const exportViewpointsXml = useCallback(async () => {
    if (!apiClient || !bridgeClient || !bridgeContext || authorizedProjectId === null || bridgeContext.projectId !== authorizedProjectId) return;
    const candidates = filteredIssues.filter(issue => issue.identity.projectId === authorizedProjectId && issue.identity.lifecycleStatus === "active" && issue.visualStateAvailable && Boolean(issue.visualStateDigest));
    if (!candidates.length) { setXmlExportState("error"); setXmlExportMessage("No viewpoints in the current filtered view have authoritative Visual Packages available to export."); return; }
    setXmlExportState("loading"); setXmlExportMessage(`Loading ${candidates.length} filtered authoritative BIMLog Visual Package(s)…`);
    try {
      const loaded = await loadExportableLensNextPackages(candidates, issue => apiClient.loadVisualState(issue));
      if (!loaded.exportable.length) {
        setXmlExportState("error");
        setXmlExportMessage(`No verified Visual Packages could be exported. ${lensNextXmlSkippedSummary(loaded.skipped)}`);
        return;
      }
      setXmlExportState("exporting"); setXmlExportMessage("Choose the Navisworks XML destination.");
      const result = await bridgeClient.exportViewpointsXml(loaded.exportable, loaded.packages, bridgeContext);
      if (result.cancelled) { setXmlExportState("idle"); setXmlExportMessage("XML export cancelled. No destination file was written."); return; }
      const summary = result.summary;
      if (!summary || summary.exportResult === "FAIL") {
        setXmlExportState("error"); setXmlExportMessage(summary?.failureDetail ?? "XML export failed before a valid destination was written."); return;
      }
      setXmlExportState("success");
      const nativeSkipped = result.diagnostics.filter(item => item.result === "SKIPPED").map(item => `${item.displayId ?? item.viewpointId}: ${item.reasonCode}`).join("; ");
      const serverSkipped = lensNextXmlSkippedSummary(loaded.skipped);
      const skipped = [serverSkipped, nativeSkipped].filter(Boolean).join("; ");
      const skippedCount = loaded.skipped.length + (summary.skippedCount ?? 0);
      setXmlExportMessage(`${skippedCount ? "Partial XML V2 export" : "XML V2 export complete"}: ${summary.serializedCount} filtered primary Issue viewpoint(s) organized by status, floor, and responsible contractor, ${skippedCount} skipped.${skipped ? ` ${skipped}.` : ""} Additional Issue viewpoints are listed in the Excel export; XML V2 currently exports only each Issue's primary viewpoint. ${summary.outputPath}`);
    } catch (error) {
      setXmlExportState("error"); setXmlExportMessage(error instanceof Error ? error.message : "XML export failed");
    }
  }, [apiClient, authorizedProjectId, bridgeClient, bridgeContext, filteredIssues]);

  return (
    <LensNextPanelView
      authorizedProjects={authorizedProjects}
      selectedProjectId={selectedProjectId}
      onProjectChange={onProjectChange}
      projectLocked={projectLocked}
      bridgeDisplayName={bridgeContext?.displayName ?? null}
      bridgeModelFingerprint={bridgeContext?.modelFingerprint ?? null}
      bridgeBindingSource={bridgeContext?.bindingSource ?? null}
      inventorySummary={inventorySummary}
      synchronizationPlan={synchronizationPlan}
      uploadableLocalViewpoints={uploadableLocalViewpoints}
      localUploadState={localUploadState}
      localUploadMessage={localUploadMessage}
      onUploadLocalViewpoint={(viewpoint) => void uploadLocalViewpoint(viewpoint)}
      createEnabled={bridgeState === "connected" && apiState === "connected" && bridgeContext?.projectId === authorizedProjectId}
      createState={createState}
      createMessage={createMessage}
      createdIssueServerId={createdIssueServerId}
      onCreateIssue={(draft, reason, reviewerId) => void createIssue(draft, reason, reviewerId)}
      editState={editState}
      editMessage={editMessage}
      onEditIssue={(draft, reason) => void editIssue(draft, reason)}
      layoutEnabled={bridgeState === "connected" && bridgeContext?.projectId === authorizedProjectId}
      layoutState={layoutState}
      layoutMessage={layoutMessage}
      onMaterializeMyView={() => void materializeMyView()}
      reconciliationState={reconciliationState}
      reconciliationMessage={reconciliationMessage}
      onRunReconciliation={() => void runReconciliation()}
      platformPullState={platformPullState}
      platformPullMessage={platformPullMessage}
      onPullPlatformViewpoints={() => void pullPlatformViewpoints()}
      xmlExportEnabled={bridgeState === "connected" && apiState === "connected" && bridgeContext?.projectId === authorizedProjectId && xmlExportState !== "loading" && xmlExportState !== "exporting"}
      xmlExportState={xmlExportState}
      xmlExportMessage={xmlExportMessage}
      onExportViewpointsXml={() => void exportViewpointsXml()}
      filteredIssues={filteredIssues}
      visibleIssues={visibleIssues}
      activeIssueCount={activeIssues.length}
      issueSort={issueSort}
      onIssueSortChange={setIssueSort}
      issuePage={currentPage}
      issuePageCount={pageCount}
      issuePageSize={issuePageSize}
      onIssuePageChange={setIssuePage}
      onIssuePageSizeChange={setIssuePageSize}
      issueGroups={issueGroups}
      viewPreset={viewPreset}
      customGroupBy={customGroupBy}
      onViewPresetChange={setViewPreset}
      onCustomGroupByChange={(next) => { setCustomGroupBy(next); setViewPreset("custom"); }}
      selectedServerId={selectedServerId}
      selectedIssue={selectedIssue}
      issueViewpoints={issueViewpoints}
      issueViewpointsState={issueViewpointsState}
      issueViewpointsMessage={issueViewpointsMessage}
      selectedIssueViewpointId={selectedIssueViewpointId}
      issueViewpointHistory={issueViewpointHistory}
      onSelectIssueViewpoint={(id)=>{setSelectedIssueViewpointId(id);setIssueViewpointHistory(null);}}
      onAddIssueViewpoint={(name,type,reason)=>void addIssueViewpoint(name,type,reason)}
      onUpdateIssueViewpoint={(id,input)=>void updateIssueViewpoint(id,input)}
      onOpenSelectedIssueViewpoint={()=>void openSelectedIssueViewpoint()}
      onLoadSelectedIssueViewpointHistory={()=>void loadSelectedIssueViewpointHistory()}
      linkedItems={linkedItems}
      linkedItemsError={linkedItemsError}
      onLinkBimlogItem={(type, id) => void linkBimlogItem(type, id)}
      onRemoveLinkedItem={(linkId) => void removeLinkedItem(linkId)}
      referenceAttachments={referenceAttachments}
      referenceAttachmentsError={referenceAttachmentsError}
      knowledgeContext={knowledgeContext}
      knowledgeError={knowledgeError}
      onRetryKnowledge={()=>void loadKnowledge()}
      onClassifyKnowledge={(revisionId,expected)=>{if(apiClient&&selectedIssue){setKnowledgeContext("loading");setKnowledgeError(null);void apiClient.classifyKnowledgeContext(selectedIssue.identity,revisionId,expected).then(setKnowledgeContext).catch(error=>{setKnowledgeContext(null);setKnowledgeError(error instanceof Error?error.message:"Classification update failed");});}}}
      resolutionRecord={resolutionRecord}
      resolutionError={resolutionError}
      onRetryResolution={()=>void loadResolution()}
      onSaveResolution={saveResolution}
      onTransitionResolution={transitionResolution}
      resolutionEvidence={resolutionEvidence}
      onAddResolutionEvidence={addResolutionEvidence}
      lessonProposal={lessonProposal}
      onProposeLesson={proposeLesson}
      onUploadReferenceAttachment={(file) => void uploadReferenceAttachment(file)}
      onOpenReferenceAttachment={(attachment) => void openReferenceAttachment(attachment)}
      onRemoveReferenceAttachment={(attachmentId) => void removeReferenceAttachment(attachmentId)}
      filters={filters}
      onFiltersChange={setFilters}
      trades={trades}
      floors={floors}
      filterCompanies={filterCompanies}
      filterReportTypes={filterReportTypes}
      createTrades={trades}
      createFloors={floors}
      createResponsibleCompanies={createResponsibleCompanies}
      responsibleCompanyOptions={responsibleCompanyOptions}
      createReportTypes={LENS_NEXT_REPORT_TYPE_OPTIONS}
      apiState={apiState}
      bridgeState={bridgeState}
      refreshState={refreshState}
      apiError={apiError}
      catalogState={catalogState}
      catalogError={catalogError}
      catalogSyncedAt={catalogSyncedAt}
      bridgeError={bridgeError}
      history={history}
      historyError={historyError}
      lastRefreshedAt={lastRefreshedAt}
      bridgeOpenEnabled={
        bridgeState === "connected" &&
        bridgeContext?.projectId === authorizedProjectId &&
        selectedIssue !== null &&
        selectedIssue.visualStateAvailable &&
        Boolean(selectedIssue.visualStateDigest) &&
        workingViewState !== "opening"
      }
      workingViewState={workingViewState}
      workingViewUnavailable={
        selectedIssue !== null &&
        (!selectedIssue.visualStateAvailable || !selectedIssue.visualStateDigest)
      }
      revitOpenEnabled={apiState==="connected"&&Boolean(selectedIssue?.visualStateAvailable&&selectedIssue.visualStateDigest)&&revitOpenState!=="connecting"&&revitOpenState!=="opening"}
      revitOpenState={revitOpenState}
      revitOpenMessage={revitOpenMessage}
      onOpenInRevit={()=>void openInRevit()}
      visualRepairState={visualRepairState}
      visualRepairMessage={visualRepairMessage}
      onRepairCurrentWorkingView={() => void repairCurrentWorkingView()}
      onRefresh={() => void loadIssues("refresh")}
      onRegisterProjectCompany={registerProjectCompany}
      companyRegistrationState={companyRegistrationState}
      companyRegistrationMessage={companyRegistrationMessage}
      onSelectIssue={(serverId) => {
        setSelectedServerId(serverId);
        setBridgeError(null);
        setHistory(null);
        setHistoryError(null);
        publishAttempt.current = null;
        setPublishState("idle");
        setPublishMessage(null);
        setVisualRepairState("idle");
        setVisualRepairMessage(null);
        setWorkingViewState("idle");
      }}
      onCloseIssue={() => {
        setSelectedServerId(null);
        publishAttempt.current = null;
        setPublishState("idle");
        setPublishMessage(null);
        setVisualRepairState("idle");
        setVisualRepairMessage(null);
        setWorkingViewState("idle");
      }}
      onOpenWorkingView={() => void openWorkingView()}
      onOpenIssueWorkingView={(issue) => void openWorkingView(issue)}
      onLoadHistory={() => void loadHistory()}
      onSubmitIssueResponse={submitIssueResponse}
      onReviewIssueResponse={reviewIssueResponse}
      publishState={publishState}
      publishMessage={publishMessage}
      onPublishAction={(action, reason) => void publishAction(action, reason)}
      onQuickAssignResponsibleCompany={quickAssignResponsibleCompany}
      onQuickUpdateStatus={quickUpdateStatus}
    />
  );
}
