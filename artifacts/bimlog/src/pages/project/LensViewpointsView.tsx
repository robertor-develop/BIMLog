import { readInventory } from "../../features/lens-next/inventory-pages";
import { useState, useEffect, useRef, Fragment } from "react";
import { useLocation } from "wouter";
import { useAuthStore } from "@/store/auth";
import { useI18n } from "@/lib/i18n";
import { Download, FileText, Link2, Crosshair, X, Copy, CheckCircle2, Trash2, RefreshCw, FileDown, History, Pencil, ArrowLeftRight, Ban, Layers, HelpCircle, Wrench, MessageSquareReply } from "lucide-react";
import { LinkedItemsPanel } from "@/components/LinkedItemsPanel";
import { PrintPdfButton } from "@/components/PrintPdfButton";
import { bootstrapLensNextBridgeSession, createLensNextApiClient, createLensNextBridgeClient } from "@/features/lens-next/lens-next-client";
import { openBimlogWorkingView } from "@/features/lens-next/lens-next-working-view";
import { mergeLensTradeOptions } from "@/features/lens-next/lens-trade-options";

const API = "/api/v1";
interface LensViewpoint {
  id: number;
  projectId:number;
  viewpointId: string;
  displayId?: string | null;
  navisworksGuid?: string | null;
  note?: string | null;
  trade?: string | null;
  responsibleCompany?: string | null;
  reportType?: string | null;
  priority?: number | null;
  floor?: string | null;
  openItems?: string | null;
  capturedAt?: string | null;
  status: string;
  syncedAt?: string | null;
  tradeFloorSeq?: number | null;
  tradeFloorSeqCorrection?: number | null;
  issueGroupId?: string | null;
  lifecycleStatus?: string | null;
  supersedesId?: number | null;
  supersedesCode?: string | null;
  revisionNumber?: number | null;
  mutationVersion?: number | null;
}

// Platform display code matches the plugin's short code exactly: "{2-letter trade}-{seq:000}"
// e.g. "FI-001". Floor and revision have their own columns, so they are not crammed into this
// code. Falls back to the legacy display_id when no seq exists.
function viewpointCode(v: LensViewpoint): string {
  if (v.tradeFloorSeq == null) return v.displayId || v.viewpointId || "-";
  const t = v.trade || "";
  const abbr = ((t.length > 2 ? t.slice(0, 2) : t).toUpperCase()) || "??";
  return `${abbr}-${String(v.tradeFloorSeq).padStart(3, "0")}`;
}

// Short group token matching the plugin's GroupToken (first 4 hex chars of the group id),
// so the same group reads identically on the plugin name and this column.
function groupToken(id?: string | null): string {
  if (!id) return "";
  const clean = id.replace(/-/g, "");
  return (clean.length >= 4 ? clean.slice(0, 4) : clean).toUpperCase();
}

// Plain-language tooltips so the column headers explain themselves on hover.
const HEADER_TIPS: Record<string, string> = {
  "ID": "Viewpoint identifier. Toggle the format in the View bar (Display ID or Trade-Floor-Seq).",
  "Group": "Viewpoints sharing one physical location/issue across trades. Same token = same group.",
  "State": "Record state in the revision chain: Current, Superseded (replaced by an edit/reassign), or Voided (cancelled).",
  "Rev": "Revision number - increments each time the viewpoint is edited or reassigned.",
  "Issue Age": "Days since this viewpoint was first captured. Use this to track open coordination aging.",
  "Status": "Workflow status: Open, Follow Up, Waiting Design, Approved, Resolved.",
};

const LIFECYCLE_BADGE: Record<string, { bg: string; text: string; label: string }> = {
  active: { bg: "#D1FAE5", text: "#059669", label: "Current" },
  superseded: { bg: "#FEF3C7", text: "#92400E", label: "Superseded" },
  voided: { bg: "#F3F4F6", text: "#6B7280", label: "Voided" },
};

interface LensReport {
  id: number;
  reportNumber: string;
  generatedByName?: string | null;
  generatedAt?: string | null;
  reportDate?: string | null;
  viewpointCount?: number | null;
  healthScore?: number | null;
  watermarkType?: string | null;
  isExecutiveOnePager?: boolean | null;
  contentHash?: string | null;
}

const WATERMARK_LABEL: Record<string, string> = {
  draft: "Draft",
  issued: "Issued for Coordination",
  superseded: "Superseded",
};

const LENS_P_COLORS: Record<number, { bg: string; text: string }> = {
  1: { bg: "#FEE2E2", text: "#DC2626" },
  2: { bg: "#FFEDD5", text: "#EA580C" },
  3: { bg: "#FEF9C3", text: "#CA8A04" },
  4: { bg: "#F3F4F6", text: "#6B7280" },
  5: { bg: "#EDE9FE", text: "#7C3AED" },
};

function LensPBadge({ p }: { p?: number | null }) {
  const c = LENS_P_COLORS[p ?? 0] ?? { bg: "#F3F4F6", text: "#6B7280" };
  return (
    <span style={{ padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 700, background: c.bg, color: c.text }}>
      {p ? `P${p}` : "-"}
    </span>
  );
}

const LENS_STATUS: Record<string, { bg: string; text: string; label: string }> = {
  open: { bg: "#FEE2E2", text: "#DC2626", label: "Open" },
  follow_up: { bg: "#FEF3C7", text: "#D97706", label: "Follow Up" },
  waiting_design: { bg: "#EDE9FE", text: "#7C3AED", label: "Waiting Design" },
  under_review: { bg: "#DBEAFE", text: "#1D4ED8", label: "Under Review" },
  approved: { bg: "#D1FAE5", text: "#059669", label: "Approved" },
  resolved: { bg: "#DCFCE7", text: "#16A34A", label: "Resolved" },
};
const LENS_STATUS_ORDER = ["open", "follow_up", "waiting_design", "under_review", "approved", "resolved"];

function lensStatusLabel(s: string) {
  return LENS_STATUS[s]?.label ?? s;
}

function fmtCaptured(v?: string | null): string {
  if (!v) return "-";
  const d = new Date(v);
  if (isNaN(d.getTime()) || String(v).startsWith("1970")) return "-";
  return d.toLocaleDateString();
}

function issueAgeDays(v?: string | null): number | null {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d.getTime()) || String(v).startsWith("1970")) return null;
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.floor((today - start) / 86400000));
}

function issueAgeLabel(v?: string | null): string {
  const days = issueAgeDays(v);
  return days == null ? "-" : `${days}d`;
}

export function LensViewpointsView({ projectId, canWrite, focusViewpointId }: { projectId: number; canWrite: boolean; focusViewpointId?: number }) {
  const { token } = useAuthStore();
  const { lang } = useI18n();
  const t = (en: string, es: string) => (lang === "es" ? es : en);
  const headers = { Authorization: `Bearer ${token}` };
  const [, setLoc] = useLocation();
  const [isExportModalNarrow, setIsExportModalNarrow] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 480 : false
  );

  const [viewpoints, setViewpoints] = useState<LensViewpoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const contextEpoch=useRef(0),actionLock=useRef(false);
  const exportLock=useRef(false);
  const [exporting,setExporting]=useState(false);
  const [repairing,setRepairing]=useState(false);
  const [resetting,setResetting]=useState(false);
  useEffect(()=>setResetting(false),[projectId,token]);
  // Drives the refresh banner. Only true when a background poll detects the
  // server's viewpoint set differs from what is currently displayed - never shown
  // speculatively. Reset to false whenever we (re)load the displayed list.
  const [updatesAvailable, setUpdatesAvailable] = useState(false);
  const [fTrade, setFTrade] = useState("all");
  const [fFloor, setFFloor] = useState("all");
  const [fReportType, setFReportType] = useState("all");
  const [fStatus, setFStatus] = useState("open");
  // Per-user, per-project view options: which state/chain columns are shown,
  // how the ID renders, and which record states are listed. Persisted to
  // localStorage so the chosen view sticks between visits.
  const VIEW_OPTS_KEY = `bimlog.lensViewOpts.${projectId}`;
  const GUIDANCE_KEY = `bimlog.lensGuidance.${projectId}`;
  const VIEW_OPTS_DEFAULTS = { showGroupCol: true, showLifecycleCol: true, showRevisionCol: true, idFormatView: "displayId", lifecycleScope: "active" };
  const [viewOpts, setViewOpts] = useState<{ showGroupCol: boolean; showLifecycleCol: boolean; showRevisionCol: boolean; idFormatView: string; lifecycleScope: string }>(() => {
    try {
      const raw = localStorage.getItem(VIEW_OPTS_KEY);
      if (raw) return { ...VIEW_OPTS_DEFAULTS, ...JSON.parse(raw) };
    } catch { /* malformed/blocked storage - fall back to defaults */ }
    return VIEW_OPTS_DEFAULTS;
  });
  useEffect(() => {
    try { localStorage.setItem(VIEW_OPTS_KEY, JSON.stringify(viewOpts)); } catch { /* storage blocked - view simply will not persist */ }
  }, [VIEW_OPTS_KEY, viewOpts]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setIsExportModalNarrow(window.innerWidth <= 480);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const { showGroupCol, showLifecycleCol, showRevisionCol, idFormatView, lifecycleScope } = viewOpts;
  const [showGuidance, setShowGuidance] = useState(() => {
    try { return localStorage.getItem(GUIDANCE_KEY) !== "off"; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem(GUIDANCE_KEY, showGuidance ? "on" : "off"); } catch { /* storage blocked - guidance simply will not persist */ }
  }, [GUIDANCE_KEY, showGuidance]);
  const [linksOpen, setLinksOpen] = useState<Record<number, boolean>>({});
  const [groupOpen, setGroupOpen] = useState<Record<number, boolean>>({});
  const [historyOpen, setHistoryOpen] = useState<Record<number, boolean>>({});
  const [historyData, setHistoryData] = useState<Record<number, { chain: any[]; events: any[]; responses: any[] } | "loading" | "error">>({});
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [jumpTarget, setJumpTarget] = useState<LensViewpoint | null>(null);
  const [actionModal, setActionModal] = useState<
    | { type: "edit"; v: LensViewpoint; note: string; reason: string }
    | { type: "reassign"; v: LensViewpoint; trade: string; reason: string }
    | { type: "void"; v: LensViewpoint; reason: string }
    | null
  >(null);
  const [actionPhase, setActionPhase] = useState<"input" | "submitting">("input");
  const [actionError, setActionError] = useState("");
  const [responseModal, setResponseModal] = useState<{ v: LensViewpoint; outcome: "cannot_complete" | "recommend_reassignment" | "needs_information" | "completed_work"; response: string; recommendedCompany: string; clientRequestId: string } | null>(null);
  const [responsePhase, setResponsePhase] = useState<"input" | "submitting">("input");
  const [responseError, setResponseError] = useState("");
  const [reviewModal, setReviewModal] = useState<{ v: LensViewpoint; responseId: number; decision: "resolve" | "follow_up" | "waiting_design" | "approve" | "reassign"; reason: string; responsibleCompany: string } | null>(null);
  const [reviewPhase, setReviewPhase] = useState<"input" | "submitting">("input");
  const [reviewError, setReviewError] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [floorLevels, setFloorLevels] = useState<string[]>([]);
  const [floorCorrectionOpen, setFloorCorrectionOpen] = useState(false);
  const [floorCorrectionFloor, setFloorCorrectionFloor] = useState("");
  const [floorCorrectionReason, setFloorCorrectionReason] = useState("");
  const [floorCorrectionPhase, setFloorCorrectionPhase] = useState<"input" | "submitting">("input");
  const [floorCorrectionError, setFloorCorrectionError] = useState("");
  const [responsibleCompanies, setResponsibleCompanies] = useState<string[]>([]);
  const [responsibleOpen, setResponsibleOpen] = useState(false);
  const [responsibleCompany, setResponsibleCompany] = useState("");
  const [responsibleReason, setResponsibleReason] = useState("");
  const [responsiblePhase, setResponsiblePhase] = useState<"input" | "submitting">("input");
  const [responsibleError, setResponsibleError] = useState("");
  const [customTrades, setCustomTrades] = useState<string[]>([]);
  const [newTrade, setNewTrade] = useState("");
  const [tradeSaving, setTradeSaving] = useState(false);
  const [tradeError, setTradeError] = useState("");
  const catalogRequest=useRef(0);
  useEffect(()=>{setTradeSaving(false);setTradeError("");setNewTrade("");setCustomTrades([]);},[projectId,token]);
  // null = still checking, true = plugin reachable, false = not reachable.
  const [pluginConnected, setPluginConnected] = useState<boolean | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [history, setHistory] = useState<LensReport[]>([]);
  const [reportHistoryError,setReportHistoryError]=useState("");
  const [reportHistoryLoading,setReportHistoryLoading]=useState(false);
  const [deletingReport,setDeletingReport]=useState<number|null>(null);
  const reportHistoryRequest=useRef(0);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const pdfLock=useRef(false);
  const [reportError,setReportError]=useState("");
  useEffect(()=>{pdfLock.current=false;setGenerating(false);setReportModalOpen(false);setReportError("");},[projectId,token]);
  const [members, setMembers] = useState<{ userFullName: string; userCompanyName: string }[]>([]);
  const todayIso = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({
    companyName: "",
    logoDataUrl: "",
    preparedByName: "",
    preparedByTitle: "",
    reportDate: todayIso,
    submittedTo: "",
    watermarkType: "draft",
    showHealthScore: true,
    isExecutiveOnePager: false,
    includeCaptureAppendix: true,
    fPriority: "all",
    fStatus: "open",
    fFloor: "all",
    fTrade: "all",
    fReportType: "all",
    idFormat: "code",
    includeNonActive: false,
    includeResolved: false,
    showGroupIds: true,
    showLifecycleState: true,
    showRevisionColumn: true,
    includeAuditRecords: false,
    includeReportHistory: false,
    includeRevisionHistory: true,
  });

  // Pre-populate the report modal from the authenticated user's profile and load
  // the project directory for the "Submitted To" dropdown. Only fills fields the
  // user has not already typed into, so manual edits are never clobbered.
  const openReportModal = async () => {
    // Seed the export from the live on-screen view so the PDF defaults to exactly
    // what the user is currently looking at (row filters + ID format + state
    // scope + visible register columns).
    setForm(f => ({
      ...f,
      fTrade,
      fStatus,
      fFloor,
      fReportType,
      idFormat: idFormatView,
      includeNonActive: lifecycleScope !== "active",
      showGroupIds: showGroupCol,
      showLifecycleState: showLifecycleCol,
      showRevisionColumn: showRevisionCol,
    }));
    setReportModalOpen(true);
    try {
      const [meRes, memRes] = await Promise.all([
        fetch(`${API}/auth/me`, { headers }),
        fetch(`${API}/projects/${projectId}/members`, { headers }),
      ]);
      if (meRes.ok) {
        const me = await meRes.json();
        const companyLogo: string = me?.company?.companyLogoUrl || "";
        setForm(f => ({
          ...f,
          companyName: f.companyName || me?.companyName || "",
          preparedByName: f.preparedByName || me?.fullName || "",
          preparedByTitle: f.preparedByTitle || me?.jobTitle || "",
          logoDataUrl: f.logoDataUrl || (companyLogo.startsWith("data:image") ? companyLogo : ""),
        }));
      }
      if (memRes.ok) {
        const list = await memRes.json();
        if (Array.isArray(list)) setMembers(list);
      }
    } catch {
      /* prefill is best-effort - the user can still type everything manually */
    }
  };

  const readPages = () => readInventory(projectId, async suffix => {
    const response = await fetch(`${API}/projects/${projectId}/clash-reports/lens-pull${suffix}`, { headers });
    if (!response.ok) throw response;
    return response.json();
  });

  const loadViewpoints = async (expectedId?:number,expectEmpty=false) => {
    const context=contextEpoch.current;
    setLoading(true);
    setError("");
    try {
      const result = await readPages().catch(error => {
        if (error instanceof Response) return error;
        throw error;
      });
      if (!(result instanceof Response)) {
        const d = result as unknown as { success: boolean; viewpoints: LensViewpoint[] };
        if(context!==contextEpoch.current)return false;
        if(d.success!==true||!Array.isArray(d.viewpoints)||!d.viewpoints.every((row:LensViewpoint)=>Number.isSafeInteger(row.id)&&row.projectId===projectId))throw new Error("Invalid project viewpoint inventory");
        if(expectedId&&!d.viewpoints.some((row:LensViewpoint)=>row.id===expectedId))throw new Error("Saved revision was not present in refreshed project records");
        if(expectEmpty&&d.viewpoints.length)throw new Error(t("Reset inventory is not empty. Reload before continuing.","El inventario no está vacío. Recargue antes de continuar."));
        setViewpoints(d.viewpoints ?? []);
        setSelectedIds(new Set());
        setUpdatesAvailable(false);
        setHistoryData({});
        return true;
      } else {
        const r = result;
        const d = await r.json().catch(() => ({}));
        if(context!==contextEpoch.current)return false;
        setError(d.message || d.error || t(`Could not load saved viewpoints (HTTP ${r.status}).`, `No se pudieron cargar las vistas guardadas (HTTP ${r.status}).`));
        if([401,403].includes(r.status)){setViewpoints([]);setHistoryData({});setSelectedIds(new Set());}
        return false;
      }
    } catch (e) {
      if(context===contextEpoch.current)setError(e instanceof Error ? e.message : String(e));return false;
    } finally {
      if(context===contextEpoch.current)setLoading(false);
    }
  };

  useEffect(() => {contextEpoch.current++;actionLock.current=false;exportLock.current=false;setExporting(false);setRepairing(false);setFloorCorrectionOpen(false);setResponsibleOpen(false);setFloorCorrectionPhase("input");setResponsiblePhase("input");setViewpoints([]);setSelectedIds(new Set());setHistoryData({});setHistoryOpen({});setActionModal(null);setActionError("");setActionPhase("input");setResponseModal(null);setResponseError("");setResponsePhase("input");setReviewModal(null);setReviewError("");setReviewPhase("input");void loadViewpoints();return()=>{contextEpoch.current++;}; }, [projectId,token]);

  // Silently refetch the viewpoint list (no loading spinner) so the table can
  // be refreshed on demand (manual refresh banner) without a loading flicker.
  const refreshViewpoints = async () => {
    await loadViewpoints();
  };

  // Mirror the currently displayed viewpoint ids so the background poll can compare
  // server state against them without re-running on every render.
  const viewpointIdsRef = useRef<Set<number>>(new Set());
  useEffect(() => { viewpointIdsRef.current = new Set(viewpoints.map(v => v.id)); }, [viewpoints]);

  // Honest signal for the refresh banner: poll lens-pull in the background and flag
  // updates only when the server's id set actually differs from what is displayed
  // (new viewpoints, new revision rows, or removals). No difference => no banner.
  useEffect(() => {
    let cancelled = false;
    const checkForUpdates = async () => {
      try {
        const d = await readPages();
        const serverIds = d.viewpoints.map(v => v.id);
        const local = viewpointIdsRef.current;
        const changed = serverIds.length !== local.size || serverIds.some(id => !local.has(id));
        if (!cancelled && changed) setUpdatesAvailable(true);
      } catch {
        /* transient - try again on the next tick */
      }
    };
    const iv = setInterval(checkForUpdates, 60000);
    return () => { cancelled = true; clearInterval(iv); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`${API}/projects/${projectId}/levels`, { headers });
        if (!cancelled && r.ok) {
          const d = await r.json();
          if (Array.isArray(d.levels)) {
            setFloorLevels(d.levels.filter((x: unknown): x is string => typeof x === "string" && x.trim() !== ""));
          }
        }
      } catch {
        /* levels are helpful but not required; existing row floors remain available */
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    const request=++catalogRequest.current;
    (async () => {
      try {
        const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/responsible-companies`, { headers });
        if (!cancelled && request===catalogRequest.current && r.ok) {
          const d = await r.json();
          if(cancelled||request!==catalogRequest.current||d.projectId!==projectId||d.success!==true)return;
          if (Array.isArray(d.companies)) {
            setResponsibleCompanies(d.companies.filter((x: unknown): x is string => typeof x === "string" && x.trim() !== ""));
          }
          if (Array.isArray(d.trades)) {
            setCustomTrades(d.trades.filter((x: unknown): x is string => typeof x === "string" && x.trim() !== ""));
          }
        }
      } catch {
        /* suggestions are helpful but not required; the user can type a company */
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId,token]);

  // Lens Next owns its authenticated bridge on 127.0.0.1:8766. Do not report the
  // retired unauthenticated 8765 endpoint as Lens Next connection state.
  useEffect(() => {
    let cancelled = false;
    let activeController: AbortController | null = null;
    const probe = async () => {
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      const timer = setTimeout(() => ctrl.abort(), 2000);
      try {
        const session = await bootstrapLensNextBridgeSession(fetch, ctrl.signal);
        const bridge = createLensNextBridgeClient({ sessionToken: session.token });
        const connected = await bridge.probe(ctrl.signal);
        if (!cancelled) setPluginConnected(connected);
      } catch {
        if (!cancelled) setPluginConnected(false);
      } finally {
        clearTimeout(timer);
      }
    };
    void probe();
    const interval = window.setInterval(() => void probe(), 3000);
    return () => { cancelled = true; window.clearInterval(interval); activeController?.abort(); };
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(c => (c === msg ? null : c)), 2800);
  };

  const updateStatus = async (id: number, status: string) => {
    const prev = viewpoints;
    setViewpoints(p => p.map(v => (v.id === id ? { ...v, status } : v)));
    const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/${id}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!r.ok) setViewpoints(prev);
  };

  const deleteViewpoint = async (id: number) => {
    if (!window.confirm(t("Delete this viewpoint? This cannot be undone.", "¿Eliminar esta vista? Esto no se puede deshacer."))) return;
    const prev = viewpoints;
    setViewpoints(p => p.filter(v => v.id !== id));
    try {
      const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/${id}`, {
        method: "DELETE",
        headers,
      });
      if (!r.ok) {
        setViewpoints(prev);
        const d = await r.json().catch(() => ({}));
        setError(d.message || d.error || "Failed to delete viewpoint");
      }
    } catch (e) {
      setViewpoints(prev);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteReport = async (id: number) => {
    if (!canWrite || actionLock.current) return;
    if (!window.confirm(t("Delete this report record? This cannot be undone.", "¿Eliminar este reporte del historial? Esto no se puede deshacer."))) return;
    actionLock.current=true;
    const context=contextEpoch.current;
    setDeletingReport(id);
    setReportHistoryError("");
    try {
      const response=await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/reports/${id}`,{method:"DELETE",headers});
      const receipt=await response.json().catch(()=>({}));
      if (context!==contextEpoch.current) return;
      if (!response.ok) throw new Error(receipt.message||receipt.error||t("Failed to delete report","No se pudo eliminar el reporte"));
      if (receipt.success!==true||receipt.id!==id) throw new Error(t("Invalid report deletion receipt.","Respuesta de eliminación de reporte inválida."));
      if (!await loadHistory(id)) throw new Error(t("Deletion response received, but history could not be reopened. Reload report history.","Se recibió la eliminación, pero no se pudo reabrir el historial. Recargue el historial."));
      if (context!==contextEpoch.current) return;
      showToast(t("Report record deleted; audit retained.","Registro de reporte eliminado; auditoría conservada."));
    } catch(error) {
      if(context===contextEpoch.current)setReportHistoryError(error instanceof Error?error.message:String(error));
    } finally {
      if(context===contextEpoch.current){actionLock.current=false;setDeletingReport(null);}
    }
  };

  const resetTestData = async () => {
    if(!canWrite||actionLock.current)return;
    actionLock.current=true;
    const context=contextEpoch.current;
    const confirmation=window.prompt(t(
      `DANGER - permanently delete ALL Lens viewpoints, captures, counters and report/revision history for project ${projectId} (testing reset). Type RESET to confirm.`,
      `PELIGRO - eliminar TODAS las vistas Lens, capturas, contadores e historial de reportes/revisiones del proyecto ${projectId} (prueba). Escriba RESET para confirmar.`
    ));
    if(confirmation!=="RESET"){actionLock.current=false;return;}
    setResetting(true);setError("");
    try{
      const response=await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/reset-test-data`,{method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({confirm:"RESET"})});
      const receipt=await response.json().catch(()=>({}));
      if(context!==contextEpoch.current)return;
      if(!response.ok)throw new Error(receipt.message||receipt.error||t("Reset failed","No se pudo reiniciar"));
      if(receipt.success!==true||!Number.isInteger(receipt.viewpointsDeleted))throw new Error(t("Invalid test reset receipt.","Respuesta de reinicio inválida."));
      if(!await loadViewpoints(undefined,true)||!await loadHistory(undefined,true))throw new Error(t("Reset response received, but empty records could not be verified. Reload the viewpoints and report history.","Se recibió el reinicio, pero no se verificaron los registros vacíos. Recargue las vistas y el historial."));
      if(context!==contextEpoch.current)return;
      showToast(t("Lens test data reset; empty records verified.","Datos de prueba Lens reiniciados; registros vacíos verificados."));
    }catch(error){if(context===contextEpoch.current)setError(error instanceof Error?error.message:String(error));}
    finally{if(context===contextEpoch.current){actionLock.current=false;setResetting(false);}}
  };

  const repairChains = async () => {
    if (!canWrite || actionLock.current) return;
    actionLock.current = true;
    const context = contextEpoch.current;
    setRepairing(true);
    setError("");
    try {
      const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/repair-lifecycle`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
      });
      const d = await r.json().catch(() => ({}));
      if (context !== contextEpoch.current) return;
      if (!r.ok) { setError(d.message || d.error || "Repair failed"); return; }
      if (d.success !== true || !Number.isInteger(d.repaired) || !Number.isInteger(d.checked)) throw new Error(t("Invalid repair receipt.", "Respuesta de reparación inválida."));
      if (!await loadViewpoints()) throw new Error(t("Saved response received, but records could not be reopened. Reload before another action.", "Se recibió la respuesta de guardado, pero no se pudieron reabrir los registros. Recargue antes de otra acción."));
      if (context !== contextEpoch.current) return;
      showToast(t(
        `Repaired ${d.repaired} orphaned chain record(s); skipped ${d.skipped ?? 0} conflicting record(s)`,
        `Se repararon ${d.repaired} registro(s) huerfanos de cadena; se omitieron ${d.skipped ?? 0} registro(s) en conflicto`
      ));
    } catch (e) {
      if (context === contextEpoch.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (context === contextEpoch.current) { actionLock.current = false; setRepairing(false); }
    }
  };

  const toggleSelected = (id: number, checked: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };

  const openFloorCorrection = () => {
    if (selectedIds.size === 0) return;
    setFloorCorrectionError("");
    setFloorCorrectionPhase("input");
    setFloorCorrectionFloor(floorLevels[0] || floors[0] || "");
    setFloorCorrectionReason("");
    setFloorCorrectionOpen(true);
  };

  const submitFloorCorrection = async () => {
    if (!canWrite || actionLock.current) return;
    const context = contextEpoch.current;
    const floor = floorCorrectionFloor.trim();
    const reason = floorCorrectionReason.trim();
    if (selectedIds.size === 0) { setFloorCorrectionError(t("Select at least one viewpoint.", "Seleccione al menos una vista.")); return; }
    if (!floor) { setFloorCorrectionError(t("Select the correct floor.", "Seleccione el piso correcto.")); return; }
    if (!reason) { setFloorCorrectionError(t("A reason is required for audit history.", "Se requiere un motivo para el historial.")); return; }
    actionLock.current = true;
    setFloorCorrectionPhase("submitting");
    setFloorCorrectionError("");
    try {
      const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/batch-floor`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: Array.from(selectedIds), floor, reason }),
      });
      const d = await r.json().catch(() => ({}));
      if (context !== contextEpoch.current) return;
      if (!r.ok) {
        setFloorCorrectionPhase("input");
        setFloorCorrectionError(d.message || d.error || t("Floor correction failed.", "No se pudo corregir el piso."));
        return;
      }
      if (d.success !== true || !Number.isInteger(d.updated) || !Number.isInteger(d.matched)) throw new Error(t("Invalid floor correction receipt.", "Respuesta de corrección de piso inválida."));
      if (!await loadViewpoints()) throw new Error(t("Saved response received, but records could not be reopened. Reload before another action.", "Se recibió la respuesta de guardado, pero no se pudieron reabrir los registros. Recargue antes de otra acción."));
      if (context !== contextEpoch.current) return;
      setFloorCorrectionOpen(false);
      setFloorCorrectionPhase("input");
      setSelectedIds(new Set());
      showToast(t(
        `Corrected floor on ${d.updated ?? 0} viewpoint(s); checked ${d.expanded ?? d.matched ?? 0} chain-linked record(s)`,
        `Piso corregido en ${d.updated ?? 0} vista(s); se revisaron ${d.expanded ?? d.matched ?? 0} registro(s) de cadena`
      ));
    } catch (e) {
      if (context !== contextEpoch.current) return;
      setFloorCorrectionPhase("input");
      setFloorCorrectionError(e instanceof Error ? e.message : String(e));
    } finally {
      if (context === contextEpoch.current) actionLock.current = false;
    }
  };

  const openResponsibleCompany = () => {
    if (selectedIds.size === 0) return;
    setResponsibleError("");
    setResponsiblePhase("input");
    setResponsibleCompany(responsibleCompanies[0] || "");
    setResponsibleReason("");
    setResponsibleOpen(true);
  };

  const submitResponsibleCompany = async () => {
    if (!canWrite || actionLock.current) return;
    const context = contextEpoch.current;
    const company = responsibleCompany.trim();
    const reason = responsibleReason.trim();
    if (selectedIds.size === 0) { setResponsibleError(t("Select at least one viewpoint.", "Seleccione al menos una vista.")); return; }
    if (!company) { setResponsibleError(t("Responsible Company is required.", "La empresa responsable es obligatoria.")); return; }
    if (!reason) { setResponsibleError(t("A reason is required for audit history.", "Se requiere un motivo para el historial.")); return; }
    actionLock.current = true;
    setResponsiblePhase("submitting");
    setResponsibleError("");
    try {
      const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/batch-responsible-company`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: Array.from(selectedIds), responsibleCompany: company, reason }),
      });
      const d = await r.json().catch(() => ({}));
      if (context !== contextEpoch.current) return;
      if (!r.ok) {
        setResponsiblePhase("input");
        setResponsibleError(d.message || d.error || t("Responsible Company update failed.", "No se pudo actualizar la empresa responsable."));
        return;
      }
      if (d.success !== true || !Number.isInteger(d.updated) || !Number.isInteger(d.matched)) throw new Error(t("Invalid company update receipt.", "Respuesta de actualización de empresa inválida."));
      if (!await loadViewpoints()) throw new Error(t("Saved response received, but records could not be reopened. Reload before another action.", "Se recibió la respuesta de guardado, pero no se pudieron reabrir los registros. Recargue antes de otra acción."));
      if (context !== contextEpoch.current) return;
      setResponsibleOpen(false);
      setResponsiblePhase("input");
      setSelectedIds(new Set());
      setResponsibleCompanies(prev => prev.includes(company) ? prev : [...prev, company].sort((a, b) => a.localeCompare(b)));
      showToast(t(
        `Set Responsible Company on ${d.updated ?? 0} viewpoint(s); checked ${d.expanded ?? d.matched ?? 0} chain-linked record(s)`,
        `Empresa responsable aplicada en ${d.updated ?? 0} vista(s); se revisaron ${d.expanded ?? d.matched ?? 0} registro(s) de cadena`
      ));
    } catch (e) {
      if (context !== contextEpoch.current) return;
      setResponsiblePhase("input");
      setResponsibleError(e instanceof Error ? e.message : String(e));
    } finally {
      if (context === contextEpoch.current) actionLock.current = false;
    }
  };

  // Edit/Reassign/Void open a real modal (no native prompt/confirm). The modal
  // collects input, then submitAction drives a visible submitting -> success/error
  // state so a click never silently no-ops the way window.prompt could.
  const editViewpoint = (v: LensViewpoint) => {
    setActionError("");
    setActionPhase("input");
    setActionModal({ type: "edit", v, note: v.note || "", reason: "" });
  };

  const reassignViewpoint = (v: LensViewpoint) => {
    const list = trades.filter(x => x !== v.trade);
    if (list.length === 0) { setError(t("No other trade available to reassign to.", "No hay otra disciplina disponible para reasignar.")); return; }
    setActionError("");
    setActionPhase("input");
    setActionModal({ type: "reassign", v, trade: list[0], reason: "" });
  };

  const voidViewpoint = (v: LensViewpoint) => {
    setActionError("");
    setActionPhase("input");
    setActionModal({ type: "void", v, reason: "" });
  };

  const respondToIssue = (v: LensViewpoint) => {
    const clientRequestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(16).padStart(8, "0").slice(-8)}-0000-4000-8000-${Math.random().toString(16).slice(2).padEnd(12, "0").slice(0, 12)}`;
    setResponseError("");
    setResponsePhase("input");
    setResponseModal({ v, outcome: "cannot_complete", response: "", recommendedCompany: "", clientRequestId });
  };

  const submitIssueResponse = async () => {
    if (!responseModal || actionLock.current) return;
    const context = contextEpoch.current, draft = responseModal;
    if (draft.response.trim().length < 3) { setResponseError(t("Explain the response before sending it.", "Explique la respuesta antes de enviarla.")); return; }
    if (draft.outcome === "recommend_reassignment" && !draft.recommendedCompany.trim()) { setResponseError(t("Choose the company you recommend.", "Seleccione la empresa que recomienda.")); return; }
    actionLock.current = true; setResponsePhase("submitting"); setResponseError("");
    try {
      const response = await fetch(`${API}/projects/${projectId}/clash-reports/lens-next/issues/${draft.v.id}/responses`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ contractVersion: "lens-issue-response.v1", clientRequestId: draft.clientRequestId, mutationVersion: draft.v.mutationVersion ?? 1, outcome: draft.outcome, response: draft.response, recommendedCompany: draft.outcome === "recommend_reassignment" ? draft.recommendedCompany : null }),
      });
      const receipt = await response.json().catch(() => ({}));
      if (context !== contextEpoch.current) return;
      if (!response.ok) throw new Error(receipt.message || receipt.error || t("The response could not be saved.", "No se pudo guardar la respuesta."));
      if (receipt.success !== true || receipt.issue?.serverId !== draft.v.id || receipt.issue?.status !== "under_review") throw new Error(t("The server returned an invalid response receipt.", "El servidor devolvió una confirmación inválida."));
      if (!await loadViewpoints(draft.v.id)) throw new Error(t("Response saved, but the issue could not be reopened.", "La respuesta se guardó, pero no se pudo reabrir la incidencia."));
      if (context !== contextEpoch.current) return;
      setResponseModal(null); setResponsePhase("input");
      showToast(t("Response saved. The issue remains open for coordinator review.", "Respuesta guardada. La incidencia sigue abierta para revisión del coordinador."));
    } catch (error) {
      if (context === contextEpoch.current) { setResponsePhase("input"); setResponseError(error instanceof Error ? error.message : String(error)); }
    } finally { if (context === contextEpoch.current) actionLock.current = false; }
  };

  const reviewIssueResponse = (v: LensViewpoint, responseId: number) => {
    setReviewError(""); setReviewPhase("input");
    setReviewModal({ v, responseId, decision: "follow_up", reason: "", responsibleCompany: "" });
  };

  const submitResponseReview = async () => {
    if (!reviewModal || !canWrite || actionLock.current) return;
    const context = contextEpoch.current, draft = reviewModal;
    if (draft.reason.trim().length < 3) { setReviewError(t("Explain the coordinator decision.", "Explique la decisión del coordinador.")); return; }
    if (draft.decision === "reassign" && !draft.responsibleCompany.trim()) { setReviewError(t("Choose the new responsible company.", "Seleccione la nueva empresa responsable.")); return; }
    actionLock.current = true; setReviewPhase("submitting"); setReviewError("");
    try {
      const response = await fetch(`${API}/projects/${projectId}/clash-reports/lens-next/issues/${draft.v.id}/responses/review`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ contractVersion: "lens-issue-response-review.v1", responseId: draft.responseId, mutationVersion: draft.v.mutationVersion ?? 1, decision: draft.decision, reason: draft.reason, responsibleCompany: draft.decision === "reassign" ? draft.responsibleCompany : null }),
      });
      const receipt = await response.json().catch(() => ({}));
      if (context !== contextEpoch.current) return;
      if (!response.ok) throw new Error(receipt.message || receipt.error || t("The review could not be saved.", "No se pudo guardar la revisión."));
      if (receipt.success !== true || receipt.issue?.serverId !== draft.v.id || receipt.issue?.status === "under_review") throw new Error(t("The server returned an invalid review receipt.", "El servidor devolvió una confirmación de revisión inválida."));
      if (!await loadViewpoints(draft.v.id)) throw new Error(t("Review saved, but the issue could not be reopened.", "La revisión se guardó, pero no se pudo reabrir la incidencia."));
      if (context !== contextEpoch.current) return;
      setReviewModal(null); setReviewPhase("input");
      showToast(t("Coordinator decision saved and verified.", "Decisión del coordinador guardada y verificada."));
    } catch (error) {
      if (context === contextEpoch.current) { setReviewPhase("input"); setReviewError(error instanceof Error ? error.message : String(error)); }
    } finally { if (context === contextEpoch.current) actionLock.current = false; }
  };

  // Single submit path for Edit/Reassign/Void: always shows a submitting state,
  // then either a success toast + reload or an inline error inside the modal.
  // No native dialogs and no silent success - every click ends in a visible result.
  const submitAction = async () => {
    if (!actionModal||!canWrite||actionLock.current) return;
    const context=contextEpoch.current;
    const m = actionModal;
    if (m.type === "edit" && m.note.trim() === "") { setActionError(t("A note is required.", "La nota es requerida.")); return; }
    if (m.type === "reassign" && !trades.includes(m.trade)) { setActionError(t("Select a valid trade.", "Seleccione una disciplina valida.")); return; }
    actionLock.current=true;
    setActionError("");
    setActionPhase("submitting");
    try {
      const base = `${API}/projects/${projectId}/clash-reports/lens-viewpoints/${m.v.id}`;
      const call =
        m.type === "edit" ? { url: `${base}/edit`, method: "PATCH", body: { note: m.note, reason: m.reason } as Record<string, unknown> }
        : m.type === "reassign" ? { url: `${base}/reassign`, method: "POST", body: { trade: m.trade, reason: m.reason } as Record<string, unknown> }
        : { url: `${base}/void`, method: "POST", body: { reason: m.reason } as Record<string, unknown> };
      const r = await fetch(call.url, {
        method: call.method,
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(call.body),
      });
      if(context!==contextEpoch.current)return;
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setActionPhase("input");
        setActionError(d.message || d.error || t("The action failed. Please try again.", "La accion fallo. Intentelo de nuevo."));
        return;
      }
      const result=await r.json();if(result.success!==true||!Number.isSafeInteger(result.viewpoint?.id))throw new Error("Saved viewpoint response was invalid");
      if(!await loadViewpoints(result.viewpoint.id))throw new Error(t("Saved response received, but records could not be reopened. Reload before another action.","Respuesta guardada recibida, pero no se pudieron reabrir los registros. Recargue antes de otra acción."));
      if(context!==contextEpoch.current)return;
      setActionModal(null);
      setActionPhase("input");
      showToast(
        m.type === "edit" ? t("Viewpoint updated", "Vista actualizada")
        : m.type === "reassign" ? t("Viewpoint reassigned", "Vista reasignada")
        : t("Viewpoint voided", "Vista anulada")
      );
    } catch (e) {
      if(context===contextEpoch.current){setActionPhase("input");setActionError(e instanceof Error ? e.message : String(e));}
    }
    finally{if(context===contextEpoch.current)actionLock.current=false;}
  };

  const createRfi = (v: LensViewpoint) => {
    const params = new URLSearchParams();
    if (v.note) params.set("note", v.note);
    if (v.trade) params.set("trade", v.trade);
    if (v.floor) params.set("floor", v.floor);
    if (v.displayId) params.set("ref", v.displayId);
    setLoc(`/projects/${projectId}/rfis?${params.toString()}`);
  };

  // Try to drive Navisworks directly via the local plugin; if it does not
  // respond (not running / times out), fall back to the manual-search modal.
  // The platform is HTTPS and the plugin is a plain HTTP server on localhost
  // without CORS / Private Network Access headers, so a regular (CORS) fetch is
  // rejected by the browser before the request is even acted on. Use no-cors:
  // the GET still reaches the plugin and drives Navisworks; the opaque response
  // cannot be read, so a fetch that resolves means the plugin received it (jump
  // Open through the authenticated Lens Next contract. Never call the retired
  // localhost endpoint or resolve a row by a display label.
  const jumpToViewpoint = async (v: LensViewpoint) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const session = await bootstrapLensNextBridgeSession(fetch, ctrl.signal);
      const bridgeClient = createLensNextBridgeClient({ sessionToken: session.token });
      if (!token) throw new Error(t("Your BIMLog session is no longer authenticated.", "Su sesion BIMLog ya no esta autenticada."));
      const apiClient = createLensNextApiClient({ token });
      let context = await bridgeClient.loadProjectContext(ctrl.signal);
      if (context.projectId === null) context = await bridgeClient.bindProject(projectId, "explicit-user-selection", ctrl.signal);
      if (context.projectId !== projectId) throw new Error(t("The active Navisworks model is bound to a different BIMLog project.", "El modelo activo de Navisworks esta vinculado a otro proyecto BIMLog."));
      const issue = (await apiClient.loadIssues(projectId, ctrl.signal)).find(candidate => candidate.identity.serverId === v.id);
      if (!issue) throw new Error(t("The BIMLog viewpoint no longer exists.", "La vista BIMLog ya no existe."));
      await openBimlogWorkingView({ apiClient, bridgeClient }, issue, context, ctrl.signal);
      setPluginConnected(true);
      showToast(t("Opened BIMLog Working View in Navisworks", "Vista de trabajo BIMLog abierta en Navisworks"));
    } catch (error) {
      setPluginConnected(false);
      showToast(error instanceof Error ? error.message : t("Lens Next could not open the Working View.", "Lens Next no pudo abrir la vista de trabajo."));
      setJumpTarget(v);
    } finally {
      clearTimeout(timer);
    }
  };

  const copyJumpId = async (v: LensViewpoint) => {
    const id = v.displayId || v.viewpointId;
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      /* clipboard unavailable - the ID is still shown in the modal to search for */
    }
    setCopiedId(v.id);
    setTimeout(() => setCopiedId(c => (c === v.id ? null : c)), 2500);
  };

  // Lazily fetch the revision chain + activity events the first time a row's
  // history panel is opened; cached thereafter for the life of the view.
  const toggleHistory = async (id: number) => {
    const willOpen = !historyOpen[id];
    setHistoryOpen(p => ({ ...p, [id]: willOpen }));
    if (willOpen && (!historyData[id]||historyData[id]==="error")) {
      const context=contextEpoch.current;
      setHistoryData(p => ({ ...p, [id]: "loading" }));
      try {
        const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/${id}/history`, { headers });
        if (r.ok) {
          const d = await r.json();
          if(context!==contextEpoch.current)return;
          if(d.success!==true||!Array.isArray(d.chain)||!Array.isArray(d.events)||!Array.isArray(d.responses))throw new Error("Invalid revision history");
          setHistoryData(p => ({ ...p, [id]: { chain: d.chain ?? [], events: d.events ?? [], responses: d.responses ?? [] } }));
        } else {
          if(context===contextEpoch.current)setHistoryData(p => ({ ...p, [id]: "error" }));
        }
      } catch {
        if(context===contextEpoch.current)setHistoryData(p => ({ ...p, [id]: "error" }));
      }
    }
  };

  const uniq = (vals: (string | null | undefined)[]) =>
    Array.from(new Set(vals.filter((x): x is string => !!x))).sort();
  const trades = mergeLensTradeOptions([...viewpoints.map(v => v.trade), ...customTrades]);
  const floors = uniq(viewpoints.map(v => v.floor));
  const correctionFloorOptions = uniq([...floorLevels, ...floors]);
  const reportTypes = uniq(viewpoints.map(v => v.reportType));

  const filtered = viewpoints
    .filter(v => fTrade === "all" || v.trade === fTrade)
    .filter(v => fFloor === "all" || v.floor === fFloor)
    .filter(v => fReportType === "all" || v.reportType === fReportType)
    .filter(v => fStatus === "all" || v.status === fStatus)
    .filter(v => lifecycleScope === "all" || (v.lifecycleStatus ?? "active") === "active");
  const filteredIds = filtered.map(v => v.id);
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every(id => selectedIds.has(id));
  const lensCurrentViewSummary = [
    `${t("Trade", "Disciplina")}: ${fTrade === "all" ? t("All", "Todas") : fTrade}`,
    `${t("Floor", "Piso")}: ${fFloor === "all" ? t("All", "Todos") : fFloor}`,
    `${t("Report Type", "Tipo de Reporte")}: ${fReportType === "all" ? t("All", "Todos") : fReportType}`,
    `${t("Status", "Estado")}: ${fStatus === "all" ? t("All", "Todos") : lensStatusLabel(fStatus)}`,
    `${t("State", "Estado de registro")}: ${lifecycleScope === "active" ? t("Current only", "Solo actuales") : t("All lifecycle records", "Todos los registros de ciclo")}`,
    `${t("ID", "ID")}: ${idFormatView === "code" ? t("Trade-Floor-Seq", "Disciplina-Piso-Secuencia") : t("Display ID", "ID visible")}`,
    `${t("Columns", "Columnas")}: ${[showGroupCol ? t("Group", "Grupo") : "", showLifecycleCol ? t("State", "Estado") : "", showRevisionCol ? t("Revision", "Revision") : ""].filter(Boolean).join(", ") || t("Standard", "Estandar")}`,
    ...(error && !viewpoints.length ? [] : [`${t("Visible", "Visible")}: ${filtered.length}/${viewpoints.length}`]),
  ];
  const pendingExportRows = viewpoints
    .filter(v => form.fTrade === "all" || v.trade === form.fTrade)
    .filter(v => form.fFloor === "all" || v.floor === form.fFloor)
    .filter(v => form.fReportType === "all" || v.reportType === form.fReportType)
    .filter(v => form.fStatus === "all" || v.status === form.fStatus)
    .filter(v => form.fPriority === "all" || String(v.priority ?? "") === String(form.fPriority))
    .filter(v => form.includeResolved || v.status !== "resolved")
    .filter(v => form.includeNonActive || (v.lifecycleStatus ?? "active") === "active");
  const lensPendingExportSummary = [
    `${t("Trade", "Disciplina")}: ${form.fTrade === "all" ? t("All", "Todas") : form.fTrade}`,
    `${t("Floor", "Piso")}: ${form.fFloor === "all" ? t("All", "Todos") : form.fFloor}`,
    `${t("Report Type", "Tipo de Reporte")}: ${form.fReportType === "all" ? t("All", "Todos") : form.fReportType}`,
    `${t("Priority", "Prioridad")}: ${form.fPriority === "all" ? t("All", "Todas") : `P${form.fPriority}`}`,
    `${t("Status", "Estado")}: ${form.fStatus === "all" ? t("All", "Todos") : lensStatusLabel(form.fStatus)}`,
    `${t("State", "Estado de registro")}: ${form.includeNonActive ? t("All lifecycle records", "Todos los registros de ciclo") : t("Current only", "Solo actuales")}`,
    `${t("ID", "ID")}: ${form.idFormat === "code" ? t("Trade-Floor-Seq", "Disciplina-Piso-Secuencia") : t("Display ID", "ID visible")}`,
    `${t("Columns", "Columnas")}: ${[form.showGroupIds ? t("Group", "Grupo") : "", form.showLifecycleState ? t("State", "Estado") : "", form.showRevisionColumn ? t("Revision", "Revision") : ""].filter(Boolean).join(", ") || t("Standard", "Estandar")}`,
    `${t("Export rows", "Filas de exportacion")}: ${pendingExportRows.length}/${viewpoints.length}`,
  ];

  // Summary counts respect the trade/floor/report-type filters but ignore the lifecycle
  // scope so the strip can show the full Active/Superseded/Voided breakdown at once.
  const statsBase = viewpoints
    .filter(v => fTrade === "all" || v.trade === fTrade)
    .filter(v => fFloor === "all" || v.floor === fFloor)
    .filter(v => fReportType === "all" || v.reportType === fReportType);
  const lc = (s: string) => statsBase.filter(v => (v.lifecycleStatus ?? "active") === s).length;
  const activeStats = statsBase.filter(v => (v.lifecycleStatus ?? "active") === "active");
  const st = (s: string) => activeStats.filter(v => v.status === s).length;

  // Column count for the full-width expansion rows - keep in lockstep with the
  // dynamic columns rendered in the table header/body below.
  const colCount = 11 + (canWrite ? 1 : 0) + (showGroupCol ? 1 : 0) + (showLifecycleCol ? 1 : 0) + (showRevisionCol ? 1 : 0);

  const lastSynced = viewpoints.reduce<string | null>((max, v) => {
    if (!v.capturedAt) return max;
    if (!max || new Date(v.capturedAt) > new Date(max)) return v.capturedAt;
    return max;
  }, null);

  useEffect(() => {
    if (!focusViewpointId || viewpoints.length === 0) return;
    const timer = window.setTimeout(() => {
      const row = document.querySelector(`[data-lens-viewpoint-id="${focusViewpointId}"]`) as HTMLElement | null;
      if (!row) return;
      row.scrollIntoView({ block: "center" });
      row.style.outline = "3px solid #2563EB";
      row.style.outlineOffset = "-3px";
    }, 0);
    return () => window.clearTimeout(timer);
  }, [focusViewpointId, viewpoints]);

  const exportExcel = async () => {
    if (exportLock.current) return;
    exportLock.current = true;
    const context = contextEpoch.current;
    setExporting(true);
    setError("");
    const params = new URLSearchParams({
      trade: fTrade,
      floor: fFloor,
      reportType: fReportType,
      status: fStatus,
      lifecycleScope,
    });
    try {
      const response = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/export-excel?${params}`, { headers });
      if (!response.ok) throw new Error(`Export failed (${response.status})`);
      if (!response.headers.get("content-type")?.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")) throw new Error(t("Invalid Excel export response.", "Respuesta de exportación Excel inválida."));
      const blob = await response.blob();
      if (context !== contextEpoch.current) return;
      if (!blob.size) throw new Error(t("The Excel export is empty.", "La exportación Excel está vacía."));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Lens-Viewpoints-${projectId}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      if (context === contextEpoch.current) setError(err instanceof Error ? err.message : t("Excel export failed. Please try again.", "La exportacion a Excel fallo. Intente de nuevo."));
    } finally {
      if (context === contextEpoch.current) { exportLock.current = false; setExporting(false); }
    }
  };

  const loadHistory = async (deletedId?: number,expectEmpty=false) => {
    const context=contextEpoch.current;
    const request=++reportHistoryRequest.current;
    setReportHistoryLoading(true);
    setReportHistoryError("");
    try {
      const response=await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/reports`,{headers});
      const data=await response.json().catch(()=>({}));
      if(context!==contextEpoch.current||request!==reportHistoryRequest.current)return false;
      if(!response.ok)throw new Error(data.message||data.error||t("Unable to load report history.","No se pudo cargar el historial de reportes."));
      if(data.projectId!==projectId||!Array.isArray(data.reports)||data.reports.some((row:LensReport)=>!Number.isSafeInteger(row.id)||typeof row.reportNumber!=="string"))throw new Error(t("Invalid report history response.","Respuesta de historial inválida."));
      if(deletedId!==undefined&&data.reports.some((row:LensReport)=>row.id===deletedId))throw new Error(t("Deleted report is still present. Reload history.","El reporte eliminado sigue presente. Recargue el historial."));
      if(expectEmpty&&data.reports.length)throw new Error(t("Reset report history is not empty. Reload before continuing.","El historial no está vacío. Recargue antes de continuar."));
      setHistory(data.reports);
      return true;
    } catch(error) {
      if(context===contextEpoch.current&&request===reportHistoryRequest.current){setHistory([]);setReportHistoryError(error instanceof Error?error.message:String(error));}
      return false;
    } finally {
      if(context===contextEpoch.current&&request===reportHistoryRequest.current)setReportHistoryLoading(false);
    }
  };
  useEffect(()=>{setHistory([]);setDeletingReport(null);void loadHistory();},[projectId,token]);

  const onLogoFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setForm(f => ({ ...f, logoDataUrl: String(reader.result) }));
    reader.readAsDataURL(file);
  };

  const exportPdf = async () => {
    if (pdfLock.current) return;
    pdfLock.current=true;
    const context=contextEpoch.current;
    setReportError("");
    setGenerating(true);
    try {
      const r = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/report`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: form.companyName,
          logoDataUrl: form.logoDataUrl || undefined,
          preparedByName: form.preparedByName,
          preparedByTitle: form.preparedByTitle,
          reportDate: form.reportDate,
          submittedTo: form.submittedTo,
          watermarkType: form.watermarkType,
          showHealthScore: form.showHealthScore,
          isExecutiveOnePager: form.isExecutiveOnePager,
          includeCaptureAppendix: form.includeCaptureAppendix,
          idFormat: form.idFormat,
          includeNonActive: form.includeNonActive,
          includeResolved: form.includeResolved,
          showGroupIds: form.showGroupIds,
          showLifecycleState: form.showLifecycleState,
          showRevisionColumn: form.showRevisionColumn,
          includeAuditRecords: form.includeAuditRecords,
          includeReportHistory: form.includeReportHistory,
          includeRevisionHistory: form.includeRevisionHistory,
          filters: { priority: form.fPriority, status: form.fStatus, floor: form.fFloor, trade: form.fTrade, reportType: form.fReportType },
        }),
      });
      if (context !== contextEpoch.current) return;
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setReportError(d.message || d.error || t("Failed to generate report", "No se pudo generar el reporte"));
        return;
      }
      if (!r.headers.get("content-type")?.includes("application/pdf") || !r.headers.get("X-Lens-Report-Number") || !/^[a-f0-9]{64}$/i.test(r.headers.get("X-Lens-Report-Hash") || "")) throw new Error(t("Invalid PDF report receipt. No download was started.", "Respuesta de reporte PDF inválida. No se inició la descarga."));
      const blob = await r.blob();
      if (context !== contextEpoch.current) return;
      if (!blob.size) throw new Error(t("The PDF report is empty.", "El reporte PDF está vacío."));
      const cd = r.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="([^"]+)"/);
      const fname = m ? m[1] : `Lens-Report-${projectId}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url),1000);
      setReportModalOpen(false);
      showToast(t("Report generated", "Reporte generado"));
      loadHistory();
    } catch (e) {
      if (context === contextEpoch.current) setReportError(e instanceof Error ? e.message : String(e));
    } finally {
      if (context === contextEpoch.current) {pdfLock.current=false;setGenerating(false);}
    }
  };

  const selStyle = { border: "1px solid #D1D5DB", borderRadius: 6, padding: "6px 10px", fontSize: 13 } as const;
  const saveTrade = async () => {
    if(!canWrite||actionLock.current)return;
    const context=contextEpoch.current;
    const name = newTrade.trim().replace(/\s+/g, " ");
    if (name.length < 2) { setTradeError(t("Enter a trade name.", "Ingrese una disciplina.")); return; }
    actionLock.current=true;
    setTradeSaving(true); setTradeError("");
    try {
      const response = await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/trades`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      const body = await response.json().catch(() => ({}));
      if(context!==contextEpoch.current)return;
      if (!response.ok) throw new Error(body.message || body.error || t("Could not save trade.", "No se pudo guardar la disciplina."));
      if(body.success!==true||body.projectId!==projectId||!Number.isSafeInteger(body.trade?.id)||typeof body.trade?.name!=="string"||body.trade.name.toLocaleLowerCase("en-US")!==name.toLocaleLowerCase("en-US"))throw new Error(t("Invalid saved trade receipt.","Respuesta de disciplina guardada inválida."));
      const saved=body.trade.name;
      const request=++catalogRequest.current;
      const reopened=await fetch(`${API}/projects/${projectId}/clash-reports/lens-viewpoints/responsible-companies`,{headers});
      const catalog=await reopened.json().catch(()=>({}));
      if(context!==contextEpoch.current)return;
      if(request!==catalogRequest.current||!reopened.ok||catalog.success!==true||catalog.projectId!==projectId||!Array.isArray(catalog.trades)||!catalog.trades.every((value:unknown)=>typeof value==="string")||!catalog.trades.includes(saved))throw new Error(t("Trade saved, but its project catalog could not be reopened. Retry to verify the saved trade.","Disciplina guardada, pero no se pudo reabrir el catálogo. Reintente para verificarla."));
      setCustomTrades(catalog.trades);
      setFTrade(saved); setNewTrade("");
      showToast(t(`${saved} is available for later use.`, `${saved} quedo disponible para uso posterior.`));
    } catch (err) { if(context===contextEpoch.current)setTradeError(err instanceof Error ? err.message : String(err)); }
    finally { if(context===contextEpoch.current){actionLock.current=false;setTradeSaving(false);} }
  };

  return (
    <div>
      <div className="lens-current-view-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 320px" }}>
          <h2 style={{ fontWeight: 700, fontSize: 18, margin: 0 }}>{t("Lens Viewpoints", "Vistas Lens")}</h2>
          <p style={{ margin: "4px 0 0", color: "#6B7280", fontSize: 13 }}>
            {t("Last synced", "Ultima sincronizacion")}: {fmtCaptured(lastSynced)}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12, color: "#6B7280" }}>
            <span style={{
              width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
              background: pluginConnected === null ? "#D1D5DB" : pluginConnected ? "#16A34A" : "#9CA3AF",
            }} />
            {pluginConnected === null
              ? t("Checking plugin...", "Comprobando plugin...")
              : pluginConnected
                ? t("Plugin connected", "Plugin conectado")
                : t("Plugin not connected", "Plugin no conectado")}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8, flex: "0 1 auto" }}>
          <PrintPdfButton lang={lang} onClick={openReportModal} disabled={loading} className="lens-current-view-print shrink-0" currentViewSummary={lensCurrentViewSummary} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn btn-sm btn-outline" onClick={exportExcel} disabled={exporting} aria-busy={exporting}
            title={t("Download the current Lens table as an Excel register", "Descargar la tabla Lens actual como registro Excel")}
            style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Download size={14} /> {t("Lens Register Excel", "Excel del registro Lens")}
          </button>
          {canWrite && (
            <button
              className="btn btn-sm btn-outline"
              onClick={repairChains}
              disabled={repairing} aria-busy={repairing}
              title={t("Repair orphaned revision chains if stale Navisworks metadata marked current rows as superseded", "Reparar cadenas huerfanas si metadatos antiguos de Navisworks marcaron filas vigentes como reemplazadas")}
              style={{ display: "flex", alignItems: "center", gap: 6, color: "#1D4ED8", borderColor: "#93C5FD" }}
            >
              <Wrench size={14} /> {t("Repair Chains", "Reparar Cadenas")}
            </button>
          )}
          {canWrite && (
            <button
              className="btn btn-sm btn-outline"
              onClick={resetTestData}
              disabled={resetting} aria-busy={resetting}
              title={t("Testing only: clears Lens viewpoints, counters, reports, and revision history for this project", "Solo pruebas: borra vistas Lens, contadores, reportes e historial de revisiones de este proyecto")}
              style={{ display: "flex", alignItems: "center", gap: 6, color: "#B45309", borderColor: "#F59E0B" }}
            >
              <RefreshCw size={14} /> {t("Reset Test Data", "Reiniciar Pruebas")}
            </button>
          )}
        </div>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151", cursor: "pointer", background: "#F8FAFC", border: "1px solid #E5E7EB", borderRadius: 8, padding: "6px 10px" }} title={t("Turn workflow guidance on or off for this project", "Activar o desactivar la guia de uso para este proyecto")}>
          <HelpCircle size={14} />
          <input type="checkbox" checked={showGuidance} onChange={e => setShowGuidance(e.target.checked)} />
          {t("Guidance", "Guia")}: {showGuidance ? t("On", "Activa") : t("Off", "Inactiva")}
        </label>
        </div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "-4px 0 14px" }}>
        {lensCurrentViewSummary.map(part => (
          <span key={part} style={{ display: "inline-flex", border: "1px solid #BFDBFE", background: "#EFF6FF", color: "#1E3A5F", borderRadius: 6, padding: "4px 7px", fontSize: 11, fontWeight: 800 }}>
            {part}
          </span>
        ))}
      </div>


      {showGuidance && (
        <div style={{ background: "#EFF6FF", border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 12px", marginBottom: 14, color: "#1E3A5F", fontSize: 12, lineHeight: 1.45 }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>{t("Lens workflow guidance", "Guia de flujo Lens")}</div>
          <div>{t("Sync new Navisworks viewpoints first. Then Edit, Reassign, or Void from the platform or plugin. Current rows stay in Active only; superseded and voided records appear when Show is set to All revisions.", "Sincroniza primero las vistas nuevas de Navisworks. Luego edita, reasigna o anula desde la plataforma o el plugin. Las filas vigentes aparecen en Solo activas; los registros reemplazados y anulados aparecen al cambiar Mostrar a Todas las revisiones.")}</div>
          <div style={{ marginTop: 4 }}>{t("Use the Guidance checkbox in the header to turn these instructions on or off.", "Usa la casilla Guia en el encabezado para activar o desactivar estas instrucciones.")}</div>
        </div>
      )}

      <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
        <select value={fTrade} onChange={e => setFTrade(e.target.value)} style={selStyle}>
          <option value="all">{t("All Trades", "Todas las Disciplinas")}</option>
          {trades.map(x => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={fFloor} onChange={e => setFFloor(e.target.value)} style={selStyle}>
          <option value="all">{t("All Floors", "Todos los Pisos")}</option>
          {floors.map(x => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={fReportType} onChange={e => setFReportType(e.target.value)} style={selStyle}>
          <option value="all">{t("All Report Types", "Todos los Tipos")}</option>
          {reportTypes.map(x => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={fStatus} onChange={e => setFStatus(e.target.value)} style={selStyle}>
          <option value="all">{t("All Statuses", "Todos los Estados")}</option>
          {LENS_STATUS_ORDER.map(x => <option key={x} value={x}>{lensStatusLabel(x)}</option>)}
        </select>
        {canWrite && (
          <form onSubmit={e => { e.preventDefault(); void saveTrade(); }} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <input value={newTrade} onChange={e => setNewTrade(e.target.value)} maxLength={80}
              aria-label={t("New reusable trade", "Nueva disciplina reutilizable")}
              placeholder={t("Add trade…", "Agregar disciplina…")} style={{ ...selStyle, minWidth: 150 }} />
            <button type="submit" className="btn btn-sm btn-outline" disabled={tradeSaving || newTrade.trim().length < 2}>
              {tradeSaving ? t("Saving…", "Guardando…") : t("Add trade", "Agregar disciplina")}
            </button>
          </form>
        )}
      </div>
      {tradeError && <div role="alert" style={{ color: "#B91C1C", fontSize: 12, margin: "-8px 0 12px" }}>{tradeError}</div>}

      <div style={{ display: "flex", gap: 14, marginBottom: 14, flexWrap: "wrap", alignItems: "center", background: "#F8FAFC", border: "1px solid #E5E7EB", borderRadius: 8, padding: "8px 12px" }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: "#6B7280", textTransform: "uppercase" }}>{t("View", "Vista")}</span>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151" }}>
          {t("Show", "Mostrar")}
          <select value={lifecycleScope} onChange={e => setViewOpts(o => ({ ...o, lifecycleScope: e.target.value }))} style={selStyle}>
            <option value="active">{t("Active only", "Solo activas")}</option>
            <option value="all">{t("All revisions", "Todas las revisiones")}</option>
          </select>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151" }}>
          {t("ID", "ID")}
          <select value={idFormatView} onChange={e => setViewOpts(o => ({ ...o, idFormatView: e.target.value }))} style={selStyle}>
            <option value="displayId">{t("Display ID", "ID de visualizacion")}</option>
            <option value="code">{t("Trade-Floor-Seq", "Disciplina-Piso-Sec")}</option>
          </select>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151", cursor: "pointer" }}>
          <input type="checkbox" checked={showGroupCol} onChange={e => setViewOpts(o => ({ ...o, showGroupCol: e.target.checked }))} />
          {t("Group", "Grupo")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151", cursor: "pointer" }}>
          <input type="checkbox" checked={showLifecycleCol} onChange={e => setViewOpts(o => ({ ...o, showLifecycleCol: e.target.checked }))} />
          {t("State", "Estado")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#374151", cursor: "pointer" }}>
          <input type="checkbox" checked={showRevisionCol} onChange={e => setViewOpts(o => ({ ...o, showRevisionCol: e.target.checked }))} />
          {t("Revision", "Revision")}
        </label>
      </div>

      {updatesAvailable && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap",
          background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 14px", marginBottom: 14 }}>
          <span style={{ fontSize: 13, color: "#92400E" }}>
            {t("New viewpoints are available - Click to refresh", "Hay nuevas vistas disponibles - Haga clic para actualizar")}
          </span>
          <button onClick={refreshViewpoints}
            style={{ display: "flex", alignItems: "center", gap: 6, background: "#F59E0B", border: "none", borderRadius: 6,
              padding: "6px 12px", fontSize: 12, fontWeight: 700, color: "white", cursor: "pointer", flexShrink: 0 }}>
            <RefreshCw size={14} /> {t("Refresh", "Actualizar")}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" style={{ background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: 8, padding: "10px 14px", color: "#DC2626", fontSize: 13, marginBottom: 14 }}>
          <div>{error}</div>
          {!loading && viewpoints.length === 0 && <p>{t("Viewpoint count unavailable. Retry before syncing or making changes.", "Cantidad de vistas no disponible. Vuelve a cargar antes de sincronizar o hacer cambios.")}</p>}
          <button className="btn btn-sm btn-outline" disabled={loading||actionPhase==="submitting"} onClick={()=>void loadViewpoints()}>{t("Reload saved viewpoints","Recargar vistas guardadas")}</button>
        </div>
      )}

      {!loading && viewpoints.length > 0 && (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", marginBottom: 14, padding: "8px 14px", background: "#F8FAFC", border: "1px solid #E5E7EB", borderRadius: 8, fontSize: 12, color: "#374151" }}>
          <span style={{ fontWeight: 700, color: "#1E3A5F" }}>{activeStats.length} {t("active", "activas")}</span>
          <span style={{ color: "#6B7280" }}>
            {t("Open", "Abiertas")} {st("open")} - {t("Follow Up", "Seguimiento")} {st("follow_up")} - {t("Waiting", "Esperando")} {st("waiting_design")} - {t("Under Review", "En revisión")} {st("under_review")} - {t("Approved", "Aprobadas")} {st("approved")} - {t("Resolved", "Resueltas")} {st("resolved")}
          </span>
          <span style={{ marginLeft: "auto", color: "#92400E" }}>{t("Superseded", "Reemplazadas")} {lc("superseded")}</span>
          <span style={{ color: "#6B7280" }}>{t("Voided", "Anuladas")} {lc("voided")}</span>
        </div>
      )}

      {canWrite && selectedIds.size > 0 && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 14, padding: "8px 14px", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, fontSize: 12, color: "#92400E" }}>
          <span>{t("Selected Lens viewpoints", "Vistas Lens seleccionadas")}: <strong>{selectedIds.size}</strong></span>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              className="btn btn-sm btn-primary"
              onClick={openFloorCorrection}
              style={{ fontSize: 12, padding: "6px 12px", display: "flex", alignItems: "center", gap: 6, background: "#2563EB", borderColor: "#2563EB", color: "white" }}
            >
              <CheckCircle2 size={14} /> {t("Correct Floor", "Corregir Piso")}
            </button>
            <button
              className="btn btn-sm btn-primary"
              onClick={openResponsibleCompany}
              style={{ fontSize: 12, padding: "6px 12px", display: "flex", alignItems: "center", gap: 6, background: "#2563EB", borderColor: "#2563EB", color: "white" }}
            >
              <CheckCircle2 size={14} /> {t("Responsible Company", "Empresa Responsable")}
            </button>
            <button className="btn btn-sm btn-outline" onClick={() => setSelectedIds(new Set())} style={{ fontSize: 11, padding: "4px 10px" }}>{t("Clear selection", "Limpiar seleccion")}</button>
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: "center", padding: 40, color: "#6B7280" }}>{t("Loading...", "Cargando...")}</div>
      ) : error && viewpoints.length === 0 ? null : viewpoints.length === 0 ? (
        <div style={{ textAlign: "center", padding: 60, color: "#9CA3AF" }}>
          <FileText size={40} color="#D1D5DB" style={{ display: "block", margin: "0 auto 12px" }} />
          <div style={{ fontSize: 13, maxWidth: 460, margin: "0 auto" }}>
            {t(
              "No Lens Next viewpoints are synced yet. Use Lens Next in Navisworks to capture and synchronize viewpoints.",
              "Aún no hay vistas de Lens Next sincronizadas. Usa Lens Next en Navisworks para capturar y sincronizar vistas."
            )}
          </div>
        </div>
      ) : (
        <div className="lens-table-scroll" style={{ background: "white", border: "1px solid #E5E7EB", borderRadius: 10, overflowX: "auto", overflowY: "scroll", maxHeight: "70vh" }}>
          <style>{`
            .lens-table-scroll::-webkit-scrollbar { width: 12px; height: 12px; }
            .lens-table-scroll::-webkit-scrollbar-track { background: #F1F1F1; border-radius: 8px; }
            .lens-table-scroll::-webkit-scrollbar-thumb { background: #9CA3AF; border-radius: 8px; border: 2px solid #F1F1F1; }
            .lens-table-scroll::-webkit-scrollbar-thumb:hover { background: #6B7280; }
            .lens-table-scroll::-webkit-scrollbar-corner { background: #F1F1F1; }
            .lens-table-scroll { scrollbar-color: #9CA3AF #F1F1F1; scrollbar-width: thin; }
          `}</style>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#1E3A5F" }}>
                {canWrite && (
                  <th style={{ padding: "8px 10px", width: 34 }}>
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      disabled={filteredIds.length === 0}
                      onChange={e => setSelectedIds(prev => {
                        const next = new Set(prev);
                        filteredIds.forEach(id => e.target.checked ? next.add(id) : next.delete(id));
                        return next;
                      })}
                      title={t("Select all visible rows", "Seleccionar filas visibles")}
                    />
                  </th>
                )}
                {[
                  "ID",
                  ...(showGroupCol ? ["Group"] : []),
                  ...(showLifecycleCol ? ["State"] : []),
                  ...(showRevisionCol ? ["Rev"] : []),
                  "Priority", "Trade", "Responsible Company", "Report Type", "Floor", "Note", "Status", "Captured", "Issue Age", "Actions",
                ].map(h => (
                  <th key={h} title={HEADER_TIPS[h] || undefined} style={{ padding: "8px 10px", fontSize: 10, fontWeight: 700, color: "white", textAlign: "left", textTransform: "uppercase", whiteSpace: "nowrap", cursor: HEADER_TIPS[h] ? "help" : undefined }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map(v => (
                <Fragment key={v.id}>
                  <tr data-lens-viewpoint-id={v.id} style={{ borderTop: "1px solid #F3F4F6", verticalAlign: "top" }}>
                    {canWrite && (
                      <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(v.id)}
                          onChange={e => toggleSelected(v.id, e.target.checked)}
                          title={t("Select this viewpoint for batch correction", "Seleccionar esta vista para correccion por lote")}
                        />
                      </td>
                    )}
                    <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                      <span style={{ padding: "2px 8px", borderRadius: 6, fontSize: 11, fontWeight: 700, background: "#DBEAFE", color: "#1D4ED8" }}>
                        {idFormatView === "code" ? viewpointCode(v) : (v.displayId || v.viewpointId || "-")}
                      </span>
                      {v.supersedesCode && (
                        <div style={{ marginTop: 3, fontSize: 10, color: "#6B7280", whiteSpace: "nowrap" }}
                          title={t("This viewpoint supersedes (replaced) an earlier one", "Esta vista reemplaza a una anterior")}>
                          {"<- "}{t("supersedes", "reemplaza a")} {v.supersedesCode}
                        </div>
                      )}
                    </td>
                    {showGroupCol && (
                      <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                        {v.issueGroupId ? (
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() => setGroupOpen(p => ({ ...p, [v.id]: !p[v.id] }))}
                            title={t("Show related viewpoints in this issue group", "Mostrar vistas relacionadas de este grupo")}
                            style={{ fontSize: 10, padding: "2px 8px", display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            <Layers size={11} /> G:{groupToken(v.issueGroupId)}
                          </button>
                        ) : <span style={{ color: "#9CA3AF" }}>-</span>}
                      </td>
                    )}
                    {showLifecycleCol && (
                      <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                        {(() => {
                          // Shared field-set contract: "active" is the unmarked default
                          // state - only superseded/voided get a visible marker, matching
                          // how the plugin should surface state in its own UI.
                          const ls = v.lifecycleStatus || "active";
                          if (ls === "active") return <span style={{ color: "#9CA3AF" }}>-</span>;
                          const b = LIFECYCLE_BADGE[ls];
                          return b
                            ? <span style={{ padding: "2px 8px", borderRadius: 6, fontSize: 10, fontWeight: 700, background: b.bg, color: b.text }}>{b.label}</span>
                            : <span style={{ fontSize: 12, color: "#6B7280" }}>{ls}</span>;
                        })()}
                      </td>
                    )}
                    {showRevisionCol && (
                      <td style={{ padding: "8px 10px", whiteSpace: "nowrap", fontSize: 12, fontWeight: 700, color: "#1E3A5F" }}>
                        {(v.revisionNumber ?? 1) > 1 ? `${t("Rev", "Rev")} ${v.revisionNumber}` : <span style={{ fontWeight: 400, color: "#9CA3AF" }}>-</span>}
                      </td>
                    )}
                    <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}><LensPBadge p={v.priority} /></td>
                    <td style={{ padding: "8px 10px", fontSize: 12 }}>{v.trade || "-"}</td>
                    <td style={{ padding: "8px 10px", fontSize: 12 }}>{v.responsibleCompany || "-"}</td>
                    <td style={{ padding: "8px 10px", fontSize: 12 }}>{v.reportType || "-"}</td>
                    <td style={{ padding: "8px 10px", fontSize: 12 }}>{v.floor || "-"}</td>
                    <td style={{ padding: "8px 10px", fontSize: 12, minWidth: 240, maxWidth: 420 }}>
                      <div style={{ color: "#111827" }}>{v.note || "-"}</div>
                      <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 2 }}>{v.viewpointId}</div>
                    </td>
                    <td style={{ padding: "8px 10px" }}>
                      <select
                        value={LENS_STATUS[v.status] ? v.status : "open"}
                        onChange={e => updateStatus(v.id, e.target.value)}
                        disabled={!canWrite}
                        style={{
                          border: "1px solid #D1D5DB", borderRadius: 20, fontSize: 11, padding: "2px 8px", fontWeight: 700,
                          cursor: canWrite ? "pointer" : "default",
                          background: (LENS_STATUS[v.status] ?? LENS_STATUS.open).bg,
                          color: (LENS_STATUS[v.status] ?? LENS_STATUS.open).text,
                        }}
                      >
                        {LENS_STATUS_ORDER.map(s => <option key={s} value={s}>{LENS_STATUS[s].label}</option>)}
                      </select>
                    </td>
                    <td style={{ padding: "8px 10px", fontSize: 12, color: "#6B7280", whiteSpace: "nowrap" }}>{fmtCaptured(v.capturedAt)}</td>
                    <td style={{ padding: "8px 10px", fontSize: 12, fontWeight: 700, color: "#1E3A5F", whiteSpace: "nowrap" }}>{issueAgeLabel(v.capturedAt)}</td>
                    <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <button className="btn btn-sm btn-outline" onClick={() => jumpToViewpoint(v)} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                          <Crosshair size={12} /> {t("Jump to Viewpoint", "Ir a Vista")}
                        </button>
                        <button className="btn btn-sm btn-primary" onClick={() => createRfi(v)} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                          <FileText size={12} /> {t("Create RFI", "Crear RFI")}
                        </button>
                        <button className="btn btn-sm btn-outline" onClick={() => setLinksOpen(p => ({ ...p, [v.id]: !p[v.id] }))} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                          <Link2 size={12} /> {t("Linked Items", "Vinculados")}
                        </button>
                        <button className="btn btn-sm btn-outline" onClick={() => toggleHistory(v.id)} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                          <History size={12} /> {t("History", "Historial")}
                        </button>
                        <button className="btn btn-sm btn-outline" onClick={() => respondToIssue(v)} disabled={(v.lifecycleStatus != null && v.lifecycleStatus !== "active") || v.status === "resolved"} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4, color: "#1D4ED8", borderColor: "#BFDBFE" }}>
                          <MessageSquareReply size={12} /> {t("Respond", "Responder")}
                        </button>
                        {canWrite && (
                          <>
                            <button className="btn btn-sm btn-outline" onClick={() => editViewpoint(v)} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                              <Pencil size={12} /> {t("Edit", "Editar")}
                            </button>
                            <button className="btn btn-sm btn-outline" onClick={() => reassignViewpoint(v)} disabled={v.lifecycleStatus != null && v.lifecycleStatus !== "active"} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4 }}>
                              <ArrowLeftRight size={12} /> {t("Reassign", "Reasignar")}
                            </button>
                            <button className="btn btn-sm btn-outline" onClick={() => voidViewpoint(v)} disabled={v.lifecycleStatus === "voided"} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4, color: "#92400E", borderColor: "#FDE68A" }}>
                              <Ban size={12} /> {t("Void", "Anular")}
                            </button>
                            <button className="btn btn-sm btn-outline" onClick={() => deleteViewpoint(v.id)} style={{ fontSize: 11, padding: "4px 10px", display: "flex", alignItems: "center", gap: 4, color: "#DC2626", borderColor: "#FECACA" }}>
                              <Trash2 size={12} /> {t("Delete", "Eliminar")}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {groupOpen[v.id] && v.issueGroupId && (
                    <tr style={{ background: "#F8FAFC", borderTop: "1px solid #F3F4F6" }}>
                      <td colSpan={colCount} style={{ padding: "8px 16px 14px" }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: "#1E3A5F", marginBottom: 6 }}>
                          {t("Issue group", "Grupo de incidencia")}: {v.issueGroupId}
                        </div>
                        {(() => {
                          const peers = viewpoints.filter(o => o.issueGroupId === v.issueGroupId && o.id !== v.id);
                          if (peers.length === 0) return <div style={{ fontSize: 12, color: "#9CA3AF" }}>{t("No other viewpoints in this group.", "No hay otras vistas en este grupo.")}</div>;
                          return (
                            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                              <thead>
                                <tr style={{ color: "#6B7280", textAlign: "left" }}>
                                  <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Code", "Codigo")}</th>
                                  <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("State", "Estado")}</th>
                                  <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Trade", "Disciplina")}</th>
                                  <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Note", "Nota")}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {peers.map(o => (
                                  <tr key={o.id} style={{ borderTop: "1px solid #EEF2F7" }}>
                                    <td style={{ padding: "4px 8px", whiteSpace: "nowrap" }}>{viewpointCode(o)}</td>
                                    <td style={{ padding: "4px 8px", whiteSpace: "nowrap" }}>{o.lifecycleStatus === "active" || !o.lifecycleStatus ? "Current" : o.lifecycleStatus}</td>
                                    <td style={{ padding: "4px 8px" }}>{o.trade || "-"}</td>
                                    <td style={{ padding: "4px 8px" }}>{o.note || "-"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          );
                        })()}
                      </td>
                    </tr>
                  )}
                  {linksOpen[v.id] && (
                    <tr style={{ background: "#FAFAFA", borderTop: "1px solid #F3F4F6" }}>
                      <td colSpan={colCount} style={{ padding: "4px 16px 14px" }}>
                        <LinkedItemsPanel projectId={projectId} entityType="lens_viewpoint" entityId={v.id} canWrite={canWrite} />
                      </td>
                    </tr>
                  )}
                  {historyOpen[v.id] && (
                    <tr style={{ background: "#F8FAFC", borderTop: "1px solid #F3F4F6" }}>
                      <td colSpan={colCount} style={{ padding: "8px 16px 14px" }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: "#1E3A5F", marginBottom: 6 }}>
                          {t("Revision history", "Historial de revisiones")}
                        </div>
                        {historyData[v.id] === "loading" && (
                          <div style={{ fontSize: 12, color: "#9CA3AF" }}>{t("Loading...", "Cargando...")}</div>
                        )}
                        {historyData[v.id] === "error" && (
                          <div style={{ fontSize: 12, color: "#DC2626" }}>{t("Failed to load history.", "No se pudo cargar el historial.")}</div>
                        )}
                        {historyData[v.id] && historyData[v.id] !== "loading" && historyData[v.id] !== "error" && (() => {
                          const h = historyData[v.id] as { chain: any[]; events: any[]; responses: any[] };
                          const ACTION_LABEL: Record<string, string> = { edit: t("Edited", "Editado"), reassign: t("Reassigned", "Reasignado"), voided: t("Voided", "Anulado") };
                          return (
                            <>
                              {h.responses.length > 0 && (
                                <div style={{ marginBottom: 12 }}>
                                  <div style={{ fontSize: 11, fontWeight: 700, color: "#1D4ED8", marginBottom: 6 }}>{t("Contractor responses — issue remains open until coordinator decision", "Respuestas del contratista — la incidencia sigue abierta hasta la decisión del coordinador")}</div>
                                  {h.responses.map((response: any) => (
                                    <div key={response.id} style={{ border: "1px solid #BFDBFE", background: "#EFF6FF", borderRadius: 8, padding: "9px 11px", marginBottom: 6, fontSize: 12 }}>
                                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontWeight: 700, color: "#1E3A8A" }}>
                                        <span>{response.actorFullName || response.actorCompanyName} · {String(response.outcome).replaceAll("_", " ")}</span>
                                        <span>{response.reviewStatus === "pending_review" ? t("Under review", "En revisión") : response.reviewStatus}</span>
                                      </div>
                                      <div style={{ marginTop: 5, color: "#1F2937", whiteSpace: "pre-wrap" }}>{response.response}</div>
                                      {response.recommendedCompany && <div style={{ marginTop: 5, color: "#475569" }}>{t("Recommended reassignment", "Reasignación recomendada")}: <strong>{response.recommendedCompany}</strong></div>}
                                      {canWrite && response.reviewStatus === "pending_review" && v.status === "under_review" && (
                                        <button className="btn btn-sm btn-primary" onClick={() => reviewIssueResponse(v, response.id)} style={{ marginTop: 8, fontSize: 11, padding: "4px 10px" }}>{t("Coordinator review", "Revisión del coordinador")}</button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                              {h.chain.length > 1 && (
                                <div style={{ marginBottom: 12 }}>
                                  <div style={{ fontSize: 11, fontWeight: 700, color: "#6B7280", marginBottom: 4 }}>{t("Revisions", "Revisiones")}</div>
                                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                                    <thead>
                                      <tr style={{ color: "#6B7280", textAlign: "left" }}>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Rev", "Rev")}</th>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Note", "Nota")}</th>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Trade", "Disciplina")}</th>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Floor", "Piso")}</th>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("State", "Estado")}</th>
                                        <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Updated", "Actualizado")}</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {h.chain.map((c: any) => (
                                        <tr key={c.id} style={{ borderTop: "1px solid #EEF2F7" }}>
                                          <td style={{ padding: "4px 8px", whiteSpace: "nowrap", fontWeight: 700, color: "#1E3A5F" }}>{c.revisionNumber ?? 1}</td>
                                          <td style={{ padding: "4px 8px" }}>{c.note || "-"}</td>
                                          <td style={{ padding: "4px 8px" }}>{c.trade || "-"}</td>
                                          <td style={{ padding: "4px 8px" }}>{c.floor || "-"}</td>
                                          <td style={{ padding: "4px 8px", whiteSpace: "nowrap" }}>{c.lifecycleStatus === "active" || !c.lifecycleStatus ? "Current" : c.lifecycleStatus}</td>
                                          <td style={{ padding: "4px 8px", whiteSpace: "nowrap", color: "#6B7280" }}>{fmtCaptured(c.updatedAt || c.createdAt)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                              {h.events.length === 0 ? (
                                <div style={{ fontSize: 12, color: "#9CA3AF" }}>{t("No revisions yet - this is the original version.", "Sin revisiones - esta es la version original.")}</div>
                              ) : (
                                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                                  <thead>
                                    <tr style={{ color: "#6B7280", textAlign: "left" }}>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("When", "Cuando")}</th>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Action", "Accion")}</th>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("From", "De")}</th>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("To", "A")}</th>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("Reason", "Motivo")}</th>
                                      <th style={{ padding: "4px 8px", fontWeight: 600 }}>{t("By", "Por")}</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {h.events.map((e: any) => (
                                      <tr key={e.id} style={{ borderTop: "1px solid #EEF2F7" }}>
                                        <td style={{ padding: "4px 8px", whiteSpace: "nowrap" }}>{fmtCaptured(e.createdAt)}</td>
                                        <td style={{ padding: "4px 8px", whiteSpace: "nowrap", fontWeight: 700 }}>{ACTION_LABEL[e.actionType] || e.actionType}</td>
                                        <td style={{ padding: "4px 8px" }}>{e.fileNameBefore || "-"}</td>
                                        <td style={{ padding: "4px 8px" }}>{e.fileNameAfter || "-"}</td>
                                        <td style={{ padding: "4px 8px" }}>{e.details || "-"}</td>
                                        <td style={{ padding: "4px 8px", color: "#6B7280" }}>{e.userCompanyName ? `${e.userFullName} (${e.userCompanyName})` : e.userFullName}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </>
                          );
                        })()}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div style={{ textAlign: "center", padding: 40, color: "#9CA3AF" }}>
              {t("No viewpoints match your filters", "Ninguna vista coincide con los filtros")}
            </div>
          )}
        </div>
      )}

      {(
        <div style={{ marginTop: 28 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
            <History size={16} color="#1E3A5F" />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "#111827" }}>
              {t("Report History", "Historial de Reportes")}
            </h3>
            <button className="btn btn-sm btn-outline" disabled={reportHistoryLoading||deletingReport!==null} onClick={()=>void loadHistory()}>{t("Reload report history","Recargar historial de reportes")}</button>
          </div>
          {reportHistoryLoading&&<p role="status">{t("Loading report history…","Cargando historial de reportes…")}</p>}
          {reportHistoryError&&<p role="alert">{reportHistoryError}</p>}
          {!reportHistoryLoading&&!reportHistoryError&&history.length===0&&<p>{t("No reports generated yet. Use Print PDF to create a report.","Aún no hay reportes. Use Imprimir PDF para crear un reporte.")}</p>}
          <div style={{ background: "white", border: "1px solid #E5E7EB", borderRadius: 10, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ background: "#F3F4F6" }}>
                  {[
                    t("Report No.", "No. de Reporte"),
                    t("Generated", "Generado"),
                    t("By", "Por"),
                    t("Report Rows", "Filas del reporte"),
                    t("Health", "Salud"),
                    t("Watermark", "Marca de Agua"),
                    t("Type", "Tipo"),
                  ].map(h => (
                    <th key={h} style={{ padding: "8px 12px", fontSize: 10, fontWeight: 700, color: "#374151", textAlign: "left", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                  <th style={{ padding: "8px 12px" }} />
                </tr>
              </thead>
              <tbody>
                {history.map(rp => {
                  const hs = rp.healthScore ?? null;
                  const hc = hs === null ? "#6B7280" : hs >= 80 ? "#16A34A" : hs >= 50 ? "#CA8A04" : "#DC2626";
                  return (
                    <tr key={rp.id} style={{ borderTop: "1px solid #F3F4F6" }}>
                      <td style={{ padding: "8px 12px", fontSize: 12, fontWeight: 700, color: "#1D4ED8", whiteSpace: "nowrap" }}>{rp.reportNumber}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, color: "#6B7280", whiteSpace: "nowrap" }}>{fmtCaptured(rp.generatedAt)}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, color: "#111827" }}>{rp.generatedByName || "-"}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, color: "#111827" }}>{rp.viewpointCount ?? "-"}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, fontWeight: 700, color: hc }}>{hs === null ? "-" : hs}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, color: "#6B7280" }}>{WATERMARK_LABEL[rp.watermarkType ?? ""] ?? "-"}</td>
                      <td style={{ padding: "8px 12px", fontSize: 12, color: "#6B7280", whiteSpace: "nowrap" }}>{rp.isExecutiveOnePager ? t("Executive", "Ejecutivo") : t("Full", "Completo")}</td>
                      <td style={{ padding: "8px 12px", textAlign: "right", whiteSpace: "nowrap" }}>
                        {canWrite&&<button className="btn btn-sm btn-outline" disabled={deletingReport!==null||reportHistoryLoading} onClick={() => deleteReport(rp.id)}
                          title={t("Delete this report record", "Eliminar este reporte")}
                          style={{ fontSize: 11, padding: "4px 8px", color: "#DC2626", borderColor: "#FECACA", display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <Trash2 size={12} /> {t("Delete", "Eliminar")}
                        </button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {toast && (
        <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", zIndex: 1100, display: "flex", alignItems: "center", gap: 8, background: "#16A34A", color: "white", fontSize: 13, fontWeight: 600, padding: "10px 16px", borderRadius: 8, boxShadow: "0 8px 24px rgba(0,0,0,0.25)" }}>
          <CheckCircle2 size={16} /> {toast}
        </div>
      )}

      {floorCorrectionOpen && (
        <div
          onClick={() => floorCorrectionPhase !== "submitting" && setFloorCorrectionOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            role="dialog" aria-modal="true" aria-label={t("Batch Correct Floor", "Corregir Piso por Lote")}
            onClick={e => e.stopPropagation()}
            style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 520, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>{t("Batch Correct Floor", "Corregir Piso por Lote")}</h3>
              <button onClick={() => floorCorrectionPhase !== "submitting" && setFloorCorrectionOpen(false)} aria-label={t("Close", "Cerrar")} disabled={floorCorrectionPhase === "submitting"} style={{ background: "transparent", border: "none", cursor: floorCorrectionPhase === "submitting" ? "not-allowed" : "pointer", color: "#6B7280", lineHeight: 0, padding: 4 }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ marginTop: 14, background: "#FFFBEB", border: "1px solid #FDE68A", color: "#92400E", borderRadius: 8, padding: "10px 12px", fontSize: 12.5, lineHeight: 1.5 }}>
              {t("This will change the official BIMLog floor value for the selected viewpoints, every viewpoint in the same group, and every older/newer revision in those chains. It affects tables, PDF reports, and Excel exports. It does not renumber IDs. Use Pull from Platform in Navisworks after saving.", "Esto cambiara el piso oficial en BIMLog para las vistas seleccionadas, cada vista del mismo grupo y cada revision anterior/posterior de esas cadenas. Afecta tablas, reportes PDF y exportaciones Excel. No renumera IDs. Use Pull from Platform en Navisworks despues de guardar.")}
            </div>
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 13, color: "#374151" }}>
                {t("Selected viewpoints", "Vistas seleccionadas")}: <strong>{selectedIds.size}</strong>
                <span style={{ color: "#6B7280" }}> {t("BIMLog will automatically include related group rows and superseded/current revisions.", "BIMLog incluira automaticamente filas del mismo grupo y revisiones relacionadas reemplazadas/actuales.")}</span>
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Correct floor", "Piso correcto")}
                {correctionFloorOptions.length > 0 ? (
                  <select value={floorCorrectionFloor} onChange={e => setFloorCorrectionFloor(e.target.value)} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, fontWeight: 400, background: "white" }}>
                    <option value="">{t("Select floor", "Seleccionar piso")}</option>
                    {correctionFloorOptions.map(x => <option key={x} value={x}>{x}</option>)}
                  </select>
                ) : (
                  <input value={floorCorrectionFloor} onChange={e => setFloorCorrectionFloor(e.target.value)} placeholder="L14" style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, fontWeight: 400 }} />
                )}
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Reason", "Motivo")}
                <textarea value={floorCorrectionReason} onChange={e => setFloorCorrectionReason(e.target.value)} rows={3} placeholder={t("Example: Viewpoints were synced as CELLAR by mistake; correct floor is L14.", "Ejemplo: Las vistas se sincronizaron como CELLAR por error; el piso correcto es L14.")} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, resize: "vertical", fontWeight: 400 }} />
              </label>
            </div>
            {floorCorrectionError && (
              <div style={{ marginTop: 12, background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", fontSize: 12.5, fontWeight: 600, padding: "8px 12px", borderRadius: 8 }}>{floorCorrectionError}</div>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn btn-sm btn-outline" onClick={() => setFloorCorrectionOpen(false)} disabled={floorCorrectionPhase === "submitting"} style={{ fontSize: 13, padding: "6px 14px" }}>{t("Cancel", "Cancelar")}</button>
              <button className="btn btn-sm btn-primary" onClick={submitFloorCorrection} disabled={floorCorrectionPhase === "submitting"} style={{ fontSize: 13, padding: "6px 14px", display: "flex", alignItems: "center", gap: 6 }}>
                {floorCorrectionPhase === "submitting" ? <><RefreshCw size={14} /> {t("Saving...", "Guardando...")}</> : <><CheckCircle2 size={14} /> {t("Apply Correction", "Aplicar Correccion")}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {responsibleOpen && (
        <div
          onClick={() => responsiblePhase !== "submitting" && setResponsibleOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            role="dialog" aria-modal="true" aria-label={t("Set Responsible Company", "Asignar Empresa Responsable")}
            onClick={e => e.stopPropagation()}
            style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 520, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>{t("Set Responsible Company", "Asignar Empresa Responsable")}</h3>
              <button onClick={() => responsiblePhase !== "submitting" && setResponsibleOpen(false)} aria-label={t("Close", "Cerrar")} disabled={responsiblePhase === "submitting"} style={{ background: "transparent", border: "none", cursor: responsiblePhase === "submitting" ? "not-allowed" : "pointer", color: "#6B7280", lineHeight: 0, padding: 4 }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ marginTop: 14, background: "#FFFBEB", border: "1px solid #FDE68A", color: "#92400E", borderRadius: 8, padding: "10px 12px", fontSize: 12.5, lineHeight: 1.5 }}>
              {t("This sets the responsible company for the selected viewpoints and every group/chain-linked revision. It shows in the table, PDF report and Excel export. Choose an existing company or type a new one. Use Pull from Platform in Navisworks after saving.", "Esto asigna la empresa responsable a las vistas seleccionadas y a cada revision del mismo grupo/cadena. Aparece en la tabla, el reporte PDF y la exportacion Excel. Elija una empresa existente o escriba una nueva. Use Pull from Platform en Navisworks despues de guardar.")}
            </div>
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 13, color: "#374151" }}>
                {t("Selected viewpoints", "Vistas seleccionadas")}: <strong>{selectedIds.size}</strong>
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Responsible Company", "Empresa Responsable")}
                <input list="lens-responsible-companies" value={responsibleCompany} onChange={e => setResponsibleCompany(e.target.value)} placeholder={t("Choose or type a company", "Elija o escriba una empresa")} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, fontWeight: 400 }} />
                <datalist id="lens-responsible-companies">
                  {responsibleCompanies.map(c => <option key={c} value={c} />)}
                </datalist>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Reason", "Motivo")}
                <textarea value={responsibleReason} onChange={e => setResponsibleReason(e.target.value)} rows={3} placeholder={t("Example: Plumbing scope assigned to ACME Mechanical.", "Ejemplo: El alcance de plomeria se asigno a ACME Mechanical.")} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, resize: "vertical", fontWeight: 400 }} />
              </label>
            </div>
            {responsibleError && (
              <div style={{ marginTop: 12, background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", fontSize: 12.5, fontWeight: 600, padding: "8px 12px", borderRadius: 8 }}>{responsibleError}</div>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn btn-sm btn-outline" onClick={() => setResponsibleOpen(false)} disabled={responsiblePhase === "submitting"} style={{ fontSize: 13, padding: "6px 14px" }}>{t("Cancel", "Cancelar")}</button>
              <button className="btn btn-sm btn-primary" onClick={submitResponsibleCompany} disabled={responsiblePhase === "submitting"} style={{ fontSize: 13, padding: "6px 14px", display: "flex", alignItems: "center", gap: 6 }}>
                {responsiblePhase === "submitting" ? <><RefreshCw size={14} /> {t("Saving...", "Guardando...")}</> : <><CheckCircle2 size={14} /> {t("Apply", "Aplicar")}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {reviewModal && (
        <div onClick={() => reviewPhase !== "submitting" && setReviewModal(null)} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={t("Coordinator response review", "Revisión de respuesta del coordinador")} style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 560, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{t("Coordinator decision", "Decisión del coordinador")}</h3>
              <button onClick={() => reviewPhase !== "submitting" && setReviewModal(null)} aria-label={t("Close", "Cerrar")} disabled={reviewPhase === "submitting"} style={{ background: "transparent", border: "none", color: "#6B7280", padding: 4 }}><X size={20} /></button>
            </div>
            <div style={{ marginTop: 12, background: "#F8FAFC", border: "1px solid #CBD5E1", borderRadius: 8, padding: "10px 12px", fontSize: 12.5, color: "#334155" }}>{t("Choose what happens next. Only Resolve closes the issue; every other decision keeps it active in the selected workflow state.", "Elija qué sucede después. Solo Resolver cierra la incidencia; cualquier otra decisión la mantiene activa en el estado seleccionado.")}</div>
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                {t("Decision", "Decisión")}
                <select value={reviewModal.decision} onChange={event => setReviewModal({ ...reviewModal, decision: event.target.value as typeof reviewModal.decision, responsibleCompany: event.target.value === "reassign" ? reviewModal.responsibleCompany : "" })} style={{ padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, background: "white" }}>
                  <option value="follow_up">{t("Return for follow-up", "Devolver para seguimiento")}</option>
                  <option value="waiting_design">{t("Wait for design", "Esperar diseño")}</option>
                  <option value="approve">{t("Approve response", "Aprobar respuesta")}</option>
                  <option value="reassign">{t("Reassign responsibility", "Reasignar responsabilidad")}</option>
                  <option value="resolve">{t("Resolve and close", "Resolver y cerrar")}</option>
                </select>
              </label>
              {reviewModal.decision === "reassign" && <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>{t("New responsible company", "Nueva empresa responsable")}<select value={reviewModal.responsibleCompany} onChange={event => setReviewModal({ ...reviewModal, responsibleCompany: event.target.value })} style={{ padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, background: "white" }}><option value="">{t("Select company", "Seleccione empresa")}</option>{responsibleCompanies.filter(company => company !== reviewModal.v.responsibleCompany).map(company => <option key={company} value={company}>{company}</option>)}</select></label>}
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>{t("Decision reason", "Motivo de la decisión")}<textarea value={reviewModal.reason} onChange={event => setReviewModal({ ...reviewModal, reason: event.target.value })} rows={4} maxLength={2000} style={{ padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, resize: "vertical" }} /></label>
            </div>
            {reviewError && <div style={{ marginTop: 12, background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", padding: "8px 12px", borderRadius: 8, fontSize: 12.5, fontWeight: 600 }}>{reviewError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}><button className="btn btn-sm btn-outline" onClick={() => setReviewModal(null)} disabled={reviewPhase === "submitting"}>{t("Cancel", "Cancelar")}</button><button className="btn btn-sm btn-primary" onClick={submitResponseReview} disabled={reviewPhase === "submitting"}>{reviewPhase === "submitting" ? t("Saving...", "Guardando...") : t("Save decision", "Guardar decisión")}</button></div>
          </div>
        </div>
      )}

      {responseModal && (
        <div onClick={() => responsePhase !== "submitting" && setResponseModal(null)} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={t("Respond to issue", "Responder a la incidencia")} style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 560, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827", display: "flex", alignItems: "center", gap: 8 }}><MessageSquareReply size={17} /> {t("Respond — issue stays open", "Responder — la incidencia sigue abierta")}</h3>
              <button onClick={() => responsePhase !== "submitting" && setResponseModal(null)} aria-label={t("Close", "Cerrar")} disabled={responsePhase === "submitting"} style={{ background: "transparent", border: "none", cursor: "pointer", color: "#6B7280", padding: 4 }}><X size={20} /></button>
            </div>
            <div style={{ marginTop: 12, background: "#EFF6FF", border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 12px", color: "#1E3A8A", fontSize: 12.5, lineHeight: 1.5 }}>
              {t("Your answer will be recorded and sent to the coordinator for review. It will not close the issue. The coordinator can accept the work, ask for follow-up, wait for design, or reassign it.", "Su respuesta quedará registrada y se enviará al coordinador para revisión. No cerrará la incidencia. El coordinador puede aceptar el trabajo, pedir seguimiento, esperar diseño o reasignarla.")}
            </div>
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Response type", "Tipo de respuesta")}
                <select value={responseModal.outcome} onChange={event => setResponseModal({ ...responseModal, outcome: event.target.value as typeof responseModal.outcome, recommendedCompany: event.target.value === "recommend_reassignment" ? responseModal.recommendedCompany : "" })} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, background: "white" }}>
                  <option value="cannot_complete">{t("Cannot complete as directed", "No se puede completar según lo indicado")}</option>
                  <option value="recommend_reassignment">{t("Recommend reassignment", "Recomendar reasignación")}</option>
                  <option value="needs_information">{t("Need more information", "Se necesita más información")}</option>
                  <option value="completed_work">{t("Work completed — ready for review", "Trabajo completado — listo para revisión")}</option>
                </select>
              </label>
              {responseModal.outcome === "recommend_reassignment" && (
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                  {t("Recommended responsible company", "Empresa responsable recomendada")}
                  <select value={responseModal.recommendedCompany} onChange={event => setResponseModal({ ...responseModal, recommendedCompany: event.target.value })} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, background: "white" }}>
                    <option value="">{t("Select company", "Seleccione empresa")}</option>
                    {responsibleCompanies.filter(company => company !== responseModal.v.responsibleCompany).map(company => <option key={company} value={company}>{company}</option>)}
                  </select>
                </label>
              )}
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Explanation", "Explicación")}
                <textarea value={responseModal.response} onChange={event => setResponseModal({ ...responseModal, response: event.target.value })} rows={5} maxLength={4000} placeholder={t("Explain what prevents the work, what changed, or what the coordinator should review.", "Explique qué impide el trabajo, qué cambió o qué debe revisar el coordinador.")} style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, resize: "vertical", fontWeight: 400 }} />
              </label>
            </div>
            {responseError && <div style={{ marginTop: 12, background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", fontSize: 12.5, fontWeight: 600, padding: "8px 12px", borderRadius: 8 }}>{responseError}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn btn-sm btn-outline" onClick={() => setResponseModal(null)} disabled={responsePhase === "submitting"}>{t("Cancel", "Cancelar")}</button>
              <button className="btn btn-sm btn-primary" onClick={submitIssueResponse} disabled={responsePhase === "submitting"} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {responsePhase === "submitting" ? <><RefreshCw size={14} /> {t("Saving...", "Guardando...")}</> : <><MessageSquareReply size={14} /> {t("Send for review", "Enviar a revisión")}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {actionModal && (
        <div
          onClick={() => actionPhase !== "submitting" && setActionModal(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 460, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}
            role="dialog" aria-modal="true" aria-label={t("Viewpoint revision action","Acción de revisión de vista")}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827", display: "flex", alignItems: "center", gap: 8 }}>
                {actionModal.type === "edit" ? <><Pencil size={16} /> {t("Edit Viewpoint", "Editar Vista")}</>
                  : actionModal.type === "reassign" ? <><ArrowLeftRight size={16} /> {t("Reassign Viewpoint", "Reasignar Vista")}</>
                  : <><Ban size={16} /> {t("Void Viewpoint", "Anular Vista")}</>}
              </h3>
              <button
                onClick={() => actionPhase !== "submitting" && setActionModal(null)}
                aria-label={t("Close", "Cerrar")}
                disabled={actionPhase === "submitting"}
                style={{ background: "transparent", border: "none", cursor: actionPhase === "submitting" ? "not-allowed" : "pointer", color: "#6B7280", lineHeight: 0, padding: 4 }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              {actionModal.type === "edit" && (
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                  {t("Note", "Nota")}
                  <textarea
                    value={actionModal.note}
                    onChange={e => setActionModal({ ...actionModal, note: e.target.value })}
                    rows={3}
                    style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, resize: "vertical", fontWeight: 400 }}
                  />
                </label>
              )}
              {actionModal.type === "reassign" && (
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                  {t("Reassign to trade", "Reasignar a disciplina")}
                  <select
                    value={actionModal.trade}
                    onChange={e => setActionModal({ ...actionModal, trade: e.target.value })}
                    style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, fontWeight: 400, background: "white" }}
                  >
                    {trades.filter(x => x !== actionModal.v.trade).map(tr => (
                      <option key={tr} value={tr}>{tr}</option>
                    ))}
                  </select>
                </label>
              )}
              {actionModal.type === "void" && (
                <p style={{ margin: 0, fontSize: 13, color: "#4B5563" }}>
                  {t("This viewpoint will stay visible but be marked voided. You can review this in its history.", "Esta vista permanecera visible pero se marcara como anulada. Puede revisarlo en su historial.")}
                </p>
              )}
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "#374151" }}>
                {t("Reason (optional)", "Motivo (opcional)")}
                <input
                  value={actionModal.reason}
                  onChange={e => setActionModal({ ...actionModal, reason: e.target.value })}
                  style={{ fontSize: 13, padding: "8px 10px", border: "1px solid #D1D5DB", borderRadius: 8, fontWeight: 400 }}
                />
              </label>
            </div>

            {actionError && (
              <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8, background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", fontSize: 12.5, fontWeight: 600, padding: "8px 12px", borderRadius: 8 }}>
                {actionError}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
              <button
                className="btn btn-sm btn-outline"
                onClick={() => setActionModal(null)}
                disabled={actionPhase === "submitting"}
                style={{ fontSize: 13, padding: "6px 14px" }}
              >
                {t("Cancel", "Cancelar")}
              </button>
              <button
                className="btn btn-sm btn-primary"
                onClick={submitAction}
                disabled={actionPhase === "submitting"}
                style={{ fontSize: 13, padding: "6px 14px", display: "flex", alignItems: "center", gap: 6 }}
              >
                {actionPhase === "submitting"
                  ? <><RefreshCw size={14} /> {t("Saving...", "Guardando...")}</>
                  : actionModal.type === "void"
                    ? <><Ban size={14} /> {t("Void", "Anular")}</>
                    : <><CheckCircle2 size={14} /> {t("Save", "Guardar")}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {jumpTarget && (
        <div
          onClick={() => setJumpTarget(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 460, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: 24 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>
                {t("Jump to Viewpoint in Navisworks", "Ir a la Vista en Navisworks")}
              </h3>
              <button
                onClick={() => setJumpTarget(null)}
                aria-label={t("Close", "Cerrar")}
                style={{ background: "transparent", border: "none", cursor: "pointer", color: "#6B7280", lineHeight: 0, padding: 4 }}
              >
                <X size={20} />
              </button>
            </div>
            <p style={{ margin: "12px 0 14px", fontSize: 13, color: "#4B5563" }}>
              {t(
                "Open your Saved Viewpoints panel in Navisworks and search for:",
                "Abre el panel de Vistas Guardadas en Navisworks y busca:"
              )}
            </p>
            <div style={{ background: "#DBEAFE", border: "1px solid #BFDBFE", borderRadius: 10, padding: "16px 18px", textAlign: "center" }}>
              <div style={{ fontSize: 24, fontWeight: 800, color: "#1D4ED8", letterSpacing: 0.5, wordBreak: "break-all" }}>
                {jumpTarget.displayId || jumpTarget.viewpointId}
              </div>
              <div style={{ fontSize: 12, color: "#6B7280", marginTop: 6, wordBreak: "break-all" }}>
                {jumpTarget.viewpointId}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
              <button
                className="btn btn-sm btn-outline"
                onClick={() => setJumpTarget(null)}
                style={{ fontSize: 13, padding: "6px 14px" }}
              >
                {t("Close", "Cerrar")}
              </button>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => copyJumpId(jumpTarget)}
                style={{ fontSize: 13, padding: "6px 14px", display: "flex", alignItems: "center", gap: 6 }}
              >
                <Copy size={14} />
                {copiedId === jumpTarget.id ? t("Copied!", "Copiado!") : t("Copy", "Copiar")}
              </button>
            </div>
          </div>
        </div>
      )}

      {reportModalOpen && (
        <div
          onClick={() => !generating && setReportModalOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(17,24,39,0.55)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: isExportModalNarrow ? 8 : 16, overflowY: "auto", boxSizing: "border-box" }}
        >
          <div
            role="dialog" aria-modal="true" aria-label={t("Lens PDF report", "Reporte PDF Lens")}
            onClick={e => e.stopPropagation()}
            style={{ background: "white", borderRadius: 12, width: "100%", maxWidth: 560, minWidth: 0, boxSizing: "border-box", boxShadow: "0 20px 50px rgba(0,0,0,0.3)", padding: isExportModalNarrow ? 14 : 24, margin: isExportModalNarrow ? "8px 0" : "24px 0" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 16, minWidth: 0 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>
                {t("PDF options", "Opciones de PDF")}
              </h3>
              <button
                onClick={() => !generating && setReportModalOpen(false)}
                aria-label={t("Close", "Cerrar")}
                style={{ background: "transparent", border: "none", cursor: "pointer", color: "#6B7280", lineHeight: 0, padding: 4 }}
              >
                <X size={20} />
              </button>
            </div>
            <div style={{ background: "#EFF6FF", border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 12px", marginBottom: 14, boxSizing: "border-box", minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 900, color: "#1E3A5F", textTransform: "uppercase", marginBottom: 6 }}>
                {t("Pending Lens export state", "Estado pendiente de exportacion Lens")}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {lensPendingExportSummary.map(part => (
                  <span key={part} style={{ display: "inline-flex", border: "1px solid #BFDBFE", background: "#FFFFFF", color: "#1E3A5F", borderRadius: 6, padding: "4px 7px", fontSize: 11, fontWeight: 800 }}>
                    {part}
                  </span>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: isExportModalNarrow ? "minmax(0, 1fr)" : "1fr 1fr", gap: 12, minWidth: 0 }}>
              <label style={lblStyle}>
                {t("Company Name", "Nombre de Empresa")}
                <input value={form.companyName} onChange={e => setForm(f => ({ ...f, companyName: e.target.value }))}
                  placeholder={t("Defaults to your company", "Usa tu empresa por defecto")} style={inpStyle} />
              </label>
              <label style={lblStyle}>
                {t("Report Date", "Fecha del Reporte")}
                <input type="date" value={form.reportDate} onChange={e => setForm(f => ({ ...f, reportDate: e.target.value }))} style={inpStyle} />
              </label>
              <label style={lblStyle}>
                {t("Prepared By (Name)", "Preparado Por (Nombre)")}
                <input value={form.preparedByName} onChange={e => setForm(f => ({ ...f, preparedByName: e.target.value }))}
                  placeholder={t("Defaults to your name", "Usa tu nombre por defecto")} style={inpStyle} />
              </label>
              <label style={lblStyle}>
                {t("Prepared By (Title)", "Preparado Por (Cargo)")}
                <input value={form.preparedByTitle} onChange={e => setForm(f => ({ ...f, preparedByTitle: e.target.value }))}
                  placeholder={t("e.g. BIM Coordinator", "ej. Coordinador BIM")} style={inpStyle} />
              </label>
              <label style={lblStyle}>
                {t("Submitted To", "Enviado A")}
                <input value={form.submittedTo} onChange={e => setForm(f => ({ ...f, submittedTo: e.target.value }))}
                  list="lens-submitted-to" placeholder={t("Select or type a recipient", "Selecciona o escribe un destinatario")} style={inpStyle} />
                <datalist id="lens-submitted-to">
                  {members.map((m, i) => {
                    const v = m.userCompanyName ? `${m.userFullName} - ${m.userCompanyName}` : m.userFullName;
                    return v ? <option key={i} value={v} /> : null;
                  })}
                </datalist>
              </label>
              <label style={lblStyle}>
                {t("Watermark", "Marca de Agua")}
                <select value={form.watermarkType} onChange={e => setForm(f => ({ ...f, watermarkType: e.target.value }))} style={inpStyle}>
                  <option value="draft">{t("Draft", "Borrador")}</option>
                  <option value="issued">{t("Issued for Coordination", "Emitido para Coordinacion")}</option>
                  <option value="superseded">{t("Superseded", "Reemplazado")}</option>
                </select>
              </label>
            </div>

            <label style={{ ...lblStyle, marginTop: 12 }}>
              {t("Company Logo (optional)", "Logo de Empresa (opcional)")}
              <input type="file" accept="image/png,image/jpeg" onChange={e => onLogoFile(e.target.files?.[0])} style={{ ...inpStyle, padding: 6 }} />
              {form.logoDataUrl && (
                <span style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
                  <img src={form.logoDataUrl} alt="logo" style={{ height: 28, border: "1px solid #E5E7EB", borderRadius: 4 }} />
                  <button type="button" onClick={() => setForm(f => ({ ...f, logoDataUrl: "" }))}
                    style={{ background: "transparent", border: "none", color: "#DC2626", fontSize: 12, cursor: "pointer" }}>
                    {t("Remove", "Quitar")}
                  </button>
                </span>
              )}
            </label>

            <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid #E5E7EB" }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#374151", marginBottom: 8 }}>{t("Filters", "Filtros")}</div>
              <div style={{ display: "grid", gridTemplateColumns: isExportModalNarrow ? "minmax(0, 1fr)" : "1fr 1fr 1fr 1fr", gap: 10, minWidth: 0 }}>
                <label style={lblStyle}>
                  {t("Priority", "Prioridad")}
                  <select value={form.fPriority} onChange={e => setForm(f => ({ ...f, fPriority: e.target.value }))} style={inpStyle}>
                    <option value="all">{t("All", "Todas")}</option>
                    {[1, 2, 3, 4, 5].map(p => <option key={p} value={String(p)}>P{p}</option>)}
                  </select>
                </label>
                <label style={lblStyle}>
                  {t("Status", "Estado")}
                  <select value={form.fStatus} onChange={e => setForm(f => ({ ...f, fStatus: e.target.value }))} style={inpStyle}>
                    <option value="all">{t("All", "Todos")}</option>
                    {LENS_STATUS_ORDER.map(s => <option key={s} value={s}>{lensStatusLabel(s)}</option>)}
                  </select>
                </label>
                <label style={lblStyle}>
                  {t("Floor", "Piso")}
                  <select value={form.fFloor} onChange={e => setForm(f => ({ ...f, fFloor: e.target.value }))} style={inpStyle}>
                    <option value="all">{t("All", "Todos")}</option>
                    {floors.map(x => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                <label style={lblStyle}>
                  {t("Trade", "Disciplina")}
                  <select value={form.fTrade} onChange={e => setForm(f => ({ ...f, fTrade: e.target.value }))} style={inpStyle}>
                    <option value="all">{t("All", "Todas")}</option>
                    {trades.map(x => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                <label style={lblStyle}>
                  {t("Report Type", "Tipo de Reporte")}
                  <select value={form.fReportType} onChange={e => setForm(f => ({ ...f, fReportType: e.target.value }))} style={inpStyle}>
                    <option value="all">{t("All", "Todos")}</option>
                    {reportTypes.map(x => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
              </div>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 16, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.showHealthScore}
                onChange={e => setForm(f => ({ ...f, showHealthScore: e.target.checked }))} />
              {t("Show Coordination Health Score on the report", "Mostrar Puntaje de Salud de Coordinacion en el reporte")}
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.isExecutiveOnePager}
                onChange={e => setForm(f => ({ ...f, isExecutiveOnePager: e.target.checked }))} />
              {t("Executive one-pager (summary only, no full register)", "Resumen ejecutivo (solo resumen, sin registro completo)")}
            </label>

            <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 10, fontSize: 13, color: form.isExecutiveOnePager ? "#94A3B8" : "#374151", cursor: form.isExecutiveOnePager ? "not-allowed" : "pointer" }}>
              <input type="checkbox" checked={form.includeCaptureAppendix}
                disabled={form.isExecutiveOnePager}
                onChange={e => setForm(f => ({ ...f, includeCaptureAppendix: e.target.checked }))} />
              <span>
                {t("Include verified issue captures and markups", "Incluir capturas y marcas verificadas de los Issues")}
                <small style={{ display: "block", marginTop: 2, color: "#64748B" }}>
                  {t("Each full-report image is bound to its Lens visual-package fingerprint. Missing marked evidence is identified instead of replaced with an unmarked image.", "Cada imagen del reporte completo queda vinculada a la huella del paquete visual Lens. La evidencia marcada faltante se identifica y no se reemplaza por una imagen sin marcas.")}
                </small>
              </span>
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.includeNonActive}
                onChange={e => setForm(f => ({ ...f, includeNonActive: e.target.checked }))} />
              {t("Include superseded and voided revisions", "Incluir revisiones reemplazadas y anuladas")}
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.includeResolved}
                onChange={e => setForm(f => ({ ...f, includeResolved: e.target.checked }))} />
              {t("Include resolved viewpoints", "Incluir vistas resueltas")}
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.showGroupIds}
                onChange={e => setForm(f => ({ ...f, showGroupIds: e.target.checked }))} />
              {t("Show group IDs in register", "Mostrar IDs de grupo en el registro")}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.includeAuditRecords}
                onChange={e => setForm(f => ({ ...f, includeAuditRecords: e.target.checked }))} />
              {t("Include void audit records", "Incluir registros de auditoria anulados")}
            </label>




            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.includeRevisionHistory}
                onChange={e => setForm(f => ({ ...f, includeRevisionHistory: e.target.checked }))} />
              {t("Include revision history appendix", "Incluir anexo de historial de revisiones")}
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "#374151", cursor: "pointer" }}>
              <input type="checkbox" checked={form.includeReportHistory}
                onChange={e => setForm(f => ({ ...f, includeReportHistory: e.target.checked }))} />
              {t("Include report history log", "Incluir historial de reportes")}
            </label>

            <label style={{ display: "block", marginTop: 14, fontSize: 13, color: "#374151" }}>
              <div style={{ marginBottom: 4, fontWeight: 600 }}>{t("ID column format", "Formato de columna ID")}</div>
              <select
                value={form.idFormat}
                onChange={e => setForm(f => ({ ...f, idFormat: e.target.value }))}
                style={{ border: "1px solid #D1D5DB", borderRadius: 6, fontSize: 13, padding: "6px 10px", minWidth: 0, width: "100%", boxSizing: "border-box" }}
              >
                <option value="displayId">{t("Display ID (plugin code)", "ID de visualizacion (codigo del plugin)")}</option>
                <option value="code">{t("Viewpoint code (Trade-Floor-Seq)", "Codigo de vista (Disciplina-Piso-Sec)")}</option>
              </select>
            </label>

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 20, flexWrap: "wrap", minWidth: 0 }}>
              <button className="btn btn-sm btn-outline" disabled={generating} onClick={() => setReportModalOpen(false)}
                style={{ fontSize: 13, padding: "8px 16px" }}>
                {t("Cancel", "Cancelar")}
              </button>
              {reportError && <div role="alert" style={{color:"#B91C1C"}}>{reportError}</div>}
              <button className="btn btn-sm btn-primary" disabled={generating} onClick={exportPdf}
                style={{ fontSize: 13, padding: "8px 16px", display: "flex", alignItems: "center", gap: 6 }}>
                <FileDown size={14} />
                {generating ? t("Generating...", "Generando...") : t("Generate PDF", "Generar PDF")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const lblStyle = { display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600, color: "#374151", minWidth: 0 } as const;
const inpStyle = { border: "1px solid #D1D5DB", borderRadius: 6, padding: "8px 10px", fontSize: 13, fontWeight: 400, minWidth: 0, width: "100%", boxSizing: "border-box" } as const;
