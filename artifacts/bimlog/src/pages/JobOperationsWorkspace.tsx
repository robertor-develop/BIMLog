import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useRoute, useSearch } from "wouter";
import {
  AlertTriangle,
  BriefcaseBusiness,
  CalendarClock,
  ClipboardCheck,
  Clock3,
  ExternalLink,
  FileCheck2,
  Link2,
  PackagePlus,
  RefreshCw,
  Save,
  Trash2,
  UserRoundCheck,
} from "lucide-react";
import { FinancialProjectShell } from "@/components/layout/FinancialProjectShell";
import {
  downloadGovernedCurrentViewPdf,
  PrintPdfButton,
} from "@/components/PrintPdfButton";
import { useAuthStore } from "@/store/auth";
import { useI18n } from "@/lib/i18n";
import { parseActiveIntakeReturn } from "@/lib/active-intake-roundtrip";
import { BudgetGovernancePanel } from "@/components/job-operations/BudgetGovernancePanel";
import { TimeApprovalPanel } from "@/components/job-operations/TimeApprovalPanel";
import { ProjectControlsDashboard } from "@/components/job-operations/ProjectControlsDashboard";
import { WorkItemDeliveryWorkflowPanel } from "@/components/job-operations/WorkItemDeliveryWorkflowPanel";
import { coordinatorShopDrawingOverview, shopDrawingEvidenceContinuity } from "@/lib/shop-drawing-delivery";
import { EdtPlanPreviewPanel } from "@/components/job-operations/EdtPlanPreviewPanel";
import { EdtDirectorAssignmentPanel } from "@/components/job-operations/EdtDirectorAssignmentPanel";
import {
  emptyOperationsClassificationFilters,
  matchesOperationsClassification,
  operationsClassificationOptions,
  type OperationsClassificationFilters,
  type OperationsClassificationKind,
} from "@/lib/job-operations-classification";
import { buildDailyWorkQueues, canonicalDocumentLauncher, focusTask, nextTaskAction, operationalHourMetrics, taskCostBinding } from "@/lib/job-operations-daily-work";

const API_BASE =
  (import.meta as ImportMeta & { env?: { VITE_API_URL?: string } }).env
    ?.VITE_API_URL ?? "";
export const jobOperationsStyles = `
.jo{max-width:1240px;margin:0 auto;padding:24px 0 80px}.jo *{box-sizing:border-box}.jo-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;margin-bottom:18px}.jo-head-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.jo h1{font-size:30px;margin:4px 0}.jo h2{font-size:20px;margin:0}.jo h3{font-size:16px;margin:0}.jo p{color:#536174}.jo button,.jo select,.jo input,.jo textarea{border:1px solid #cbd5e1;border-radius:8px;padding:9px;background:#fff;color:#0f172a}.jo button{cursor:pointer}.jo button.primary{background:#1d4ed8;border-color:#1d4ed8;color:#fff;font-weight:700}.jo button.danger{color:#b42318}.jo button:disabled{opacity:.5;cursor:not-allowed}.jo-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:10px;margin-bottom:18px}.jo-stat,.jo-card{background:#fff;border:1px solid #d9e1ec;border-radius:14px}.jo-stat{padding:14px}.jo-stat strong{display:block;font-size:22px}.jo-stat span{font-size:12px;color:#64748b}.jo-card{padding:18px;margin-bottom:16px}.jo-item-head{display:flex;justify-content:space-between;gap:12px;align-items:start;margin-bottom:12px}.jo-chip{display:inline-flex;padding:3px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:11px;font-weight:800;margin-right:5px}.jo-chip.warn{background:#fff7ed;color:#c2410c}.jo-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.jo-task{border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-top:12px}.jo-task-head{display:flex;justify-content:space-between;gap:10px}.jo label{display:grid;gap:5px;font-size:12px;font-weight:700;color:#475569}.jo-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}.jo-progress{height:8px;background:#e8edf5;border-radius:99px;overflow:hidden;margin-top:8px}.jo-progress span{display:block;height:100%;background:#2563eb}.jo-sub{margin-top:12px;padding-top:12px;border-top:1px solid #e2e8f0}.jo-sub h4{margin:0 0 8px}.jo-table{width:100%;border-collapse:collapse;font-size:13px}.jo-table th,.jo-table td{text-align:left;padding:8px;border-bottom:1px solid #e2e8f0}.jo-empty,.jo-error,.jo-ok{padding:16px;border-radius:12px;margin-bottom:14px}.jo-empty{background:#eff6ff}.jo-error{background:#fff1f2;color:#9f1239}.jo-ok{background:#ecfdf5;color:#166534}.jo-muted{font-size:12px;color:#64748b}.jo-financial{background:#f0fdf4}.jo-forms{display:grid;grid-template-columns:1fr 1fr;gap:12px}.jo-form{border:1px solid #dbe4f0;border-radius:12px;padding:12px}.jo-form .jo-grid{grid-template-columns:2fr 1fr 1fr}.jo-file{display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid #e2e8f0}.jo textarea{min-height:40px;resize:vertical}.jo input[type=range]{padding:0}.jo-refresh{display:flex;align-items:center;gap:6px}.jo-package-create{background:#f8fafc;border:1px dashed #94a3b8;border-radius:12px;padding:12px;margin:10px 0}.jo-package-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:10px}.jo-package{border:1px solid #cbd5e1;border-radius:12px;padding:12px;background:#fff}.jo-package.overdue{border-color:#f97316;background:#fff7ed}.jo-package-head{display:flex;justify-content:space-between;gap:10px}.jo-package-meta{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;font-size:12px;color:#64748b}.jo-checks{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:5px;margin:8px 0}.jo-check{display:flex!important;grid-template-columns:none!important;align-items:center;gap:7px!important;font-weight:500!important}.jo-check input{padding:0}.jo-package-edit{display:grid;grid-template-columns:1.2fr 1fr 1fr auto;gap:8px;align-items:end;margin-top:9px}.jo-connections{border-color:#bfdbfe;background:#f8fbff}.jo-connections-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.jo-connection-form{display:grid;grid-template-columns:1fr 1fr 1.4fr;gap:10px;align-items:end;padding:14px;border:1px solid #bfdbfe;border-radius:12px;background:#fff;margin:14px 0}.jo-connection-form .jo-note{grid-column:1/-1}.jo-connection-form .jo-actions{grid-column:1/-1;margin-top:0}.jo-connection-list{display:grid;gap:10px}.jo-connection{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;padding:13px;border:1px solid #dbe4f0;border-radius:12px;background:#fff;min-width:0}.jo-connection-main{min-width:0}.jo-connection-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.jo-connection-title strong,.jo-connection p{overflow-wrap:anywhere}.jo-connection-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:7px;font-size:12px;color:#64748b}.jo-connection-actions{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap}.jo-inline-confirm{display:flex;align-items:center;gap:8px;flex-wrap:wrap;grid-column:1/-1;padding-top:10px;border-top:1px solid #e2e8f0}.jo-inline-confirm p{margin:0;flex:1 1 240px}.jo-permission{padding:12px;border:1px solid #fde68a;background:#fffbeb;border-radius:10px;color:#854d0e}.jo-loading{display:flex;align-items:center;gap:8px;color:#475569}@media(max-width:900px){.jo-grid,.jo-form .jo-grid{grid-template-columns:1fr 1fr}.jo-forms{grid-template-columns:1fr}.jo-head,.jo-item-head,.jo-connections-head{display:block}.jo-table{display:block;overflow:auto}.jo-package-edit{grid-template-columns:1fr 1fr}.jo-connection-form{grid-template-columns:1fr 1fr}.jo-connection-form .jo-note{grid-column:1/-1}}@media(max-width:560px){.jo-grid,.jo-form .jo-grid,.jo-package-edit,.jo-connection-form,.jo-connection{grid-template-columns:1fr}.jo-connection-form .jo-note,.jo-connection-form .jo-actions{grid-column:1}.jo-connection-actions{justify-content:flex-start}.jo-connections{padding:14px}.jo select,.jo input,.jo textarea,.jo button{max-width:100%}}
.jo-limit{grid-column:1/-1;padding:10px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;color:#854d0e;font-size:12px}@media(max-width:390px){.jo-connections{padding:12px;border-radius:10px}.jo-connection-meta{display:grid;grid-template-columns:1fr}.jo-connection-actions{display:grid;grid-template-columns:1fr;align-items:stretch}.jo-connection-actions a,.jo-connection-actions button{width:100%}}
.jo-filters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:10px;align-items:end}.jo-classification{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.jo-classification .jo-chip{margin:0}@media(max-width:900px){.jo-filters{grid-template-columns:1fr 1fr}}@media(max-width:560px){.jo-filters{grid-template-columns:1fr}}
.jo-daily{border-color:#93c5fd;background:linear-gradient(135deg,#eff6ff,#fff)}.jo-daily-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:14px}.jo-queue{background:#fff;border:1px solid #dbeafe;border-radius:12px;padding:12px}.jo-queue h3{display:flex;justify-content:space-between}.jo-queue button{width:100%;text-align:left;margin-top:8px}.jo-queue button strong,.jo-queue button small{display:block}.jo-queue button small{margin-top:3px;color:#64748b}@media(max-width:800px){.jo-daily-grid{grid-template-columns:1fr}}
`;

const n = (value: unknown) => Number(value ?? 0);
const money = (value: unknown) =>
  n(value).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const today = () => new Date().toISOString().slice(0, 10);

type Translate = (english: string, spanish: string) => string;
type DocumentEntityType = "rfi" | "file_revision" | "transmittal";
type DocumentTargetType = "task" | "work_package";
type DocumentConnectionOption = {
  id: number;
  displayCode: string;
  title: string;
  status: string | null;
  version: number | null;
  deepLink: string;
  parentFileId?: number | null;
};
type DocumentConnectionEntity = DocumentConnectionOption & {
  available: boolean;
  stale: boolean;
};
type DocumentConnectionOptions = {
  rfis: DocumentConnectionOption[];
  fileRevisions: DocumentConnectionOption[];
  transmittals: DocumentConnectionOption[];
};
type DocumentConnectionOptionMetaItem = {
  total: number;
  limited: boolean;
  max: number;
};
type DocumentConnectionOptionMeta = {
  rfis: DocumentConnectionOptionMetaItem;
  fileRevisions: DocumentConnectionOptionMetaItem;
  transmittals: DocumentConnectionOptionMetaItem;
};
type DocumentConnectionMeta = { total: number; limited: boolean; max: number };
type DocumentConnection = {
  id: string;
  projectId: number;
  targetType: DocumentTargetType;
  targetId: string;
  entityType: DocumentEntityType;
  entityId: number;
  note: string;
  linkedById: number;
  linkedAt: string;
  canRemove: boolean;
  entity: DocumentConnectionEntity;
};
type ApiCall = (path: string, init?: RequestInit) => Promise<any>;

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly contractId?: string,
  ) {
    super(message);
  }
}

const isOption = (
  value: unknown,
  needsParentFileId = false,
): value is DocumentConnectionOption => {
  if (!value || typeof value !== "object") return false;
  const option = value as Record<string, unknown>;
  const base =
    Number.isInteger(option.id) &&
    typeof option.displayCode === "string" &&
    typeof option.title === "string" &&
    (option.status === null || typeof option.status === "string") &&
    (option.version === null || Number.isInteger(option.version)) &&
    typeof option.deepLink === "string";
  return (
    base &&
    (!needsParentFileId ||
      option.parentFileId === null ||
      Number.isInteger(option.parentFileId))
  );
};

const parseDocumentConnectionOptions = (
  value: unknown,
): DocumentConnectionOptions | null => {
  if (!value || typeof value !== "object") return null;
  const options = value as Record<string, unknown>;
  if (
    !Array.isArray(options.rfis) ||
    !Array.isArray(options.fileRevisions) ||
    !Array.isArray(options.transmittals)
  )
    return null;
  if (
    !options.rfis.every((item) => isOption(item)) ||
    !options.fileRevisions.every((item) => isOption(item, true)) ||
    !options.transmittals.every((item) => isOption(item))
  )
    return null;
  return {
    rfis: options.rfis,
    fileRevisions: options.fileRevisions,
    transmittals: options.transmittals,
  };
};

const parseDocumentConnectionOptionMeta = (
  value: unknown,
): DocumentConnectionOptionMeta | null => {
  if (!value || typeof value !== "object") return null;
  const meta = value as Record<string, unknown>;
  const valid = (item: unknown): item is DocumentConnectionOptionMetaItem => {
    if (!item || typeof item !== "object") return false;
    const entry = item as Record<string, unknown>;
    return (
      Number.isInteger(entry.total) &&
      Number(entry.total) >= 0 &&
      typeof entry.limited === "boolean" &&
      Number.isInteger(entry.max) &&
      Number(entry.max) > 0
    );
  };
  if (
    !valid(meta.rfis) ||
    !valid(meta.fileRevisions) ||
    !valid(meta.transmittals)
  )
    return null;
  return {
    rfis: meta.rfis,
    fileRevisions: meta.fileRevisions,
    transmittals: meta.transmittals,
  };
};

const parseDocumentConnectionMeta = (
  value: unknown,
): DocumentConnectionMeta | null => {
  if (!value || typeof value !== "object") return null;
  const meta = value as Record<string, unknown>;
  return Number.isInteger(meta.total) &&
    Number(meta.total) >= 0 &&
    typeof meta.limited === "boolean" &&
    Number.isInteger(meta.max) &&
    Number(meta.max) > 0
    ? {
        total: Number(meta.total),
        limited: meta.limited,
        max: Number(meta.max),
      }
    : null;
};

const isConnectionEntity = (
  value: unknown,
): value is DocumentConnectionEntity => {
  if (!isOption(value)) return false;
  const entity = value as DocumentConnectionEntity;
  return (
    typeof entity.available === "boolean" && typeof entity.stale === "boolean"
  );
};

const isConnection = (value: unknown): value is DocumentConnection => {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    Number.isInteger(item.projectId) &&
    (item.targetType === "task" || item.targetType === "work_package") &&
    typeof item.targetId === "string" &&
    (item.entityType === "rfi" ||
      item.entityType === "file_revision" ||
      item.entityType === "transmittal") &&
    Number.isInteger(item.entityId) &&
    typeof item.note === "string" &&
    Number.isInteger(item.linkedById) &&
    typeof item.linkedAt === "string" &&
    typeof item.canRemove === "boolean" &&
    isConnectionEntity(item.entity)
  );
};

export function DocumentConnectionsPanel({
  data,
  projectId,
  language,
  tt,
  api,
  reload,
  busy,
}: {
  data: any;
  projectId: number;
  language: string;
  tt: Translate;
  api: ApiCall;
  reload: () => Promise<void>;
  busy: boolean;
}) {
  const [targetType, setTargetType] = useState<DocumentTargetType>("task");
  const [targetId, setTargetId] = useState("");
  const [targetQuery, setTargetQuery] = useState("");
  const [entityType, setEntityType] = useState<DocumentEntityType>("rfi");
  const [entityId, setEntityId] = useState("");
  const [entityQuery, setEntityQuery] = useState("");
  const [note, setNote] = useState("");
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [connectionNotice, setConnectionNotice] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const options = parseDocumentConnectionOptions(
    data?.documentConnectionOptions,
  );
  const metaPresent = data?.documentConnectionOptionMeta !== undefined;
  const optionMeta = metaPresent
    ? parseDocumentConnectionOptionMeta(data.documentConnectionOptionMeta)
    : null;
  const connectionMetaPresent = data?.documentConnectionMeta !== undefined;
  const connectionMeta = connectionMetaPresent
    ? parseDocumentConnectionMeta(data.documentConnectionMeta)
    : null;
  const rawConnections = data?.documentConnections;
  const connectionsValid =
    Array.isArray(rawConnections) && rawConnections.every(isConnection);
  const connections: DocumentConnection[] = connectionsValid
    ? rawConnections
    : [];
  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const packages = Array.isArray(data?.packages) ? data.packages : [];
  const targetItems = targetType === "task" ? tasks : packages;
  const canControl = (item: any) =>
    item?.canControl === true || data?.canManage === true;
  const controllableTargets = targetItems.filter(canControl);
  const entityOptions = !options
    ? []
    : entityType === "rfi"
      ? options.rfis
      : entityType === "file_revision"
        ? options.fileRevisions
        : options.transmittals;
  const selectedMeta = !optionMeta
    ? null
    : entityType === "rfi"
      ? optionMeta.rfis
      : entityType === "file_revision"
        ? optionMeta.fileRevisions
        : optionMeta.transmittals;
  const contains = (value: unknown, query: string) =>
    String(value ?? "")
      .toLocaleLowerCase(language === "es" ? "es" : "en")
      .includes(
        query.trim().toLocaleLowerCase(language === "es" ? "es" : "en"),
      );
  const filteredTargets = controllableTargets.filter((item: any) =>
    targetType === "task"
      ? contains(language === "es" ? item.nameEs : item.nameEn, targetQuery)
      : contains(`${item.packageCode} ${item.title}`, targetQuery),
  );
  const filteredEntityOptions = entityOptions.filter((item) =>
    contains(
      `${item.displayCode} ${item.title} ${item.status ?? ""} ${item.version ?? ""}`,
      entityQuery,
    ),
  );
  const allOptionsEmpty =
    !!options &&
    options.rfis.length === 0 &&
    options.fileRevisions.length === 0 &&
    options.transmittals.length === 0;
  const anyControllableTarget =
    tasks.some(canControl) || packages.some(canControl);
  const typeLabel = (value: DocumentEntityType) =>
    ({
      rfi: "RFI",
      file_revision: tt("File revision", "Revisión de archivo"),
      transmittal: tt("Transmittal", "Transmittal"),
    })[value];
  const canOpenCanonicalRecord = (entity: DocumentConnectionEntity) =>
    entity.available && !entity.stale && entity.deepLink.trim().length > 0;
  const targetTypeLabel = (value: DocumentTargetType) =>
    value === "task"
      ? tt("Task", "Tarea")
      : tt("Work package", "Paquete de trabajo");
  const targetLabel = (connection: DocumentConnection) => {
    if (connection.targetType === "task") {
      const task = tasks.find((item: any) => item.id === connection.targetId);
      return task
        ? language === "es"
          ? task.nameEs
          : task.nameEn
        : `${tt("Unavailable task", "Tarea no disponible")} (${connection.targetId})`;
    }
    const item = packages.find(
      (candidate: any) => candidate.id === connection.targetId,
    );
    return item
      ? `${item.packageCode} · ${item.title}`
      : `${tt("Unavailable package", "Paquete no disponible")} (${connection.targetId})`;
  };
  const selectedAlreadyLinked = connections.some(
    (item) =>
      item.targetType === targetType &&
      item.targetId === targetId &&
      item.entityType === entityType &&
      item.entityId === Number(entityId),
  );

  useEffect(() => {
    setTargetId("");
    setTargetQuery("");
  }, [targetType]);
  useEffect(() => {
    setEntityId("");
    setEntityQuery("");
  }, [entityType]);

  if (
    !options ||
    !connectionsValid ||
    (metaPresent && !optionMeta) ||
    (connectionMetaPresent && !connectionMeta)
  )
    return (
      <section
        className="jo-card jo-connections"
        aria-labelledby="document-connections-title"
      >
        <div className="jo-connections-head">
          <div>
            <h2 id="document-connections-title">
              <Link2 size={18} />{" "}
              {tt("Document connections", "Conexiones de documentos")}
            </h2>
            <p>
              {tt(
                "Connect operational work to canonical project records without copying them.",
                "Conecte el trabajo operativo con registros canónicos del proyecto sin copiarlos.",
              )}
            </p>
          </div>
        </div>
        <div className="jo-error" role="alert">
          <AlertTriangle size={16} />{" "}
          {tt(
            "Document connections could not load because the server response is incomplete. Refresh the workspace.",
            "Las conexiones de documentos no pudieron cargarse porque la respuesta del servidor está incompleta. Actualice el espacio.",
          )}
        </div>
        <button type="button" disabled={busy} onClick={() => void reload()}>
          <RefreshCw size={14} />{" "}
          {tt("Reload connections", "Recargar conexiones")}
        </button>
      </section>
    );

  const runAction = async (
    action: () => Promise<any>,
    success: string,
    idempotent?: string,
  ) => {
    setConnectionBusy(true);
    setConnectionError("");
    setConnectionNotice("");
    try {
      const result = await action();
      setConnectionNotice(
        result?.idempotent === true && idempotent ? idempotent : success,
      );
      setConfirmRemoveId(null);
      await reload();
    } catch (cause) {
      const request = cause instanceof RequestError ? cause : null;
      if (
        request?.status === 404 ||
        request?.status === 409 ||
        request?.code?.includes("STALE")
      )
        setConnectionError(
          tt(
            "This connection changed in another session. Reload before trying again.",
            "Esta conexión cambió en otra sesión. Recargue antes de volver a intentar.",
          ),
        );
      else if (request?.status === 401 || request?.status === 403)
        setConnectionError(
          tt(
            "Your current permission does not allow this document connection change.",
            "Su permiso actual no permite cambiar esta conexión de documento.",
          ),
        );
      else
        setConnectionError(
          cause instanceof Error ? cause.message : String(cause),
        );
    } finally {
      setConnectionBusy(false);
    }
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!targetId || !entityId) return;
    void runAction(
      () =>
        api(`/projects/${projectId}/operations/document-connections`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: crypto.randomUUID(),
            targetType,
            targetId,
            entityType,
            entityId: Number(entityId),
            note: note.trim(),
          }),
        }),
      tt(
        "Document linked to operational work.",
        "Documento vinculado al trabajo operativo.",
      ),
      tt(
        "This document was already linked; the existing connection was kept.",
        "Este documento ya estaba vinculado; se conservó la conexión existente.",
      ),
    );
  };

  return (
    <section
      className="jo-card jo-connections"
      aria-labelledby="document-connections-title"
    >
      <div className="jo-connections-head">
        <div>
          <h2 id="document-connections-title">
            <Link2 size={18} />{" "}
            {tt("Document connections", "Conexiones de documentos")}
          </h2>
          <p>
            {tt(
              "Link a task or work package to a same-project RFI, file revision, or transmittal. The original document remains authoritative.",
              "Vincule una tarea o paquete con un RFI, revisión de archivo o transmittal del mismo proyecto. El documento original sigue siendo el registro autorizado.",
            )}
          </p>
        </div>
        <span className="jo-chip">
          {connections.length} {tt("linked", "vinculadas")}
        </span>
      </div>
      {connectionError && (
        <div className="jo-error" role="alert">
          <AlertTriangle size={16} /> {connectionError}{" "}
          <button
            type="button"
            disabled={connectionBusy || busy}
            onClick={() => void reload()}
          >
            <RefreshCw size={14} /> {tt("Reload", "Recargar")}
          </button>
        </div>
      )}
      {connectionNotice && (
        <div className="jo-ok" role="status">
          {connectionNotice}
        </div>
      )}
      {(connectionBusy || busy) && (
        <div className="jo-loading" role="status">
          <RefreshCw size={15} />{" "}
          {tt(
            "Updating document connections…",
            "Actualizando conexiones de documentos…",
          )}
        </div>
      )}
      {connectionMeta?.limited && (
        <div className="jo-limit" role="status">
          <AlertTriangle size={14} />{" "}
          {tt(
            `Showing ${connections.length} of ${connectionMeta.total} document connections. The server limits this list to ${connectionMeta.max}.`,
            `Se muestran ${connections.length} de ${connectionMeta.total} conexiones de documentos. El servidor limita esta lista a ${connectionMeta.max}.`,
          )}
        </div>
      )}
      {!anyControllableTarget && (
        <div className="jo-permission">
          <strong>{tt("View-only access", "Acceso de solo lectura")}</strong>
          <div>
            {tt(
              "You can review connections, but your current permission cannot change the available tasks or work packages.",
              "Puede revisar las conexiones, pero su permiso actual no permite cambiar las tareas o paquetes disponibles.",
            )}
          </div>
        </div>
      )}
      {anyControllableTarget && allOptionsEmpty && (
        <div className="jo-empty">
          <FileCheck2 size={19} />
          <strong>
            {tt(
              "No canonical documents are available to link",
              "No hay documentos canónicos disponibles para vincular",
            )}
          </strong>
          <div>
            {tt(
              "Create or receive an RFI, file revision, or transmittal in this project, then refresh Job Operations.",
              "Cree o reciba un RFI, revisión de archivo o transmittal en este proyecto y luego actualice Operaciones.",
            )}
          </div>
        </div>
      )}
      {anyControllableTarget && !allOptionsEmpty && (
        <form className="jo-connection-form" onSubmit={submit}>
          <label>
            {tt("Operational target", "Destino operativo")}
            <select
              value={targetType}
              onChange={(event) =>
                setTargetType(event.target.value as DocumentTargetType)
              }
            >
              <option value="task">{tt("Task", "Tarea")}</option>
              <option value="work_package">
                {tt("Work package", "Paquete de trabajo")}
              </option>
            </select>
          </label>
          <label>
            {tt("Search operational targets", "Buscar destinos operativos")}
            <input
              type="search"
              value={targetQuery}
              onChange={(event) => setTargetQuery(event.target.value)}
              placeholder={tt(
                "Search task or package",
                "Buscar tarea o paquete",
              )}
            />
          </label>
          <label>
            {targetTypeLabel(targetType)}
            <select
              required
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
            >
              <option value="">
                {filteredTargets.length
                  ? tt("Choose a target", "Seleccione un destino")
                  : tt("No matching targets", "No hay destinos coincidentes")}
              </option>
              {filteredTargets.map((item: any) => (
                <option key={item.id} value={item.id}>
                  {targetType === "task"
                    ? language === "es"
                      ? item.nameEs
                      : item.nameEn
                    : `${item.packageCode} · ${item.title}`}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tt("Document type", "Tipo de documento")}
            <select
              value={entityType}
              onChange={(event) =>
                setEntityType(event.target.value as DocumentEntityType)
              }
            >
              <option value="rfi">RFI</option>
              <option value="file_revision">
                {tt("File revision", "Revisión de archivo")}
              </option>
              <option value="transmittal">
                {tt("Transmittal", "Transmittal")}
              </option>
            </select>
          </label>
          <label>
            {tt("Search canonical documents", "Buscar documentos canónicos")}
            <input
              type="search"
              value={entityQuery}
              onChange={(event) => setEntityQuery(event.target.value)}
              placeholder={tt(
                "Search code, title, status, or version",
                "Buscar código, título, estado o versión",
              )}
            />
          </label>
          <label>
            {typeLabel(entityType)}
            <select
              required
              value={entityId}
              onChange={(event) => setEntityId(event.target.value)}
            >
              <option value="">
                {filteredEntityOptions.length
                  ? tt(
                      "Choose a canonical record",
                      "Seleccione un registro canónico",
                    )
                  : tt("No matching records", "No hay registros coincidentes")}
              </option>
              {filteredEntityOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.displayCode} · {item.title}
                  {item.status ? ` · ${item.status}` : ""}
                  {item.version !== null ? ` · v${item.version}` : ""}
                </option>
              ))}
            </select>
          </label>
          {selectedMeta?.limited && (
            <div className="jo-limit" role="status">
              <AlertTriangle size={14} />{" "}
              {tt(
                `Showing ${entityOptions.length} of ${selectedMeta.total} available records. The server limits this list to ${selectedMeta.max}; search applies only to the loaded records.`,
                `Se muestran ${entityOptions.length} de ${selectedMeta.total} registros disponibles. El servidor limita esta lista a ${selectedMeta.max}; la búsqueda se aplica solamente a los registros cargados.`,
              )}
            </div>
          )}
          <label className="jo-note">
            {tt("Connection note", "Nota de la conexión")}
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              placeholder={tt(
                "Optional context for this relationship",
                "Contexto opcional para esta relación",
              )}
            />
          </label>
          <div className="jo-actions">
            <button
              className="primary"
              disabled={connectionBusy || busy || !targetId || !entityId}
            >
              <Link2 size={15} />{" "}
              {selectedAlreadyLinked
                ? tt("Keep existing link", "Conservar vínculo existente")
                : tt("Link document", "Vincular documento")}
            </button>
            {selectedAlreadyLinked && (
              <span className="jo-muted">
                {tt(
                  "This exact relationship already exists; submitting keeps the same connection.",
                  "Esta relación exacta ya existe; al enviar se conserva la misma conexión.",
                )}
              </span>
            )}
          </div>
        </form>
      )}
      {connections.length === 0 ? (
        <div className="jo-empty">
          {tt(
            "No document connections yet.",
            "Todavía no hay conexiones de documentos.",
          )}
        </div>
      ) : (
        <div className="jo-connection-list">
          {connections.map((connection) => (
            <article className="jo-connection" key={connection.id}>
              <div className="jo-connection-main">
                <div className="jo-connection-title">
                  <span className="jo-chip">
                    {typeLabel(connection.entityType)}
                  </span>
                  <strong>
                    {connection.entity.displayCode} · {connection.entity.title}
                  </strong>
                </div>
                <div className="jo-connection-meta">
                  <span>
                    {targetTypeLabel(connection.targetType)}:{" "}
                    {targetLabel(connection)}
                  </span>
                  <span>
                    {tt("Status", "Estado")}:{" "}
                    {connection.entity.status ||
                      tt("Not stated", "No indicado")}
                  </span>
                  {connection.entity.version !== null && (
                    <span>
                      {tt("Version", "Versión")}: {connection.entity.version}
                    </span>
                  )}
                  <span>
                    {tt("Linked", "Vinculado")}:{" "}
                    {new Date(connection.linkedAt).toLocaleString(
                      language === "es" ? "es" : "en",
                    )}
                  </span>
                </div>
                {connection.note && <p>{connection.note}</p>}
              </div>
              <div className="jo-connection-actions">
                {canOpenCanonicalRecord(connection.entity) ? (
                  <a href={connection.entity.deepLink}>
                    <ExternalLink size={14} />{" "}
                    {tt("Open canonical record", "Abrir registro canónico")}
                  </a>
                ) : (
                  <span className="jo-muted" role="status">
                    <AlertTriangle size={14} />{" "}
                    {tt(
                      "Canonical record unavailable",
                      "Registro canónico no disponible",
                    )}
                  </span>
                )}
                {connection.canRemove ? (
                  <button
                    type="button"
                    className="danger"
                    aria-label={tt(
                      `Remove ${connection.entity.displayCode} connection`,
                      `Eliminar conexión ${connection.entity.displayCode}`,
                    )}
                    disabled={connectionBusy || busy}
                    onClick={() => setConfirmRemoveId(connection.id)}
                  >
                    <Trash2 size={14} /> {tt("Remove link", "Eliminar vínculo")}
                  </button>
                ) : (
                  <span className="jo-muted">
                    {tt("View only", "Solo lectura")}
                  </span>
                )}
              </div>
              {confirmRemoveId === connection.id && (
                <div className="jo-inline-confirm" role="alert">
                  <p>
                    <strong>
                      {tt(
                        "Remove this connection?",
                        "¿Eliminar esta conexión?",
                      )}
                    </strong>{" "}
                    {tt(
                      "The canonical document will not be deleted or changed.",
                      "El documento canónico no se eliminará ni cambiará.",
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveId(null)}
                  >
                    {tt("Cancel", "Cancelar")}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={connectionBusy || busy}
                    onClick={() =>
                      void runAction(
                        () =>
                          api(
                            `/projects/${projectId}/operations/document-connections/${connection.id}`,
                            { method: "DELETE" },
                          ),
                        tt(
                          "Document connection removed. The canonical record was not changed.",
                          "Conexión eliminada. El registro canónico no cambió.",
                        ),
                      )
                    }
                  >
                    {tt("Remove connection", "Eliminar conexión")}
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function JobOperationsWorkspace() {
  const { token, user } = useAuthStore();
  const { language, tt } = useI18n();
  const [, route] = useRoute("/projects/:id/operations");
  const projectId = Number(route?.id);
  const operationSearch = useSearch();
  const requestedTaskId = new URLSearchParams(operationSearch).get("taskId");
  const activeIntakeReturn = parseActiveIntakeReturn(operationSearch, projectId);
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    if (!data?.tasks?.length) return;
    const target = requestedTaskId;
    if (target && data.tasks.some((row: any) => row.id === target)) focusTask(target);
  }, [data?.intakeId, requestedTaskId, data?.tasks?.length]);
  const [drafts, setDrafts] = useState<Record<string, any>>({});
  const [packageDrafts, setPackageDrafts] = useState<Record<string, any>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [classificationFilters, setClassificationFilters] =
    useState<OperationsClassificationFilters>(
      emptyOperationsClassificationFilters,
    );
  const [exportingPdf, setExportingPdf] = useState(false);
  const [floorDecisionReasons, setFloorDecisionReasons] = useState<Record<string, string>>({});
  const [pdfSections, setPdfSections] = useState({
    summary: true,
    controls: true,
    budget: true,
    work: true,
  });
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
        throw new RequestError(
          (language === "es" ? payload?.error?.es : payload?.error?.en) ||
            payload?.error?.en ||
            tt("The request failed.", "La solicitud falló."),
          response.status,
          payload?.code || payload?.error?.code,
          typeof payload?.contractId === "string" ? payload.contractId : undefined,
        );
      return payload;
    },
    [headers, language, tt],
  );
  const load = useCallback(async () => {
    if (!projectId) return;
    setBusy(true);
    setError("");
    try {
      const result = await api(`/projects/${projectId}/operations`);
      setData(result);
      setDrafts(
        Object.fromEntries(
          (result.tasks ?? []).map((task: any) => [
            task.id,
            {
              status: task.status,
              progressPercent: task.progressPercent,
              assigneeUserId: task.assigneeUserId ?? "",
              startDate: task.startDate?.slice?.(0, 10) ?? "",
              dueDate: task.dueDate?.slice?.(0, 10) ?? "",
              predecessorTaskIds: task.predecessorTaskIds ?? [],
            },
          ]),
        ),
      );
      setPackageDrafts(
        Object.fromEntries(
          (result.packages ?? []).map((item: any) => [
            item.id,
            {
              status: item.status,
              responsibleUserId: item.responsibleUserId ?? "",
              dueDate: item.dueDate ?? "",
            },
          ]),
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [api, projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!data || !projectId) return;
    const search = new URLSearchParams(window.location.search);
    const taskId = search.get("taskId");
    const entityType = search.get("linkEntityType");
    const entityId = Number(search.get("linkEntityId"));
    if (!taskId || !["rfi", "file_revision", "transmittal"].includes(entityType || "") || !Number.isSafeInteger(entityId) || entityId < 1) return;
    search.delete("linkEntityType"); search.delete("linkEntityId");
    window.history.replaceState({}, "", `${window.location.pathname}?${search.toString()}`);
    void mutate(`/projects/${projectId}/operations/document-connections`, json({ connectionId: crypto.randomUUID(), targetType: "task", targetId: taskId, entityType, entityId, note: "Created from task document launcher" }), tt("Canonical document created and linked once.", "Documento canónico creado y vinculado una vez."));
  // The return payload is consumed once; mutate/load are intentionally excluded.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, projectId]);

  const mutate = async (path: string, init: RequestInit, message: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, init);
      setNotice(message);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const tasksFor = (id: string) =>
    data?.tasks?.filter((task: any) => task.workItemId === id) ?? [];
  const assignmentsFor = (id: string) =>
    data?.assignments?.filter(
      (assignment: any) => assignment.workItemId === id,
    ) ?? [];
  const taskAssignments = (id: string) =>
    data?.assignments?.filter((assignment: any) => assignment.taskId === id) ??
    [];
  const taskDeliverables = (id: string) =>
    data?.deliverables?.filter((item: any) => item.taskId === id) ?? [];
  const packagesFor = (id: string) =>
    data?.packages?.filter((item: any) => item.workItemId === id) ?? [];
  const filteredTasksFor = (id: string) =>
    tasksFor(id).filter((task: any) =>
      matchesOperationsClassification(task, classificationFilters),
    );
  const filteredPackagesFor = (id: string) =>
    packagesFor(id).filter((item: any) =>
      matchesOperationsClassification(item, classificationFilters),
    );
  const packageTaskIdsFor = (id: string) =>
    data?.packageTasks
      ?.filter((item: any) => item.packageId === id)
      .map((item: any) => item.taskId) ?? [];
  const statusLabel = (value: string) =>
    (
      ({
        not_started: tt("Not started", "No iniciada"),
        in_progress: tt("In progress", "En progreso"),
        blocked: tt("Blocked", "Bloqueada"),
        complete: tt("Complete", "Completada"),
        cancelled: tt("Cancelled", "Cancelada"),
      }) as Record<string, string>
    )[value] ?? value;
  const deliverableLabel = (value: string) =>
    (
      ({
        shop_drawing: tt("Shop drawing", "Plano de taller"),
        submittal: tt("Submittal", "Submittal"),
        deliverable: tt("Deliverable", "Entregable"),
        supporting: tt("Supporting file", "Archivo de apoyo"),
      }) as Record<string, string>
    )[value] ?? value;
  const packageTypeLabel = (value: string) =>
    (
      ({
        shop_drawing: tt("Shop drawing", "Plano de taller"),
        submittal: tt("Submittal", "Submittal"),
        mixed: tt("Mixed package", "Paquete mixto"),
        deliverable: tt("Deliverable", "Entregable"),
      }) as Record<string, string>
    )[value] ?? value;
  const packageStatusLabel = (value: string) =>
    (
      ({
        draft: tt("Draft", "Borrador"),
        internal_review: tt("Internal review", "Revisión interna"),
        submitted: tt("Submitted", "Enviado"),
        returned: tt("Returned", "Devuelto"),
        approved: tt("Approved", "Aprobado"),
        cancelled: tt("Cancelled", "Cancelado"),
      }) as Record<string, string>
    )[value] ?? value;
  const packageStatuses = (value: string) =>
    (
      ({
        draft: ["draft", "internal_review", "cancelled"],
        internal_review: [
          "draft",
          "internal_review",
          "submitted",
          "returned",
          "cancelled",
        ],
        submitted: ["submitted", "returned", "approved", "cancelled"],
        returned: ["returned", "internal_review", "submitted", "cancelled"],
        approved: ["approved", "returned", "cancelled"],
        cancelled: ["cancelled", "draft"],
      }) as Record<string, string[]>
    )[value] ?? [value];

  const selectedPdfSections = Object.values(pdfSections).filter(Boolean).length;
  const classificationRecords = [
    ...(data?.packages ?? []),
    ...(data?.tasks ?? []),
  ];
  const classificationOptions = (kind: OperationsClassificationKind) =>
    operationsClassificationOptions(classificationRecords, kind);
  const classificationFilterActive = Object.values(classificationFilters).some(
    Boolean,
  );
  const visibleWorkItems = (data?.workItems ?? []).filter(
    (item: any) =>
      !classificationFilterActive ||
      filteredTasksFor(item.id).length > 0 ||
      filteredPackagesFor(item.id).length > 0,
  );
  const classificationChips = (record: any) =>
    (
      [
        ["discipline", tt("Discipline", "Disciplina")],
        ["service", tt("Service", "Servicio")],
        ["phase", tt("Phase", "Fase")],
      ] as const
    ).map(([kind, label]) => {
      const value = record[`${kind}Name`] || record[`${kind}Code`];
      return value ? (
        <span className="jo-chip" key={kind}>
          {label}: {value}
        </span>
      ) : null;
    });
  const classificationSummary = (record: any) =>
    (
      [
        ["discipline", tt("Discipline", "Disciplina")],
        ["service", tt("Service", "Servicio")],
        ["phase", tt("Phase", "Fase")],
      ] as const
    )
      .map(([kind, label]) => {
        const value = record[`${kind}Name`] || record[`${kind}Code`];
        return value ? `${label}: ${value}` : "";
      })
      .filter(Boolean)
      .join(" · ");
  const pdfOptions = (
    <div style={{ display: "grid", gap: 8 }}>
      {(
        [
          ["summary", tt("Operational summary", "Resumen operativo")],
          ["controls", tt("Project controls", "Control del proyecto")],
          ["budget", tt("Budget governance", "Gobernanza del presupuesto")],
          [
            "work",
            tt(
              "Work items, tasks, and packages",
              "Partidas, tareas y paquetes",
            ),
          ],
        ] as const
      ).map(([key, label]) => (
        <label
          key={key}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 13,
          }}
        >
          <input
            type="checkbox"
            checked={pdfSections[key]}
            onChange={(event) =>
              setPdfSections((current) => ({
                ...current,
                [key]: event.target.checked,
              }))
            }
          />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );

  const exportOperationsPdf = async () => {
    if (!data || !token || selectedPdfSections === 0) return;
    setExportingPdf(true);
    setError("");
    try {
      const rows: string[][] = [];
      if (pdfSections.summary) {
        const totals = data.totals ?? {};
        rows.push(
          [
            tt("Summary", "Resumen"),
            tt("Planned hours", "Horas planificadas"),
            `${money(totals.plannedHours)}h`,
            "—",
          ],
          [
            tt("Summary", "Resumen"),
            tt("Actual hours", "Horas reales"),
            `${money(totals.actualHours)}h`,
            "—",
          ],
          [
            tt("Summary", "Resumen"),
            tt("Work packages", "Paquetes de trabajo"),
            `${data.packageSummary?.total ?? 0}`,
            `${data.packageSummary?.overdue ?? 0} ${tt("overdue", "vencidos")}`,
          ],
        );
      }
      if (pdfSections.controls)
        rows.push(
          [
            tt("Controls", "Control"),
            "CPI",
            String(data.projectControls?.summary?.cpi ?? "—"),
            String(data.projectControls?.summary?.status ?? "—"),
          ],
          [
            tt("Controls", "Control"),
            "EAC / ETC / VAC",
            `${data.projectControls?.summary?.eac ?? "—"} / ${data.projectControls?.summary?.etc ?? "—"} / ${data.projectControls?.summary?.vac ?? "—"}`,
            "—",
          ],
        );
      if (pdfSections.budget)
        rows.push([
          tt("Budget", "Presupuesto"),
          tt("Baseline", "Línea base"),
          String(
            data.budgetGovernance?.baseline?.version ??
              tt("Not frozen", "No congelada"),
          ),
          String(data.budgetGovernance?.status ?? "—"),
        ]);
      if (pdfSections.work) {
        for (const item of data.workItems ?? []) {
          rows.push([
            tt("Work item", "Partida"),
            item.name,
            `${money(item.plannedHours)}h`,
            item.description || "—",
          ]);
          for (const task of filteredTasksFor(item.id))
            rows.push([
              tt("Task", "Tarea"),
              language === "es" ? task.nameEs : task.nameEn,
              `${task.progressPercent}%`,
              [statusLabel(task.status), classificationSummary(task)]
                .filter(Boolean)
                .join(" · "),
            ]);
          for (const pkg of filteredPackagesFor(item.id))
            rows.push([
              tt("Package", "Paquete"),
              `${pkg.packageCode} · ${pkg.title}`,
              `${pkg.progressPercent}%`,
              [packageStatusLabel(pkg.status), classificationSummary(pkg)]
                .filter(Boolean)
                .join(" · "),
            ]);
        }
      }
      await downloadGovernedCurrentViewPdf(
        projectId,
        token,
        {
          surface: "job-operations",
          lang: language,
          context: [
            `${tt("Project", "Proyecto")}: ${data.project?.name ?? projectId}`,
            `${tt("Included sections", "Secciones incluidas")}: ${Object.entries(
              pdfSections,
            )
              .filter(([, value]) => value)
              .map(([key]) => key)
              .join(", ")}`,
            classificationFilterActive
              ? `${tt("Classification filters", "Filtros de clasificación")}: ${Object.entries(
                  classificationFilters,
                )
                  .filter(([, value]) => value)
                  .map(([kind, value]) => `${kind}=${value}`)
                  .join(", ")}`
              : `${tt("Classification filters", "Filtros de clasificación")}: ${tt("All", "Todos")}`,
          ],
          columns: [
            tt("Section", "Sección"),
            tt("Record", "Registro"),
            tt("Value", "Valor"),
            tt("Status / detail", "Estado / detalle"),
          ],
          rows,
          emptyMessage: tt(
            "No selected Job Operations information is available.",
            "No hay información seleccionada de Operaciones.",
          ),
        },
        `${data.project?.code ?? `project-${projectId}`}-job-operations.pdf`,
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : tt(
              "The Job Operations PDF could not be generated.",
              "No se pudo generar el PDF de Operaciones.",
            ),
      );
    } finally {
      setExportingPdf(false);
    }
  };

  if (!data)
    return (
      <FinancialProjectShell projectId={projectId} activeTab="operations">
        <style>{jobOperationsStyles}</style>
        <main className="jo">
          {busy ? (
            <p className="jo-loading" role="status">
              <RefreshCw size={15} />
              {tt(
                "Loading job operations…",
                "Cargando operaciones del trabajo…",
              )}
            </p>
          ) : (
            <div className="jo-error" role="alert">
              <AlertTriangle size={16} />
              {error ||
                tt(
                  "Job Operations is unavailable.",
                  "Operaciones no está disponible.",
                )}
              <div className="jo-actions">
                <button type="button" onClick={() => void load()}>
                  <RefreshCw size={14} />
                  {tt("Try again", "Intentar de nuevo")}
                </button>
              </div>
            </div>
          )}
        </main>
      </FinancialProjectShell>
    );
  const total = data.totals ?? {};
  const shopDrawingContinuity = shopDrawingEvidenceContinuity({ packages:data.packages, packageTasks:data.packageTasks, deliverables:data.deliverables, connections:data.documentConnections });
  const shopDrawingOverview = coordinatorShopDrawingOverview({ packages:data.packages, packageTasks:data.packageTasks, tasks:data.tasks, deliverables:data.deliverables, connections:data.documentConnections });
  const progress = data.tasks?.length
    ? Math.round(
        data.tasks.reduce(
          (sum: number, task: any) => sum + n(task.progressPercent),
          0,
        ) / data.tasks.length,
      )
    : 0;
  const hourMetrics = operationalHourMetrics(total.plannedHours, total.actualHours, progress);
  const dailyQueues = buildDailyWorkQueues(
    data.tasks ?? [],
    data.assignments ?? [],
    Number(user?.id),
    data.canManage === true,
  );
  const itemById = new Map<string, any>((data.workItems ?? []).map((item:any) => [item.id,item]));
  const taskContext = (task:any) => {
    const item = itemById.get(task.workItemId);
    return [item?.displayCode || item?.stableScopeItemId, item?.name, item?.locationLabel,
      item?.tradeCode || task.disciplineCode].filter(Boolean).join(" · ");
  };
  const taskHeadline = (task:any) => taskContext(task) || (language === "es" ? task.nameEs : task.nameEn);
  const queue = (title: string, tasks: any[], empty: string) => (
    <div className="jo-queue">
      <h3><span>{title}</span><span className="jo-chip">{tasks.length}</span></h3>
      {tasks.length === 0 ? <p className="jo-muted">{empty}</p> : tasks.slice(0, 8).map((task) => (
        <button key={task.id} type="button" onClick={() => focusTask(task.id)}>
          <strong>{taskHeadline(task)}</strong>
          <small>{language === "es" ? task.nameEs : task.nameEn}</small>
          <small>{statusLabel(task.status)} · {task.dueDate ? `${tt("Due", "Vence")} ${String(task.dueDate).slice(0, 10)}` : tt("No due date", "Sin fecha límite")}</small>
        </button>
      ))}
    </div>
  );
  return (
    <FinancialProjectShell projectId={projectId} activeTab="operations">
      <style>{jobOperationsStyles}</style>
      <main className="jo">
        {(data.approvalPending || data.directorReviewEnabled) && data.intakeId && <section className="jo-card" role="status">
          {data.approvalPending && <>
          <h2>{tt("Planning open · Director approval pending", "Planificación disponible · Aprobación del director pendiente")}</h2>
          <p>{tt("Assign people and schedule work now. Execution, time entry and QC unlock after director approval.",
            "Asigne responsables y fechas. La ejecución, el registro de horas y el control de calidad se habilitan tras la aprobación del director.")}</p></>}
          <a href={`/edt-activation?projectId=${projectId}&intakeId=${encodeURIComponent(data.intakeId)}&review=1`}>
            {tt("Review EDT and approval status", "Revisar EDT y estado de aprobación")}
          </a>
        </section>}
        <header className="jo-head">
          <div>
            <span className="jo-chip">{tt("COMMAND", "COMANDO")}</span>
            <h1>{tt("Job Operations", "Operaciones del Trabajo")}</h1>
            <p>
              {tt(
                "Run activated work, assign people, record actual hours, and connect project deliverables.",
                "Ejecute el trabajo activado, asigne personas, registre horas reales y conecte los entregables del proyecto.",
              )}
            </p>
          </div>
          <div className="jo-head-actions">
            <PrintPdfButton
              lang={language}
              selectionMode
              loading={exportingPdf}
              disabled={!token}
              disabledReason={
                selectedPdfSections === 0
                  ? tt(
                      "Select at least one PDF section.",
                      "Seleccione al menos una sección del PDF.",
                    )
                  : undefined
              }
              configurationInvalid={selectedPdfSections === 0}
              options={pdfOptions}
              currentViewSummary={[
                `${tt("Project", "Proyecto")}: ${data.project?.name ?? projectId}`,
              ]}
              onClick={() => void exportOperationsPdf()}
            />
            <button
              className="jo-refresh"
              disabled={busy}
              onClick={() => void load()}
            >
              <RefreshCw size={15} />
              {tt("Refresh", "Actualizar")}
            </button>
          </div>
        </header>
        {activeIntakeReturn && <section className="jo-card" role="status">
          <span className="jo-chip">{tt("ACTIVE JOB SOURCE", "ORIGEN DEL TRABAJO ACTIVO")}</span>
          <h2>{tt("Continue delivery here, then return to Intake review", "Continúe la entrega aquí y luego vuelva a la revisión de Ingreso")}</h2>
          <p>{tt("Your active-job setup remains available as the source record. Returning opens its review section without losing this Operations work.", "La configuración del trabajo activo permanece disponible como registro de origen. Al volver se abre su sección de revisión sin perder este trabajo de Operaciones.")}</p>
          <Link href={activeIntakeReturn.href}>{tt("Return to active Intake review", "Volver a la revisión del Ingreso activo")}</Link>
        </section>}
        {data.available && <section className="jo-card jo-daily" aria-labelledby="daily-work-title">
          <span className="jo-chip">{tt("START HERE", "EMPIECE AQUÍ")}</span>
          <h2 id="daily-work-title">{tt("Today's work", "Trabajo de hoy")}</h2>
          <p>{tt("Open the work that needs action now. Project setup and reporting remain below.", "Abra el trabajo que requiere acción ahora. La configuración y los reportes permanecen abajo.")}</p>
          <div className="jo-daily-grid">
            {queue(tt("Assigned to me", "Asignado a mí"), dailyQueues.assigned, data.canManage ? tt("Nothing is assigned to you. Assign an active member below or open an unassigned task.", "No tiene tareas asignadas. Asigne un miembro activo abajo o abra una tarea sin responsable.") : tt("No active tasks are assigned to you. Review project work or ask the project leader for the next assignment.", "No tiene tareas activas asignadas. Revise el trabajo del proyecto o solicite la próxima asignación al líder."))}
            {queue(tt("Blockers", "Bloqueos"), dailyQueues.blockers, tt("No visible blocked work.", "No hay trabajo bloqueado visible."))}
            {data.canManage && queue(tt("Needs an assignee", "Necesita responsable"), dailyQueues.unassigned, tt("Every active task has an assignee or priced resource.", "Cada tarea activa tiene responsable o recurso valorizado."))}
          </div>
        </section>}
        {data.canManage && (data.resourceDemands?.length ?? 0) > 0 && <section className="jo-card" aria-labelledby="resource-demand-title">
          <h2 id="resource-demand-title">{tt("Future staffing demand", "Demanda futura de personal")}</h2>
          <p>{tt("Assign only the floor or task you are ready to staff. The remaining approved demand stays unassigned and its Intake baseline is unchanged.", "Asigne solamente el piso o la tarea que esté listo para dotar. La demanda aprobada restante queda sin asignar y su línea base de Ingreso no cambia.")}</p>
          <div style={{overflow:"auto"}}><table className="jo-table"><thead><tr><th>{tt("Role", "Rol")}</th><th>{tt("Floor / location", "Piso / ubicación")}</th><th>{tt("Quantity", "Cantidad")}</th><th>{tt("Planned hours", "Horas previstas")}</th><th>{tt("State", "Estado")}</th></tr></thead><tbody>
            {data.resourceDemands.map((demand:any)=>{const reconciliation=data.resourceReconciliation?.find((row:any)=>row.demandId===demand.id);return <tr key={demand.id}><td>{demand.role}</td><td>{demand.locationLabel || "—"}</td><td>{demand.resourceCount}</td><td>{money(demand.plannedHours)}h</td><td>{reconciliation ? tt(`${money(reconciliation.assignedHours)}h assigned · ${money(reconciliation.actualHours)}h actual · ${money(reconciliation.remainingHours)}h remaining`, `${money(reconciliation.assignedHours)}h asignadas · ${money(reconciliation.actualHours)}h reales · ${money(reconciliation.remainingHours)}h restantes`) : tt("Unassigned — allocate from the matching task below", "Sin asignar — asigne desde la tarea correspondiente abajo")}</td></tr>})}
          </tbody></table></div>
        </section>}
        {data.internalCostGovernance?.visible && <section className="jo-card" aria-labelledby="internal-cost-governance-title">
          <h2 id="internal-cost-governance-title">{tt("Internal cost governance", "Gobernanza del costo interno")}</h2>
          <p>{tt("Approved company policy supplies member costs automatically when priced work is assigned. Job Intake cannot edit or bypass this authority.", "La política empresarial aprobada suministra automáticamente el costo del miembro al asignar trabajo valorizado. Ingreso del Trabajo no puede editar ni omitir esta autoridad.")}</p>
          {data.internalCostGovernance.activePolicy ? <div className="jo-summary-grid">
            <div><span>{tt("Policy version", "Versión de política")}</span><strong>v{data.internalCostGovernance.activePolicy.version}</strong></div>
            <div><span>{tt("Effective", "Vigente")}</span><strong>{String(data.internalCostGovernance.activePolicy.effectiveFrom).slice(0,10)}</strong></div>
            <div><span>{tt("Drafter", "Dibujante")}</span><strong>{money(data.internalCostGovernance.activePolicy.roleRates?.drafter)}/h</strong></div>
            <div><span>{tt("Coordinator", "Coordinador")}</span><strong>{money(data.internalCostGovernance.activePolicy.roleRates?.coordinator)}/h</strong></div>
          </div> : <p role="status">{data.internalCostGovernance.canApprove
            ? tt("No approved internal-cost policy is effective. You already have the configured cost-approval authority and can review the pending governance action.", "No hay una política de costo interno aprobada y vigente. Usted ya tiene la autoridad configurada para aprobar costos y puede revisar la acción de gobernanza pendiente.")
            : tt("No approved internal-cost policy is effective. Ask a different active company financial administrator or global Super Administrator to review the pending governance action. The label does not grant access.", "No hay una política de costo interno aprobada y vigente. Solicite a otro administrador financiero activo de la empresa o Super Administrador global que revise la acción de gobernanza pendiente. La etiqueta no concede acceso.")}</p>}
          {(data.internalCostGovernance.memberProfiles?.length ?? 0)>0 && <div style={{overflow:"auto"}}><table className="jo-table"><thead><tr><th>{tt("Member", "Miembro")}</th><th>{tt("Role", "Rol")}</th><th>{tt("Approved rate", "Tarifa aprobada")}</th><th>{tt("Version / state", "Versión / estado")}</th></tr></thead><tbody>{data.internalCostGovernance.memberProfiles.map((profile:any)=><tr key={profile.id}><td>{profile.memberName}</td><td>{profile.costRole}</td><td>{money(profile.hourlyRate)}/h</td><td>v{profile.version} · {profile.status}</td></tr>)}</tbody></table></div>}
          {data.internalCostGovernance.canPropose && !data.internalCostGovernance.activePolicy && <form className="jo-form" onSubmit={(event)=>{event.preventDefault();const form=new FormData(event.currentTarget);void mutate(`/projects/${projectId}/operations/internal-cost/policies`,json({drafterRate:form.get("drafterRate"),coordinatorRate:form.get("coordinatorRate"),effectiveFrom:form.get("effectiveFrom"),reason:form.get("reason")}),tt("Internal-cost policy proposed for governed review.","Política de costo interno propuesta para revisión controlada."));}}>
            <h4>{tt("Propose controlled internal-cost policy", "Proponer política controlada de costo interno")}</h4>
            <div className="jo-grid"><label>{tt("Drafter USD/hour", "Dibujante USD/hora")}<input name="drafterRate" type="number" min="0" step="0.01" required defaultValue="10"/></label><label>{tt("Coordinator USD/hour", "Coordinador USD/hora")}<input name="coordinatorRate" type="number" min="0" step="0.01" required defaultValue="10"/></label><label>{tt("Effective date", "Fecha de vigencia")}<input name="effectiveFrom" type="date" required defaultValue={today()}/></label></div>
            <label>{tt("Governance reason", "Motivo de gobernanza")}<textarea name="reason" minLength={10} required defaultValue="GA Build 9 controlled internal-cost authority"/></label><button className="primary" disabled={busy} type="submit">{tt("Propose policy", "Proponer política")}</button>
          </form>}
          {(data.internalCostGovernance.pendingPolicies?.length ?? 0)>0 && <div className="jo-sub"><h4>{tt("Pending policy decisions", "Decisiones de política pendientes")}</h4>{data.internalCostGovernance.pendingPolicies.map((policy:any)=><div className="jo-actions" key={policy.id}><span>v{policy.version} · {String(policy.effectiveFrom).slice(0,10)}</span>{data.internalCostGovernance.canApprove && <><button className="primary" disabled={busy} onClick={()=>void mutate(`/projects/${projectId}/operations/internal-cost/policies/${policy.id}/decision`,json({outcome:"approved",reason:"GA Build 9 reviewed controlled policy approval"}),tt("Internal-cost policy approved.","Política de costo interno aprobada."))}>{tt("Approve", "Aprobar")}</button><button disabled={busy} onClick={()=>void mutate(`/projects/${projectId}/operations/internal-cost/policies/${policy.id}/decision`,json({outcome:"rejected",reason:"GA Build 9 controlled policy rejection"}),tt("Internal-cost policy rejected.","Política de costo interno rechazada."))}>{tt("Reject", "Rechazar")}</button></>}</div>)}</div>}
          {data.internalCostGovernance.canPropose && data.internalCostGovernance.activePolicy && <form className="jo-form" onSubmit={(event)=>{event.preventDefault();const form=new FormData(event.currentTarget);void mutate(`/projects/${projectId}/operations/internal-cost/profiles`,json({userId:Number(form.get("userId")),policyVersionId:data.internalCostGovernance.activePolicy.id,costRole:form.get("costRole"),effectiveFrom:form.get("effectiveFrom"),reason:form.get("reason")}),tt("Member cost profile proposed for governed review.","Perfil de costo del miembro propuesto para revisión controlada."));}}>
            <h4>{tt("Propose member cost profile", "Proponer perfil de costo del miembro")}</h4><div className="jo-grid"><label>{tt("Member", "Miembro")}<select name="userId" required>{data.members.map((member:any)=><option key={member.id} value={member.id}>{member.fullName || member.email}</option>)}</select></label><label>{tt("Cost role", "Rol de costo")}<select name="costRole" defaultValue="coordinator"><option value="coordinator">{tt("Coordinator", "Coordinador")}</option><option value="drafter">{tt("Drafter", "Dibujante")}</option></select></label><label>{tt("Effective date", "Fecha de vigencia")}<input name="effectiveFrom" type="date" required defaultValue={today()}/></label></div><label>{tt("Governance reason", "Motivo de gobernanza")}<textarea name="reason" minLength={10} required defaultValue="GA Build 9 controlled member cost profile"/></label><button className="primary" disabled={busy} type="submit">{tt("Propose profile", "Proponer perfil")}</button>
          </form>}
          {(data.internalCostGovernance.memberProfiles ?? []).filter((profile:any)=>profile.status==="proposed").map((profile:any)=><div className="jo-actions" key={`decision-${profile.id}`}><span>{profile.memberName} · {profile.costRole} · {money(profile.hourlyRate)}/h</span>{data.internalCostGovernance.canApprove && <><button className="primary" disabled={busy} onClick={()=>void mutate(`/projects/${projectId}/operations/internal-cost/profiles/${profile.id}/decision`,json({outcome:"approved",reason:"GA Build 9 reviewed controlled profile approval"}),tt("Member cost profile approved.","Perfil de costo del miembro aprobado."))}>{tt("Approve profile", "Aprobar perfil")}</button><button disabled={busy} onClick={()=>void mutate(`/projects/${projectId}/operations/internal-cost/profiles/${profile.id}/decision`,json({outcome:"rejected",reason:"GA Build 9 controlled profile rejection"}),tt("Member cost profile rejected.","Perfil de costo del miembro rechazado."))}>{tt("Reject profile", "Rechazar perfil")}</button></>}</div>)}
        </section>}
        {data.floorHourCostGovernance?.visible && <section className="jo-card" aria-labelledby="floor-hour-cost-title">
          <h2 id="floor-hour-cost-title">{tt("Floor-hour cost control", "Control de costo por horas del piso")}</h2>
          <p>{tt("Only hours beyond the approved floor estimate use the $3.50/hour excess rate. Normal hours keep each member's approved cost, and customer billing never changes.", "Solo las horas que exceden el estimado aprobado del piso usan la tarifa de exceso de $3.50/hora. Las horas normales conservan el costo aprobado de cada miembro y la facturación al cliente nunca cambia.")}</p>
          {(data.floorHourCostGovernance.estimates?.length??0)===0 ? <p role="status">{tt("No approved floor-hour estimate exists. BIMLog will not apply an excess rate without that baseline.", "No existe un estimado aprobado de horas del piso. BIMLog no aplicará una tarifa de exceso sin esa línea base.")}</p> : <div style={{overflow:"auto"}}><table className="jo-table"><thead><tr><th>{tt("Scope / floor", "Alcance / piso")}</th><th>{tt("Estimate", "Estimado")}</th><th>{tt("Version / state", "Versión / estado")}</th><th>{tt("Normal hours / cost", "Horas / costo normal")}</th><th>{tt("Excess hours / cost", "Horas / costo excedente")}</th><th>{tt("Total internal cost", "Costo interno total")}</th></tr></thead><tbody>
            {data.floorHourCostGovernance.estimates.map((estimate:any)=>{const breakdown=data.floorHourCostGovernance.breakdowns?.find((row:any)=>row.estimateVersionId===estimate.id);return <tr key={estimate.id}><td>{estimate.workItemName}<br/><small>{estimate.locationIdentity}</small></td><td>{money(estimate.approvedHours)}h</td><td>v{estimate.version} · {estimate.status}</td><td>{breakdown?`${money(breakdown.normalHours)}h / ${money(breakdown.normalCost)}`:"—"}</td><td>{breakdown?`${money(breakdown.excessHours)}h / ${money(breakdown.excessCost)}`:"—"}</td><td>{breakdown?money(breakdown.totalCost):"—"}</td></tr>})}
          </tbody></table></div>}
          {data.canManage && (data.workItems ?? []).some((item:any)=>item.locationIdentity) && <form className="jo-form" onSubmit={(event)=>{event.preventDefault();const form=new FormData(event.currentTarget);void mutate(`/projects/${projectId}/operations/floor-hour-estimates`,json({workItemId:form.get("workItemId"),approvedHours:form.get("approvedHours"),reason:form.get("reason")}),tt("Floor-hour estimate proposed for CEO review.","Estimado de horas del piso propuesto para revisión del CEO."));}}>
            <h4>{tt("Propose floor-hour estimate", "Proponer estimado de horas del piso")}</h4>
            <p>{tt("Choose a scope with a canonical floor or location. The $3.50 excess rate remains inactive until an authorized CEO decision approves this version.", "Elija un alcance con piso o ubicación canónica. La tarifa excedente de $3.50 permanece inactiva hasta que una decisión autorizada del CEO apruebe esta versión.")}</p>
            <div className="jo-grid"><label>{tt("Scope / floor", "Alcance / piso")}<select name="workItemId" required>{(data.workItems ?? []).filter((item:any)=>item.locationIdentity).map((item:any)=><option key={item.id} value={item.id}>{item.name} · {item.locationIdentity}</option>)}</select></label><label>{tt("Approved hours", "Horas aprobadas")}<input name="approvedHours" type="number" min="0.01" step="0.01" required/></label></div>
            <label>{tt("Estimate reason", "Motivo del estimado")}<textarea name="reason" minLength={10} maxLength={1000} required/></label><button className="primary" disabled={busy}>{tt("Submit estimate for review", "Enviar estimado a revisión")}</button>
          </form>}
          {data.canManage && !(data.workItems ?? []).some((item:any)=>item.locationIdentity) && <p role="status">{tt("No active scope has a canonical floor or location. Return to Job Intake, assign the intended location, activate the corrected scope, then reopen Operations.", "Ningún alcance activo tiene piso o ubicación canónica. Vuelva a Ingreso del Trabajo, asigne la ubicación prevista, active el alcance corregido y luego reabra Operaciones.")}</p>}
          {(data.floorHourCostGovernance.estimates ?? []).filter((estimate:any)=>estimate.status==="proposed").map((estimate:any)=><form className="jo-form" key={`floor-decision-${estimate.id}`} onSubmit={(event)=>event.preventDefault()}>
            <h4>{tt("Pending CEO decision", "Decisión del CEO pendiente")} · {estimate.workItemName} · v{estimate.version}</h4>
            <label>{tt("Decision reason", "Motivo de la decisión")}<textarea value={floorDecisionReasons[estimate.id] ?? ""} minLength={10} maxLength={1000} required onChange={event=>setFloorDecisionReasons(current=>({...current,[estimate.id]:event.target.value}))}/></label>
            {Boolean((user as {isSuperAdmin?:boolean}|null)?.isSuperAdmin) ? <div className="jo-actions"><button className="primary" type="button" disabled={busy||(floorDecisionReasons[estimate.id]??"").trim().length<10} onClick={()=>void mutate(`/projects/${projectId}/operations/floor-hour-estimates/${estimate.id}/decision`,json({outcome:"approved",reason:floorDecisionReasons[estimate.id]}),tt("Floor-hour estimate approved and cost allocation refreshed.","Estimado de horas del piso aprobado y asignación de costos actualizada."))}>{tt("Approve estimate", "Aprobar estimado")}</button><button type="button" disabled={busy||(floorDecisionReasons[estimate.id]??"").trim().length<10} onClick={()=>void mutate(`/projects/${projectId}/operations/floor-hour-estimates/${estimate.id}/decision`,json({outcome:"rejected",reason:floorDecisionReasons[estimate.id]}),tt("Floor-hour estimate rejected without applying excess cost.","Estimado de horas del piso rechazado sin aplicar costo excedente."))}>{tt("Reject estimate", "Rechazar estimado")}</button></div> : <p role="status">{tt("Only the configured CEO authority can decide this estimate. The pending version remains visible and unchanged.", "Solo la autoridad configurada del CEO puede decidir este estimado. La versión pendiente permanece visible y sin cambios.")}</p>}
          </form>)}
        </section>}
        {Boolean((user as { isSuperAdmin?: boolean } | null)?.isSuperAdmin) &&
          <EdtDirectorAssignmentPanel key={`${projectId}-${token}-${language}`} projectId={projectId} currentUserId={Number(user?.id)} api={api} tt={tt} />}
        {data.identity?.intakeId && <EdtPlanPreviewPanel
          projectId={projectId}
          intakeId={String(data.identity.intakeId)}
          operationTaskId={requestedTaskId}
          loadPlan={() => api(`/projects/${projectId}/edt-engine/intakes/${encodeURIComponent(String(data.identity.intakeId))}/activation-candidate`)}
          tt={tt}
        />}
        {token && <TimeApprovalPanel projectId={projectId} token={token} lang={language} onChanged={() => void load()} />}
        {(data.reportingContracts?.length ?? 0) > 0 && (
          <section className="jo-card">
            <h2>
              {tt(
                "Contract reporting identity",
                "Identidad contractual para reportes",
              )}
            </h2>
            <div style={{ overflow: "auto" }}>
              <table className="jo-table">
                <thead>
                  <tr>
                    <th>{tt("Job", "Trabajo")}</th>
                    <th>{tt("Client", "Cliente")}</th>
                    <th>{tt("Contract / quote", "Contrato / cotización")}</th>
                    <th>{tt("Type", "Tipo")}</th>
                    <th>{tt("State", "Estado")}</th>
                    <th>{tt("Reference", "Referencia")}</th>
                    <th>{tt("APUs", "APUs")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reportingContracts.map((contract: any) => (
                    <tr key={contract.id}>
                      <td>
                        {contract.projectName}
                        <br />
                        <small>{contract.projectCode}</small>
                      </td>
                      <td>{contract.clientCompany}</td>
                      <td>{contract.contractName}</td>
                      <td>{contract.contractType?.replaceAll("_", " ")}</td>
                      <td>
                        {contract.reportingStatus?.replaceAll("_", " ")} ·{" "}
                        {contract.lifecycleStatus}
                      </td>
                      <td>
                        {contract.contractNumber ||
                          contract.quotationNumber ||
                          "—"}
                      </td>
                      <td>
                        {contract.apuCount} ·{" "}
                        {(contract.apuPlanVersions || []).join(", ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {(data.apuSnapshots?.length ?? 0) > 0 && (
          <section className="jo-card">
            <h2>{tt("Immutable APU history", "Historial APU inmutable")}</h2>
            <div style={{ overflow: "auto" }}>
              <table className="jo-table">
                <thead>
                  <tr>
                    <th>{tt("Contract Item", "Partida de Contrato")}</th>
                    <th>{tt("APU version", "Versión APU")}</th>
                    <th>{tt("Quantity", "Cantidad")}</th>
                    <th>{tt("Unit rate", "Tarifa unitaria")}</th>
                    <th>{tt("Value", "Valor")}</th>
                    <th>{tt("Fingerprint", "Huella")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.apuSnapshots.map((snapshot: any) => (
                    <tr key={snapshot.snapshotFingerprint}>
                      <td>{snapshot.stableLineId}</td>
                      <td>{snapshot.pricingSnapshot?.apuPlanVersion ?? "—"}</td>
                      <td>
                        {snapshot.pricingSnapshot?.quantity}{" "}
                        {snapshot.pricingSnapshot?.unit}
                      </td>
                      <td>{snapshot.pricingSnapshot?.unitRate}</td>
                      <td>{snapshot.pricingSnapshot?.contractValue}</td>
                      <td>
                        <code>
                          {String(snapshot.snapshotFingerprint).slice(0, 12)}
                        </code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {error && (
          <div className="jo-error" role="alert">
            {error}
          </div>
        )}
        {notice && <div className="jo-ok">{notice}</div>}
        {!data.available && (
          <div className="jo-empty">
            <BriefcaseBusiness size={22} />
            <h2>
              {tt(
                "Activate Job Intake first",
                "Primero active el Ingreso del Trabajo",
              )}
            </h2>
            <p>
              {tt(
                "Assignment controls appear here only after Job Intake creates the operational tasks. Nothing can be assigned on this page before activation.",
                "Los controles de asignación aparecen aquí solo después de que el Ingreso del Trabajo crea las tareas operativas. No se puede asignar nada en esta página antes de activar.",
              )}
            </p>
            <ol>
              <li>
                {tt(
                  "Open Job Intake & Setup.",
                  "Abra Ingreso y Configuración del Trabajo.",
                )}
              </li>
              <li>
                {tt(
                  "In Team & resource plan, choose the project leader and add each assignment.",
                  "En Equipo y plan de recursos, seleccione al líder del proyecto y agregue cada asignación.",
                )}
              </li>
              <li>
                {tt(
                  "In Review & activate, complete the confirmations and select Activate operational job.",
                  "En Revisar y activar, complete las confirmaciones y seleccione Activar trabajo operativo.",
                )}
              </li>
              <li>
                {tt(
                  "Return here to update assignees, progress, hours, and work packages.",
                  "Regrese aquí para actualizar responsables, avance, horas y paquetes de trabajo.",
                )}
              </li>
            </ol>
            <Link
              className="primary"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: "#1d4ed8",
                border: "1px solid #1d4ed8",
                borderRadius: 8,
                color: "#fff",
                fontWeight: 700,
                padding: "9px 12px",
                textDecoration: "none",
              }}
              href={`/projects/${projectId}/intake`}
            >
              {tt(
                "Open Job Intake & Setup",
                "Abrir Ingreso y Configuración del Trabajo",
              )}
            </Link>
          </div>
        )}
        {data.available && (
          <>
            <section className="jo-summary">
              <div className="jo-stat">
                <strong>{money(total.plannedHours)}h</strong>
                <span>{tt("Planned hours", "Horas planificadas")}</span>
              </div>
              <div className="jo-stat">
                <strong>{money(total.actualHours)}h</strong>
                <span title={tt("Time recorded to date; approval state is shown in Time approval.", "Tiempo registrado hasta hoy; el estado de aprobación se muestra en Aprobación de tiempo.")}>{tt("Recorded actual hours", "Horas reales registradas")}</span>
              </div>
              <div className="jo-stat">
                <strong>{money(hourMetrics.unused)}h</strong>
                <span title={tt("Planned hours minus recorded actual hours, never below zero.", "Horas planificadas menos horas reales registradas, nunca menor que cero.")}>{tt("Unused planned hours", "Horas planificadas sin usar")}</span>
              </div>
              <div className="jo-stat">
                <strong>{hourMetrics.estimatedRemaining == null ? "—" : `${money(hourMetrics.estimatedRemaining)}h`}</strong>
                <span title={tt("Progress-based estimate. It is unavailable until progress is recorded.", "Estimación basada en avance. No está disponible hasta registrar avance.")}>{tt("Estimated hours remaining", "Horas restantes estimadas")}</span>
              </div>
              <div className="jo-stat">
                <strong>{progress}%</strong>
                <span>{tt("Task progress", "Progreso de tareas")}</span>
              </div>
              <div className="jo-stat">
                <strong>{data.packageSummary?.total ?? 0}</strong>
                <span>{tt("Work packages", "Paquetes de trabajo")}</span>
              </div>
              <div className="jo-stat">
                <strong>{data.packageSummary?.overdue ?? 0}</strong>
                <span>{tt("Overdue packages", "Paquetes vencidos")}</span>
              </div>
              <div className="jo-stat">
                <strong>{data.packageSummary?.blocked ?? 0}</strong>
                <span>
                  {tt("Packages with blockers", "Paquetes con bloqueos")}
                </span>
              </div>
              <div className="jo-stat">
                <strong>{data.packageSummary?.approved ?? 0}</strong>
                <span>{tt("Approved packages", "Paquetes aprobados")}</span>
              </div>
              <div className="jo-stat">
                <strong>{shopDrawingContinuity.filter(row => row.evidence > 0).length}/{shopDrawingContinuity.length}</strong>
                <span>{tt("Shop drawings with connected evidence", "Planos de taller con evidencia conectada")}</span>
              </div>
              {data.capabilities?.budget && (
                <>
                  <div className="jo-stat jo-financial">
                    <strong>{money(total.plannedInternalCost)}</strong>
                    <span>
                      {tt("Planned internal cost", "Costo interno planificado")}
                    </span>
                  </div>
                  <div className="jo-stat jo-financial">
                    <strong>{money(total.actualInternalCost)}</strong>
                    <span>
                      {tt("Actual internal cost", "Costo interno real")}
                    </span>
                  </div>
                </>
              )}
              {data.capabilities?.cost_value_planner && (
                <>
                  <div className="jo-stat jo-financial">
                    <strong>{money(total.plannedBillableValue)}</strong>
                    <span>
                      {tt(
                        "Planned billable value",
                        "Valor facturable planificado",
                      )}
                    </span>
                  </div>
                  <div className="jo-stat jo-financial">
                    <strong>{money(total.earnedBillableValue)}</strong>
                    <span>
                      {tt("Recorded-hour billable value", "Valor facturable de horas registradas")}
                    </span>
                  </div>
                </>
              )}
            </section>
            {shopDrawingOverview.length > 0 && <section className="jo-card"><h2>{tt("Shop drawing delivery overview", "Resumen de entrega de planos de taller")}</h2><p>{tt("Follow each selected floor and discipline from planned work through issue, review, revision and approval. Unassigned future work stays visible.", "Siga cada piso y disciplina seleccionados desde la planificación hasta emisión, revisión, corrección y aprobación. El trabajo futuro sin asignar permanece visible.")}</p><div className="table-scroll"><table><thead><tr><th>{tt("Package", "Paquete")}</th><th>{tt("Floor", "Piso")}</th><th>{tt("Discipline", "Disciplina")}</th><th>{tt("State", "Estado")}</th><th>{tt("Progress", "Progreso")}</th><th>{tt("Evidence", "Evidencia")}</th><th>{tt("Next action", "Siguiente acción")}</th></tr></thead><tbody>{shopDrawingOverview.map(row=><tr key={row.packageId}><td>{row.code}</td><td>{row.floor}</td><td>{row.discipline}</td><td>{row.state}{row.unassigned ? ` · ${tt("Unassigned", "Sin asignar")}` : ""}</td><td>{row.progress}%</td><td>{row.evidence}</td><td>{row.nextAction}</td></tr>)}</tbody></table></div></section>}
            <DocumentConnectionsPanel
              data={data}
              projectId={projectId}
              language={language}
              tt={tt}
              api={api}
              reload={load}
              busy={busy}
            />
            <ProjectControlsDashboard
              controls={data.projectControls}
              members={data.members ?? []}
              packages={data.packages ?? []}
              tasks={data.tasks ?? []}
              assignments={data.assignments ?? []}
              workItems={data.workItems ?? []}
              packageTasks={data.packageTasks ?? []}
              projectId={projectId}
              token={token}
            />
            <BudgetGovernancePanel
              projectId={projectId}
              governance={data.budgetGovernance}
              canManage={data.canManage}
              busy={busy}
              mutate={mutate}
            />
            {data.configurationSnapshot && (
              <section className="jo-card" aria-label={tt("Activated project configuration", "Configuración activada del proyecto")}>
                <div className="jo-item-head"><div>
                  <h2>{tt("Activated project configuration", "Configuración activada del proyecto")}</h2>
                  <p>{tt("Read-only evidence captured by Job Intake; operational authorities remain unchanged.", "Evidencia de solo lectura capturada por el Ingreso del Trabajo; las autoridades operativas no cambian.")}</p>
                </div></div>
                <div className="jo-chips">
                  <span className="jo-chip">{tt("Delivery", "Entrega")}: {data.configurationSnapshot.deliveryMethod}</span>
                  <span className="jo-chip">{tt("Budget governance", "Gobernanza del presupuesto")}: {data.configurationSnapshot.budgetGovernancePolicy}</span>
                </div>
              </section>
            )}
            <section
              className="jo-card"
              aria-label={tt(
                "Classification filters",
                "Filtros de clasificación",
              )}
            >
              <div className="jo-item-head">
                <div>
                  <h2>
                    {tt("Filter operational work", "Filtrar trabajo operativo")}
                  </h2>
                  <p>
                    {tt(
                      "Use the governed discipline, service, and phase saved at activation.",
                      "Use la disciplina, el servicio y la fase gobernados guardados durante la activación.",
                    )}
                  </p>
                </div>
                <span className="jo-chip">
                  {visibleWorkItems.length}/{data.workItems.length}{" "}
                  {tt("scope items", "partidas")}
                </span>
              </div>
              <div className="jo-filters">
                {(["discipline", "service", "phase"] as const).map((kind) => (
                  <label key={kind}>
                    {kind === "discipline"
                      ? tt("Discipline", "Disciplina")
                      : kind === "service"
                        ? tt("Service", "Servicio")
                        : tt("Phase", "Fase")}
                    <select
                      value={classificationFilters[kind]}
                      onChange={(event) =>
                        setClassificationFilters((current) => ({
                          ...current,
                          [kind]: event.target.value,
                        }))
                      }
                    >
                      <option value="">
                        {tt(
                          `All ${kind}s`,
                          kind === "discipline"
                            ? "Todas las disciplinas"
                            : kind === "service"
                              ? "Todos los servicios"
                              : "Todas las fases",
                        )}
                      </option>
                      {classificationOptions(kind).map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name || option.code || option.id}
                          {option.code && option.name
                            ? ` (${option.code})`
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <button
                  type="button"
                  disabled={!classificationFilterActive}
                  onClick={() =>
                    setClassificationFilters(
                      emptyOperationsClassificationFilters(),
                    )
                  }
                >
                  {tt("Clear filters", "Limpiar filtros")}
                </button>
              </div>
            </section>
            {classificationFilterActive && visibleWorkItems.length === 0 && (
              <div className="jo-empty">
                {tt(
                  "No activated work matches these classifications.",
                  "Ningún trabajo activado coincide con estas clasificaciones.",
                )}
              </div>
            )}
            {visibleWorkItems.map((item: any) => (
              <section className="jo-card" key={item.id}>
                <div className="jo-item-head">
                  <div>
                    <h2>{item.name}</h2>
                    <p>
                      {item.description ||
                        tt(
                          "Activated scope item",
                          "Partida de alcance activada",
                        )}
                    </p>
                  </div>
                  <div>
                    <span className="jo-chip">{money(item.plannedHours)}h</span>
                    {data.capabilities?.cost_value_planner && (
                      <span className="jo-chip">
                        {money(item.plannedBillableValue)}
                      </span>
                    )}
                  </div>
                </div>
                <WorkItemDeliveryWorkflowPanel projectId={projectId} workItemId={item.id} members={data.members ?? []} files={data.files ?? []} api={api} tt={tt} />
                {assignmentsFor(item.id).length > 0 && (
                  <div className="jo-sub">
                    <h4>{tt("Resource plan", "Plan de recursos")}</h4>
                    <div style={{ overflow: "auto" }}>
                      <table className="jo-table">
                        <thead>
                          <tr>
                            <th>{tt("Person", "Persona")}</th>
                            <th>{tt("Role", "Rol")}</th>
                            <th>{tt("Planned", "Planificadas")}</th>
                            <th>{tt("Actual", "Reales")}</th>
                            {data.capabilities?.budget && (
                              <th>{tt("Approved member cost", "Costo aprobado del miembro")}</th>
                            )}
                            {data.capabilities?.cost_value_planner && <th>{tt("Customer rate", "Tarifa al cliente")}</th>}
                            {data.canManage && (
                              <th>{tt("Reassign", "Reasignar")}</th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {assignmentsFor(item.id).map((assignment: any) => (
                            <tr key={assignment.id}>
                              <td>{assignment.personName || "—"}</td>
                              <td>{assignment.role}</td>
                              <td>{money(assignment.plannedHours)}h</td>
                              <td>{money(assignment.actualHours)}h</td>
                              {data.capabilities?.budget && (
                                <td>{money(assignment.internalHourlyRate)}/h<br/><small>{money(assignment.plannedInternalCost)} {tt("planned", "previsto")}</small></td>
                              )}
                              {data.capabilities?.cost_value_planner && <td>{money(assignment.billingHourlyRate)}/h<br/><small>{tt("Preserved on reassignment", "Se conserva al reasignar")}</small></td>}
                              {data.canManage && (
                                <td>
                                  <select
                                    aria-label={tt(
                                      "Reassign resource",
                                      "Reasignar recurso",
                                    )}
                                    value={assignment.userId ?? ""}
                                    onChange={(event) => {
                                      const reason = window.prompt(
                                        tt(
                                          "Reason for reassignment (required)",
                                          "Motivo de reasignación (obligatorio)",
                                        ),
                                      );
                                      if (reason?.trim())
                                        void mutate(
                                          `/projects/${projectId}/operations/assignments/${assignment.id}`,
                                          {
                                            method: "PATCH",
                                            headers: {
                                              "Content-Type":
                                                "application/json",
                                            },
                                            body: JSON.stringify({
                                              expectedVersion:
                                                assignment.version,
                                              userId: Number(
                                                event.target.value,
                                              ),
                                              reason: reason.trim(),
                                            }),
                                          },
                                          tt(
                                            "Resource reassigned with preserved history.",
                                            "Recurso reasignado con historial conservado.",
                                          ),
                                        );
                                    }}
                                  >
                                    {data.members.map((member: any) => (
                                      <option key={member.id} value={member.id}>
                                        {member.fullName || member.email}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                <div className="jo-sub">
                  <h4>
                    <ClipboardCheck size={15} />{" "}
                    {tt("Work packages", "Paquetes de trabajo")}
                  </h4>
                  <p className="jo-muted">
                    {tt(
                      "Group activated tasks into controlled shop-drawing or submittal packages. Progress is calculated from the linked tasks.",
                      "Agrupe tareas activadas en paquetes controlados de planos de taller o submittals. El progreso se calcula desde las tareas vinculadas.",
                    )}
                  </p>
                  {data.canManage && (
                    <form
                      className="jo-package-create"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const form = new FormData(event.currentTarget);
                        void mutate(
                          `/projects/${projectId}/operations/packages`,
                          json({
                            packageId: crypto.randomUUID(),
                            workItemId: item.id,
                            title: form.get("title"),
                            description: form.get("description"),
                            packageType: form.get("packageType"),
                            responsibleUserId:
                              form.get("responsibleUserId") || null,
                            dueDate: form.get("dueDate") || null,
                            taskIds: form.getAll("taskIds").map(String),
                          }),
                          tt(
                            "Work package created.",
                            "Paquete de trabajo creado.",
                          ),
                        );
                      }}
                    >
                      <p className="jo-muted">
                        {tt(
                          "The package code is generated automatically when you save.",
                          "El código del paquete se genera automáticamente al guardar.",
                        )}
                      </p>
                      <div className="jo-grid">
                        <label>
                          {tt("Title", "Título")}
                          <input required name="title" maxLength={160} />
                        </label>
                        <label>
                          {tt("Type", "Tipo")}
                          <select name="packageType">
                            {[
                              "shop_drawing",
                              "submittal",
                              "mixed",
                              "deliverable",
                            ].map((value) => (
                              <option key={value} value={value}>
                                {packageTypeLabel(value)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {tt("Responsible", "Responsable")}
                          <select name="responsibleUserId">
                            <option value="">
                              {tt("Unassigned", "Sin asignar")}
                            </option>
                            {data.members.map((member: any) => (
                              <option key={member.id} value={member.id}>
                                {member.fullName || member.email}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {tt("Due date", "Fecha límite")}
                          <input name="dueDate" type="date" />
                        </label>
                      </div>
                      <label>
                        {tt("Description", "Descripción")}
                        <textarea name="description" maxLength={2000} />
                      </label>
                      <div className="jo-checks">
                        {tasksFor(item.id).map((task: any) => (
                          <label className="jo-check" key={task.id}>
                            <input
                              required={tasksFor(item.id).length === 1}
                              type="checkbox"
                              name="taskIds"
                              value={task.id}
                            />
                            <span>
                              {taskHeadline(task)}
                            </span>
                          </label>
                        ))}
                      </div>
                      <button className="primary" disabled={busy}>
                        <PackagePlus size={15} />{" "}
                        {tt("Create package", "Crear paquete")}
                      </button>
                    </form>
                  )}
                  {filteredPackagesFor(item.id).length === 0 && (
                    <div className="jo-empty">
                      {tt(
                        classificationFilterActive
                          ? "No work packages match these classifications."
                          : "No work packages yet.",
                        classificationFilterActive
                          ? "Ningún paquete coincide con estas clasificaciones."
                          : "Todavía no hay paquetes de trabajo.",
                      )}
                    </div>
                  )}
                  <div className="jo-package-list">
                    {filteredPackagesFor(item.id).map((pkg: any) => {
                      const draft = packageDrafts[pkg.id] ?? pkg;
                      const linked = packageTaskIdsFor(pkg.id);
                      return (
                        <article
                          className={`jo-package${pkg.overdue ? " overdue" : ""}`}
                          key={pkg.id}
                        >
                          <div className="jo-package-head">
                            <div>
                              <span className="jo-chip">{pkg.packageCode}</span>
                              <span className="jo-chip">
                                {packageTypeLabel(pkg.packageType)}
                              </span>
                              {pkg.overdue && (
                                <span className="jo-chip warn">
                                  <AlertTriangle size={12} />{" "}
                                  {tt("Overdue", "Vencido")}
                                </span>
                              )}
                              <h3>{pkg.title}</h3>
                              <div className="jo-classification">
                                {classificationChips(pkg)}
                              </div>
                            </div>
                            <strong>{pkg.progressPercent}%</strong>
                          </div>
                          <div className="jo-progress">
                            <span
                              style={{ width: `${pkg.progressPercent}%` }}
                            />
                          </div>
                          <div className="jo-package-meta">
                            <span>
                              <ClipboardCheck size={13} />{" "}
                              {packageStatusLabel(pkg.status)}
                            </span>
                            <span>
                              <UserRoundCheck size={13} />{" "}
                              {pkg.responsibleName ||
                                tt("Unassigned", "Sin asignar")}
                            </span>
                            <span>
                              <CalendarClock size={13} />{" "}
                              {pkg.dueDate || tt("No due date", "Sin fecha")}
                            </span>
                            <span>
                              {pkg.completedCount}/{pkg.taskCount}{" "}
                              {tt("tasks complete", "tareas completas")}
                            </span>
                            {Number(pkg.blockedCount) > 0 && (
                              <span className="jo-chip warn">
                                {pkg.blockedCount} {tt("blocked", "bloqueadas")}
                              </span>
                            )}
                          </div>
                          {pkg.description && <p>{pkg.description}</p>}
                          <div className="jo-checks">
                            {linked.map((taskId: string) => {
                              const task = tasksFor(item.id).find(
                                (candidate: any) => candidate.id === taskId,
                              );
                              return task ? (
                                <span className="jo-chip" key={taskId}>
                                  {taskHeadline(task)}
                                </span>
                              ) : null;
                            })}
                          </div>
                          {pkg.canControl && (
                            <div className="jo-package-edit">
                              <label>
                                {tt("Package status", "Estado del paquete")}
                                <select
                                  value={draft.status}
                                  onChange={(event) =>
                                    setPackageDrafts((old) => ({
                                      ...old,
                                      [pkg.id]: {
                                        ...draft,
                                        status: event.target.value,
                                      },
                                    }))
                                  }
                                >
                                  {packageStatuses(pkg.status).map((value) => (
                                    <option key={value} value={value}>
                                      {packageStatusLabel(value)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {data.canManage && (
                                <>
                                  <label>
                                    {tt("Responsible", "Responsable")}
                                    <select
                                      value={draft.responsibleUserId ?? ""}
                                      onChange={(event) =>
                                        setPackageDrafts((old) => ({
                                          ...old,
                                          [pkg.id]: {
                                            ...draft,
                                            responsibleUserId:
                                              event.target.value,
                                          },
                                        }))
                                      }
                                    >
                                      <option value="">
                                        {tt("Unassigned", "Sin asignar")}
                                      </option>
                                      {data.members.map((member: any) => (
                                        <option
                                          key={member.id}
                                          value={member.id}
                                        >
                                          {member.fullName || member.email}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label>
                                    {tt("Due date", "Fecha límite")}
                                    <input
                                      type="date"
                                      value={draft.dueDate ?? ""}
                                      onChange={(event) =>
                                        setPackageDrafts((old) => ({
                                          ...old,
                                          [pkg.id]: {
                                            ...draft,
                                            dueDate: event.target.value,
                                          },
                                        }))
                                      }
                                    />
                                  </label>
                                </>
                              )}
                              <button
                                className="primary"
                                disabled={busy}
                                onClick={() =>
                                  void mutate(
                                    `/projects/${projectId}/operations/packages/${pkg.id}`,
                                    {
                                      method: "PATCH",
                                      headers: {
                                        "Content-Type": "application/json",
                                      },
                                      body: JSON.stringify({
                                        expectedVersion: pkg.version,
                                        status: draft.status,
                                        ...(data.canManage
                                          ? {
                                              responsibleUserId:
                                                draft.responsibleUserId
                                                  ? Number(
                                                      draft.responsibleUserId,
                                                    )
                                                  : null,
                                              dueDate: draft.dueDate || null,
                                            }
                                          : {}),
                                      }),
                                    },
                                    tt(
                                      "Work package updated.",
                                      "Paquete de trabajo actualizado.",
                                    ),
                                  )
                                }
                              >
                                <Save size={14} />{" "}
                                {tt("Save package", "Guardar paquete")}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </div>
                {filteredTasksFor(item.id).map((task: any) => {
                  const draft = drafts[task.id] ?? task;
                  const costBinding = taskCostBinding(task, data.assignments ?? [], data.members ?? []);
                  const linkedPackages = (data.packageTasks ?? []).filter((link: any) => link.taskId === task.id).map((link: any) => (data.packages ?? []).find((candidate: any) => candidate.id === link.packageId)).filter(Boolean);
                  const nextAction = nextTaskAction(task, linkedPackages, Number(user?.id), data.canManage === true);
                  const taskHours = operationalHourMetrics(task.plannedHours, task.actualHours, task.progressPercent);
                  return (
                    <article className="jo-task" key={task.id} id={`jo-task-${task.id}`} tabIndex={-1}>
                      <div className="jo-task-head">
                        <div>
                          <h3>
                            {taskHeadline(task)}
                          </h3>
                          <p className="jo-muted">{language === "es" ? task.nameEs : task.nameEn}</p>
                          <p className="jo-muted">
                            {costBinding.assignment
                              ? tt(`Costed resource: ${costBinding.assignment.personName || "assigned member"}${data.capabilities?.budget ? ` · ${money(costBinding.assignment.internalHourlyRate)}/h internal` : ""}. Customer APU rate remains separate.`, `Recurso valorizado: ${costBinding.assignment.personName || "miembro asignado"}${data.capabilities?.budget ? ` · ${money(costBinding.assignment.internalHourlyRate)}/h interno` : ""}. La tarifa APU del cliente permanece separada.`)
                              : costBinding.operationalOnly
                                ? tt("Operational assignee only. Bind a priced resource when staffing is confirmed; the customer APU rate will not change.", "Solo responsable operativo. Vincule un recurso valorizado cuando se confirme el personal; la tarifa APU del cliente no cambiará.")
                                : tt("Assignment may remain pending until staffing is known.", "La asignación puede quedar pendiente hasta conocer el personal.")}
                          </p>
                          <p className={nextAction.eligible ? "jo-ok" : "jo-permission"}>
                            <strong>{tt("Next actor", "Próximo actor")}:</strong> {tt(nextAction.actor, nextAction.actor === "Independent reviewer" ? "Revisor independiente" : nextAction.actor === "Project leader" ? "Líder del proyecto" : nextAction.actor === "Assigned member" ? "Miembro asignado" : "Responsable o líder del proyecto")} · {nextAction.eligible ? tt("You can act here", "Puede actuar aquí") : tt("This action is gated by the current assignment or review role", "Esta acción depende de la asignación o rol de revisión actual")}
                          </p>
                          <p className="jo-muted">{tt("Hours", "Horas")}: {money(taskHours.planned)} {tt("planned", "planificadas")} · {money(taskHours.actual)} {tt("recorded", "registradas")} · {money(taskHours.unused)} {tt("unused", "sin usar")} · {taskHours.estimatedRemaining == null ? "—" : money(taskHours.estimatedRemaining)} {tt("estimated remaining", "restantes estimadas")}</p>
                          {data.canManage && !costBinding.assignment && task.assigneeUserId && data.internalCostGovernance?.activePolicy && (data.internalCostGovernance.memberProfiles ?? []).some((profile:any)=>Number(profile.userId)===Number(task.assigneeUserId) && profile.status==="approved") && <form className="jo-form" onSubmit={(event)=>{event.preventDefault();const form=new FormData(event.currentTarget);const demand=(data.resourceDemands ?? []).find((row:any)=>row.id===form.get("demandId"));if(!demand)return;void mutate(`/projects/${projectId}/operations/priced-assignments`,json({assignmentId:crypto.randomUUID(),demandId:demand.id,taskId:task.id,expectedTaskVersion:task.version,userId:Number(task.assigneeUserId),plannedHours:form.get("plannedHours"),entryId:(data.timeEntries ?? []).find((entry:any)=>entry.taskId===task.id && Number(entry.userId)===Number(task.assigneeUserId) && !entry.assignmentId)?.id ?? null}),tt("Priced staffing assigned and existing time bound without submission.","Personal valorizado asignado y tiempo existente vinculado sin envío."));}}>
                            <h4>{tt("Bind governed priced staffing", "Vincular personal valorizado controlado")}</h4><p className="jo-muted">{tt("The approved member rate is resolved by the server. Customer/APU pricing is preserved, and existing time remains unsubmitted.","El servidor resuelve la tarifa aprobada del miembro. Se conserva el precio al cliente/APU y el tiempo existente permanece sin enviar.")}</p><div className="jo-grid"><label>{tt("Activated demand", "Demanda activada")}<select name="demandId" required>{(data.resourceDemands ?? []).filter((row:any)=>row.scopeItemId===item.stableScopeItemId).map((row:any)=><option key={row.id} value={row.id}>{row.role} · {row.locationLabel || "—"}</option>)}</select></label><label>{tt("Priced hours", "Horas valorizadas")}<input name="plannedHours" type="number" min="0.01" max={Number(task.plannedHours)} step="0.01" required defaultValue={Number(task.plannedHours)}/></label></div><button className="primary" disabled={busy} type="submit">{tt("Create priced assignment and bind time", "Crear asignación valorizada y vincular tiempo")}</button>
                          </form>}
                          <div className="jo-actions" aria-label={tt("Create and link canonical document", "Crear y vincular documento canónico")}>
                            <Link href={canonicalDocumentLauncher(projectId, task.id, "rfi")}>{tt("Create RFI", "Crear RFI")}</Link>
                            <Link href={canonicalDocumentLauncher(projectId, task.id, "file_revision")}>{tt("Upload file", "Cargar archivo")}</Link>
                            <Link href={canonicalDocumentLauncher(projectId, task.id, "transmittal")}>{tt("Issue transmittal", "Emitir transmisión")}</Link>
                            <span className="jo-muted">{tt("Cancel returns without changing this task.", "Cancelar regresa sin cambiar esta tarea.")}</span>
                          </div>
                          <span className="jo-muted">
                            {statusLabel(task.status)} ·{" "}
                            {money(task.actualHours)} /{" "}
                            {money(task.plannedHours)}h ·{" "}
                            {task.deliverableCount} {tt("files", "archivos")}
                          </span>
                          <div className="jo-classification">
                            {classificationChips(task)}
                          </div>
                        </div>
                        <strong>{task.progressPercent}%</strong>
                      </div>
                      <div className="jo-progress">
                        <span style={{ width: `${task.progressPercent}%` }} />
                      </div>
                      <div className="jo-grid" style={{ marginTop: 10 }}>
                        <label>
                          {tt("Status", "Estado")}
                          <select
                            disabled={!task.canControl}
                            value={draft.status}
                            onChange={(e) =>
                              setDrafts((old) => ({
                                ...old,
                                [task.id]: { ...draft, status: e.target.value },
                              }))
                            }
                          >
                            {[
                              "not_started",
                              "in_progress",
                              "blocked",
                              "complete",
                              "cancelled",
                            ].map((value) => (
                              <option key={value} value={value}>
                                {statusLabel(value)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {tt("Progress", "Progreso")}
                          <input
                            disabled={!task.canControl}
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            value={draft.progressPercent}
                            onChange={(e) =>
                              setDrafts((old) => ({
                                ...old,
                                [task.id]: {
                                  ...draft,
                                  progressPercent: Number(e.target.value),
                                },
                              }))
                            }
                          />
                        </label>
                        <label>
                          {tt("Assignee", "Responsable")}
                          <select
                            disabled={!data.canManage}
                            value={draft.assigneeUserId ?? ""}
                            onChange={(e) =>
                              setDrafts((old) => ({
                                ...old,
                                [task.id]: {
                                  ...draft,
                                  assigneeUserId: e.target.value,
                                },
                              }))
                            }
                          >
                            <option value="">
                              {tt("Unassigned", "Sin asignar")}
                            </option>
                            {data.members.map((member: any) => (
                              <option key={member.id} value={member.id}>
                                {member.fullName || member.email}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {tt("Start date", "Fecha inicial")}
                          <input disabled={!data.canManage} type="date" value={draft.startDate ?? ""} onChange={(e) => setDrafts((old) => ({ ...old, [task.id]: { ...draft, startDate: e.target.value } }))} />
                        </label>
                        <label>
                          {tt("Due date", "Fecha límite")}
                          <input disabled={!data.canManage} type="date" value={draft.dueDate ?? ""} onChange={(e) => setDrafts((old) => ({ ...old, [task.id]: { ...draft, dueDate: e.target.value } }))} />
                        </label>
                        <label>
                          {tt("Predecessors", "Predecesoras")}
                          <select disabled={!data.canManage} multiple value={draft.predecessorTaskIds ?? []} onChange={(e) => setDrafts((old) => ({ ...old, [task.id]: { ...draft, predecessorTaskIds: Array.from(e.target.selectedOptions, (option) => option.value) } }))}>
                            {(data.tasks ?? []).filter((candidate: any) => candidate.id !== task.id).map((candidate: any) => <option key={candidate.id} value={candidate.id}>{language === "es" ? candidate.nameEs : candidate.nameEn}</option>)}
                          </select>
                        </label>
                        <div className="jo-actions">
                          <button
                            className="primary"
                            disabled={busy || !task.canControl}
                            onClick={() =>
                              void mutate(
                                `/projects/${projectId}/operations/tasks/${task.id}`,
                                {
                                  method: "PATCH",
                                  headers: {
                                    "Content-Type": "application/json",
                                  },
                                  body: JSON.stringify({
                                    expectedVersion: task.version,
                                    status: draft.status,
                                    progressPercent: draft.progressPercent,
                                    assigneeUserId: draft.assigneeUserId
                                      ? Number(draft.assigneeUserId)
                                      : null,
                                    startDate: draft.startDate || null,
                                    dueDate: draft.dueDate || null,
                                    predecessorTaskIds: draft.predecessorTaskIds ?? [],
                                  }),
                                },
                                tt("Task updated.", "Tarea actualizada."),
                              )
                            }
                          >
                            <Save size={14} />
                            {tt("Save task", "Guardar tarea")}
                          </button>
                        </div>
                      </div>
                      <div className="jo-forms">
                        <form
                          className="jo-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const form = new FormData(event.currentTarget);
                            void mutate(
                              `/projects/${projectId}/operations/time`,
                              json({
                                entryId: crypto.randomUUID(),
                                taskId: task.id,
                                assignmentId: form.get("assignmentId") || null,
                                workDate: form.get("workDate"),
                                hours: form.get("hours"),
                                note: form.get("note"),
                              }),
                              tt(
                                "Actual hours recorded.",
                                "Horas reales registradas.",
                              ),
                            );
                          }}
                        >
                          <h4>
                            <Clock3 size={15} />{" "}
                            {tt(
                              "Record actual hours",
                              "Registrar horas reales",
                            )}
                          </h4>
                          <div className="jo-grid">
                            <label>
                              {tt("Assignment", "Asignación")}
                              <select
                                disabled={!task.canControl}
                                name="assignmentId"
                                required={taskAssignments(task.id).length > 0}
                                defaultValue={taskAssignments(task.id).length === 1 ? taskAssignments(task.id)[0].id : ""}
                              >
                                <option value="">
                                  {tt(
                                    taskAssignments(task.id).length > 1 ? "Select a priced assignment" : "Task assignee (unpriced)",
                                    taskAssignments(task.id).length > 1 ? "Seleccione una asignación valorizada" : "Responsable de la tarea (sin tarifa)",
                                  )}
                                </option>
                                {taskAssignments(task.id).map((a: any) => (
                                  <option key={a.id} value={a.id}>
                                    {a.personName}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              {tt("Date", "Fecha")}
                              <input
                                disabled={!task.canControl}
                                required
                                name="workDate"
                                type="date"
                                defaultValue={today()}
                              />
                            </label>
                            <label>
                              {tt("Hours", "Horas")}
                              <input
                                disabled={!task.canControl}
                                required
                                name="hours"
                                type="number"
                                min="0.01"
                                max="24"
                                step="0.01"
                              />
                            </label>
                          </div>
                          <label>
                            {tt("Work note", "Nota del trabajo")}
                            <textarea
                              disabled={!task.canControl}
                              name="note"
                              maxLength={500}
                            />
                          </label>
                          <button
                            className="primary"
                            disabled={busy || !task.canControl}
                          >
                            {tt("Add time", "Agregar horas")}
                          </button>
                        </form>
                        <form
                          className="jo-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const form = new FormData(event.currentTarget);
                            void mutate(
                              `/projects/${projectId}/operations/deliverables`,
                              json({
                                linkId: crypto.randomUUID(),
                                taskId: task.id,
                                fileId: Number(form.get("fileId")),
                                deliverableType: form.get("deliverableType"),
                                note: form.get("note"),
                              }),
                              tt(
                                "Project file linked.",
                                "Archivo del proyecto vinculado.",
                              ),
                            );
                          }}
                        >
                          <h4>
                            <FileCheck2 size={15} />{" "}
                            {tt("Connect deliverable", "Conectar entregable")}
                          </h4>
                          {data.files.length === 0 && <p role="status">
                            {tt("No active project file is available. Open Files, upload or restore the intended revision, then return here to connect it.", "No hay un archivo activo del proyecto. Abra Archivos, cargue o restaure la revisión prevista y luego vuelva aquí para conectarla.")}
                          </p>}
                          <div className="jo-grid">
                            <label>
                              {tt("Project file", "Archivo del proyecto")}
                              <select
                                disabled={!task.canControl}
                                required
                                name="fileId"
                              >
                                <option value="">
                                  {tt("Choose file", "Seleccione un archivo")}
                                </option>
                                {data.files.map((file: any) => (
                                  <option key={file.id} value={file.id}>
                                    {file.fileName}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              {tt("Type", "Tipo")}
                              <select
                                disabled={!task.canControl}
                                name="deliverableType"
                              >
                                {[
                                  "shop_drawing",
                                  "submittal",
                                  "deliverable",
                                  "supporting",
                                ].map((value) => (
                                  <option key={value} value={value}>
                                    {deliverableLabel(value)}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <label>
                            {tt("Link note", "Nota del vínculo")}
                            <textarea
                              disabled={!task.canControl}
                              name="note"
                              maxLength={500}
                            />
                          </label>
                          <button
                            className="primary"
                            disabled={busy || !task.canControl || data.files.length === 0}
                          >
                            {tt("Link file", "Vincular archivo")}
                          </button>
                          {taskDeliverables(task.id).map((link: any) => (
                            <div className="jo-file" key={link.id}>
                              <span>
                                <UserRoundCheck size={13} /> {link.fileName} ·{" "}
                                {deliverableLabel(link.deliverableType)}
                              </span>
                              {link.canRemove && (
                                <button
                                  type="button"
                                  className="danger"
                                  aria-label={tt(
                                    "Remove link",
                                    "Eliminar vínculo",
                                  )}
                                  onClick={() =>
                                    void mutate(
                                      `/projects/${projectId}/operations/deliverables/${link.id}`,
                                      { method: "DELETE" },
                                      tt("Link removed.", "Vínculo eliminado."),
                                    )
                                  }
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          ))}
                        </form>
                      </div>
                    </article>
                  );
                })}
              </section>
            ))}
          </>
        )}
      </main>
    </FinancialProjectShell>
  );
}
