import { MeetingDocumentImport } from "./meetings/MeetingDocumentImport";
import { sameMeetingDraftPayload } from "./meetings/meeting-draft-contract";
import { MeetingCurrentViewExports } from "./meetings/MeetingCurrentViewExports";
import { MeetingActionCreate } from "./meetings/MeetingActionCreate";
import { useProjectCompanyChoices } from "@/hooks/use-project-company-choices";
import { useState, useEffect, useRef, Fragment } from "react";
import { useI18n } from "@/lib/i18n";
import { useConfig } from "@/lib/config-context";
import { useAuthStore } from "@/store/auth";
import { useListMembers } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2, Search, ExternalLink, RefreshCw, X } from "lucide-react";
import { DeleteConfirmModal } from "@/components/DeleteConfirmModal";
import { downloadAuthenticatedPdf, PrintPdfButton } from "@/components/PrintPdfButton";
import { ReportsReturnBanner } from "@/components/layout/ReportsReturnBanner";
import { isDebug } from "@/lib/debug";
import { MeetingClashesPanel } from "./MeetingClashesPanel";
import {
  loadMeetingWorkspace,
  loadProjectMeetingDirectory,
  updateMeetingActionItem,
} from "./meetings/meeting-data";
import {
  useMeetingAgendaState,
  useMeetingDraftMachine,
} from "./meetings/meeting-editor-state";
import {
  MeetingActionItemsTable,
  type MeetingActionItem,
} from "./meetings/MeetingActionItemsTable";
import { MeetingParticipantField } from "./meetings/MeetingParticipantField";
import { MeetingAttendeePasteReview } from "./meetings/MeetingAttendeePasteReview";
import {
  ClipboardList,
  CheckCircle2,
  Calendar,
  MapPin,
  Users,
  Sparkles,
  Plus,
  Download,
  ChevronDown,
  ChevronUp,
  UserPlus,
} from "lucide-react";

const API = "/api/v1";
const reportMeetingWorkflowFailure = (code: "MEETING_DIRECTORY_LOAD_FAILED" | "MEETING_DIRECTORY_REFRESH_FAILED") =>
  console.error(JSON.stringify({ event: "bimlog_workflow_failure", code }));

interface Meeting {
  id: number;
  title: string;
  meetingDate: string;
  location?: string;
  notes?: string;
  aiSummary?: string;
  attendeeCount: number;
  openActionItems: number;
  actionItemCount: number;
  lifecycleStatus: string;
  createdAt: string;
  linkedRfis?: LinkedRfi[];
  legacyRfis?: RFIRow[];
  linkedSubmittals?: LinkedSubmittal[];
  legacyDeliverables?: LegacyDeliverableRow[];
  linkedLensViewpoints?: LinkedLensViewpoint[];
  linkedClashes?: LinkedClash[];
  legacyViewpoints?: LegacyViewpointRow[];
  legacyAgendaItems?: string[];
  scheduleBuckets?: MeetingScheduleBucket[];
  updatedAt?: string;
}

interface MeetingPublication {
  id: number;
  kind: "agenda" | "minutes";
  version: number;
  snapshotSha256: string;
  publishedById: number;
  publishedAt: string;
}

interface Attendee {
  id?: number;
  companyId?: number | null;
  directoryEntryId?: number | null;
  trade: string;
  company: string;
  fullName: string;
  role: string;
  email: string;
  phone: string;
}

interface ProjectDirectoryEntry {
  id: number;
  fullName: string;
  email: string;
  companyId?: number | null;
  companyName?: string | null;
  role: string;
  notes?: string | null;
}

interface CanonicalCompany {
  id: number;
  name: string;
  website?: string | null;
  address?: string | null;
  phone?: string | null;
  industry?: string | null;
  companyType?: string | null;
  profileDescription?: string | null;
}

interface RFIRow {
  rfiNumber: string;
  description: string;
  status: string;
  responsible: string;
}

interface LinkedRfi {
  id?: number;
  rfiId: number;
  rfiNumber: string;
  title: string;
  description?: string | null;
  status: string;
  responsible?: string | null;
  currentStatus?: string | null;
  currentResponsible?: string | null;
  assignedToId?: number | null;
  currentUpdatedAt?: string | null;
}

interface RfiCandidate {
  id: number;
  number: string;
  title: string;
  description?: string | null;
  status: string;
  responsible?: string | null;
  alreadyAdded: boolean;
}

type DisciplineBucket =
  | "plumbing"
  | "hvac"
  | "fireProtection"
  | "electrical"
  | "other"
  | null;

interface LinkedSubmittal {
  id?: number;
  submittalId: number;
  number: string;
  title: string;
  description?: string | null;
  floor?: string | null;
  discipline?: string | null;
  disciplineBucket: DisciplineBucket;
  status: string;
  responsible?: string | null;
  deadline?: string | null;
}

interface SubmittalCandidate extends Omit<LinkedSubmittal, "submittalId"> {
  id: number;
  alreadyAdded: boolean;
}

interface LinkedLensViewpoint {
  id?: number;
  lensViewpointId: number;
  viewpointId: string;
  displayId?: string | null;
  code: string;
  navisworksGuid?: string | null;
  bimlogPhysicalId?: string | null;
  sourcePhysicalId?: string | null;
  sourceDisplayLabel?: string | null;
  issueGroupId?: string | null;
  note?: string | null;
  floor?: string | null;
  trade?: string | null;
  responsible?: string | null;
  status: string;
  lifecycleStatus: string;
  revisionNumber: number;
  capturedAt?: string | null;
}

interface LensViewpointCandidate extends Omit<
  LinkedLensViewpoint,
  "lensViewpointId"
> {
  id: number;
  alreadyAdded: boolean;
}

interface LegacyDeliverableRow {
  raw: string;
}
interface LegacyViewpointRow {
  raw: string;
}

interface MeetingScheduleBucket {
  id: number;
  bucketId: number;
  bucketName: string;
  openPath: string;
  deadline?: string | null;
  responsible?: string | null;
  updatedAt: string;
  summary?: {
    selected?: number;
    created?: number;
    linked?: number;
    updated?: number;
    skipped?: number;
    conflicts?: number;
  };
  tasks?: {
    milestoneId: number;
    number: string;
    title: string;
    openTaskPath: string;
  }[];
}

interface SchedulePreview {
  summary: {
    selected: number;
    create: number;
    link: number;
    update: number;
    skipped: number;
    conflicts: number;
  };
}

type BucketOption = { id: number; name: string; bucketType: string };

interface LinkedClash {
  id: number;
  clashId: number;
  clashReportId: number;
  number?: string | null;
  description?: string | null;
  floor?: string | null;
  discipline?: string | null;
  responsible?: string | null;
  group?: string | null;
  status: string;
  deadline?: string | null;
  meetingNotes?: string | null;
  linkState: "active" | "removed_by_user" | "source_closed_or_excluded";
}

interface ClashSyncSummary {
  reviewed: number;
  added: number;
  updated: number;
  unchanged: number;
  sourceExcluded: number;
  userExcluded: number;
  failures: number;
  open: number;
  followUp: number;
}

interface DeliverableRow {
  floor: string;
  description: string;
  plumbing: string;
  hvac: string;
  fireProt: string;
  electrical: string;
  other: string;
  coordinator: string;
  deadline: string;
}

interface ViewpointRow {
  floor: string;
  responsible: string;
  holdUps: string;
  viewpoint: string;
  description: string;
  deadline: string;
}

type ActionItem = MeetingActionItem;

const CELL_STYLE = {
  border: "1px solid #E5E7EB",
  padding: "6px 8px",
  fontSize: 12,
  verticalAlign: "middle" as const,
};
const TH_STYLE = {
  ...CELL_STYLE,
  background: "#1E3A5F",
  color: "white",
  fontWeight: 700,
  fontSize: 11,
  textTransform: "uppercase" as const,
};

const humanLabel = (value?: string | null) =>
  value
    ? value
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (character) => character.toUpperCase())
    : "?";

export function MeetingsTab({
  projectId,
  canWrite,
}: {
  projectId: number;
  canWrite: boolean;
}) {
  const { lang } = useI18n();
  const { getOptions, getLabel } = useConfig();
  const { token } = useAuthStore();
  const t = (en: string, es: string) => (lang === "es" ? es : en);
  const configuredStateLabel = (category: string, value: string) => {
    const configured = getLabel(category, value);
    return configured === value ? humanLabel(value) : configured;
  };
  const statusLabel = (status: string) => {
    const labels: Record<string, string> = {
      open: t("Open", "Abierta"),
      completed: t("Completed", "Completada"),
      closed: t("Closed", "Cerrada"),
      pending: t("Pending", "Pendiente"),
      in_progress: t("In Progress", "En progreso"),
      overdue: t("Overdue", "Vencida"),
    };
    return labels[status] ?? humanLabel(status);
  };
  const rfiStatusOptions = [
    ...new Map(getOptions("rfi_status").map((option) => [option.value, option]))
      .values(),
  ];
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  const queryClient = useQueryClient();
  const projectCompanies = useProjectCompanyChoices(projectId);
  const { data: members } = useListMembers(projectId);
  const memberList = members ?? [];
  const [directoryEntries, setDirectoryEntries] = useState<
    ProjectDirectoryEntry[]
  >([]);
  const normalizeCompany = (value: string) =>
    value.trim().replace(/\s+/g, " ");
  const companyKey = (value: string) => normalizeCompany(value).toLowerCase();
  const noteValue = (notes: string | null | undefined, label: string) => {
    const match = String(notes || "").match(new RegExp(`${label}:\\s*([^|]+)`, "i"));
    return match?.[1]?.trim() || "";
  };
  const companyMap = new Map<string, string>();
  for (const company of projectCompanies.companies) companyMap.set(companyKey(company), company);
  const companyIdByName = new Map<string, number>();
  for (const company of memberList
    .map((m) => m.userCompanyName)
    .filter(Boolean) as string[]) {
    const normalized = normalizeCompany(company);
    if (normalized) companyMap.set(companyKey(normalized), normalized);
  }
  for (const member of memberList) {
    const normalized = normalizeCompany(member.userCompanyName || "");
    const memberCompanyId = Number((member as { userCompanyId?: number | null }).userCompanyId);
    if (normalized && Number.isInteger(memberCompanyId) && memberCompanyId > 0)
      companyIdByName.set(companyKey(normalized), memberCompanyId);
  }
  for (const company of directoryEntries
    .map((entry) => entry.companyName)
    .filter(Boolean) as string[]) {
    const normalized = normalizeCompany(company);
    if (normalized && !companyMap.has(companyKey(normalized)))
      companyMap.set(companyKey(normalized), normalized);
  }
  for (const entry of directoryEntries) {
    const normalized = normalizeCompany(entry.companyName || "");
    if (normalized && entry.companyId)
      companyIdByName.set(companyKey(normalized), entry.companyId);
  }
  const uniqueCompanies = [...companyMap.values()].sort((a, b) =>
    a.localeCompare(b),
  );
  const companyPeople = (company: string) => {
    const key = companyKey(company);
    const memberContacts = memberList.filter(
      (m) => companyKey(m.userCompanyName || "") === key,
    );
    const directoryContacts = directoryEntries
      .filter((entry) => companyKey(entry.companyName || "") === key)
      .map((entry) => ({
        id: `directory-${entry.id}`,
        directoryEntryId: entry.id,
        projectId,
        userId: 0,
        userFullName: entry.fullName,
        userEmail: entry.email,
        userCompanyName: entry.companyName || "",
        role: entry.role,
        phone: noteValue(entry.notes, "Phone"),
        trade: noteValue(entry.notes, "Trade"),
        joinedAt: "",
      }));
    return [...memberContacts, ...directoryContacts];
  };

  const [addCompanyIndex, setAddCompanyIndex] = useState<number | null>(null);
  const [addingCompanyIndex, setAddingCompanyIndex] = useState<number | null>(
    null,
  );
  const [companyAddErrors, setCompanyAddErrors] = useState<
    Record<number, string>
  >({});
  const [contactSaving, setContactSaving] = useState<Record<number, boolean>>(
    {},
  );
  const [contactErrors, setContactErrors] = useState<Record<number, string>>(
    {},
  );
  const [newCompanyName, setNewCompanyName] = useState("");
  const [newCompanyEmail, setNewCompanyEmail] = useState("");
  const [newCompanyPhone, setNewCompanyPhone] = useState("");
  const [newCompanyAddress, setNewCompanyAddress] = useState("");
  const [newCompanyWebsite, setNewCompanyWebsite] = useState("");
  const [newCompanyIndustry, setNewCompanyIndustry] = useState("");
  const [newCompanyType, setNewCompanyType] = useState("");
  const [newCompanyNotes, setNewCompanyNotes] = useState("");
  const [newContactPerson, setNewContactPerson] = useState("");
  const [freeTextPersons, setFreeTextPersons] = useState<number[]>([]);

  const resetAddCompanyForm = () => {
    setNewCompanyName("");
    setNewCompanyEmail("");
    setNewCompanyPhone("");
    setNewCompanyAddress("");
    setNewCompanyWebsite("");
    setNewCompanyIndustry("");
    setNewCompanyType("");
    setNewCompanyNotes("");
    setNewContactPerson("");
    setAddCompanyIndex(null);
  };

  const loadDirectoryEntries = async () => {
    if (!token) return;
    const entries = await loadProjectMeetingDirectory<ProjectDirectoryEntry>({
      projectId,
      token,
    });
    if (entries) setDirectoryEntries(entries);
  };

  const handleAddCompany = async (index: number) => {
    const companyName = normalizeCompany(newCompanyName);
    if (!companyName) {
      setCompanyAddErrors((prev) => ({
        ...prev,
        [index]: t("Company name is required.", "El nombre de la empresa es obligatorio."),
      }));
      return;
    }
    setCompanyAddErrors((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    setAddingCompanyIndex(index);
    let res: Response;
    try {
      res = await fetch(`/api/v1/projects/${projectId}/directory/companies`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          company_name: companyName,
          website: newCompanyWebsite,
          address: newCompanyAddress,
          phone: newCompanyPhone,
          industry: newCompanyIndustry,
          company_type: newCompanyType,
          profile_description: newCompanyNotes,
          primary_contact_name: newContactPerson,
          primary_contact_email: newCompanyEmail,
          primary_contact_phone: newCompanyPhone,
          notes: newCompanyNotes,
        }),
      });
    } catch (err) {
      setCompanyAddErrors((prev) => ({
        ...prev,
        [index]: t(
          "Company could not be saved. Check your connection and try again.",
          "No se pudo guardar la empresa. Verifique su conexión e intente de nuevo.",
        ),
      }));
      setAddingCompanyIndex(null);
      return;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setCompanyAddErrors((prev) => ({
        ...prev,
        [index]: t(
          body.error === "company_name_required"
            ? "Company name is required."
            : "Company could not be saved to the project directory.",
          body.error === "company_name_required"
            ? "El nombre de la empresa es obligatorio."
            : "No se pudo guardar la empresa en el directorio del proyecto.",
        ),
      }));
      setAddingCompanyIndex(null);
      return;
    }
    const createdCompany = (await res.json()) as CanonicalCompany & {
      directoryEntry?: ProjectDirectoryEntry;
      reused?: boolean;
    };
    const entry =
      createdCompany.directoryEntry ||
      ({
        id: 0,
        fullName: newContactPerson || createdCompany.name || companyName,
        email: newCompanyEmail,
        companyId: createdCompany.id,
        companyName: createdCompany.name || companyName,
        role: "External Company",
      } satisfies ProjectDirectoryEntry);
    await queryClient.invalidateQueries({
      queryKey: [`/api/v1/projects/${projectId}/members`],
    });
    setDirectoryEntries((prev) => {
      const rest = prev.filter((item) => item.id !== entry.id);
      return [...rest, entry];
    });
    await loadDirectoryEntries().catch(() => {
      reportMeetingWorkflowFailure("MEETING_DIRECTORY_REFRESH_FAILED");
      setCompanyAddErrors((prev) => ({
        ...prev,
        [index]: t(
          "The company was saved, but the directory could not be refreshed. Reload the page before adding another contact.",
          "La empresa se guardó, pero no se pudo actualizar el directorio. Recargue la página antes de agregar otro contacto.",
        ),
      }));
    });
    setAttendees((prev) => {
      const arr = [...prev];
      arr[index] = {
        ...arr[index],
        company: entry.companyName || companyName,
        companyId: entry.companyId || createdCompany.id,
        directoryEntryId: entry.id || null,
      };
      return arr;
    });
    setAddingCompanyIndex(null);
    resetAddCompanyForm();
  };

  const saveAttendeeContact = async (index: number) => {
    const attendee = attendees[index];
    if (!attendee?.fullName.trim() || !attendee.companyId) {
      setContactErrors((prev) => ({
        ...prev,
        [index]: t(
          "Select a company and enter a name before saving this contact.",
          "Seleccione una empresa e ingrese un nombre antes de guardar este contacto.",
        ),
      }));
      return;
    }
    setContactSaving((prev) => ({ ...prev, [index]: true }));
    setContactErrors((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    try {
      const response = await fetch(
        `${API}/projects/${projectId}/directory/contacts`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            full_name: attendee.fullName,
            company_id: attendee.companyId,
            company_name: attendee.company,
            role: attendee.role,
            trade: attendee.trade,
            email: attendee.email,
            phone: attendee.phone,
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "contact_save_failed");
      }
      const entry = (await response.json()) as ProjectDirectoryEntry;
      setDirectoryEntries((prev) => {
        const rest = prev.filter((item) => item.id !== entry.id);
        return [...rest, entry];
      });
      setAttendees((prev) => {
        const next = [...prev];
        next[index] = { ...next[index], directoryEntryId: entry.id };
        return next;
      });
      setFreeTextPersons((prev) => prev.filter((item) => item !== index));
    } catch (err) {
      setContactErrors((prev) => ({
        ...prev,
        [index]:
          err instanceof Error
            ? err.message
            : t("Could not save this contact.", "No se pudo guardar este contacto."),
      }));
    } finally {
      setContactSaving((prev) => ({ ...prev, [index]: false }));
    }
  };

  const [view, setView] = useState<"list" | "new" | "detail" | "actions">(
    "list",
  );
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: number;
    label: string;
  } | null>(null);
  const [actionItems, setActionItems] = useState<ActionItem[]>([]);
  const [actionSaving, setActionSaving] = useState(false);
  const [publicationSaving, setPublicationSaving] = useState<number | null>(null);
  const [publicationHistory, setPublicationHistory] = useState<Record<number, MeetingPublication[] | undefined>>({});
  const [publicationHistoryError, setPublicationHistoryError] = useState<Record<number, string>>({});
  const actionSaveLock = useRef(false);
  const summaryRequestLock = useRef(false);
  const summaryRequestEpoch = useRef(0);
  const meetingScope = useRef(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const createIdempotencyKeyRef = useRef(`meeting-${crypto.randomUUID()}`);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [expandedSections, setExpandedSections] = useState<
    Record<string, boolean>
  >({
    agenda: true,
    attendees: true,
    rfis: true,
    deliverables: true,
    viewpoints: true,
  });

  const [meetingNumber, setMeetingNumber] = useState("");
  const [title, setTitle] = useState("");
  const [meetingDate, setMeetingDate] = useState("");
  const [meetingTime, setMeetingTime] = useState("10:00");
  const [location, setLocation] = useState("");
  const [agendaItems, setAgendaItems] = useMeetingAgendaState();
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  // Manual rows remain only for imported legacy text; canonical selections
  // persist through meeting_rfi_links.
  const [rfis, setRfis] = useState<RFIRow[]>([]);
  const [selectedRfis, setSelectedRfis] = useState<LinkedRfi[]>([]);
  const [selectorMeetingId, setSelectorMeetingId] = useState<
    number | null | undefined
  >(undefined);
  const [selectorQuery, setSelectorQuery] = useState("");
  const [selectorCandidates, setSelectorCandidates] = useState<RfiCandidate[]>(
    [],
  );
  const [selectorCandidateCache, setSelectorCandidateCache] = useState<
    Map<number, RfiCandidate>
  >(new Map());
  const [selectorSelectedIds, setSelectorSelectedIds] = useState<Set<number>>(
    new Set(),
  );
  const [selectorLoading, setSelectorLoading] = useState(false);
  const [selectorError, setSelectorError] = useState("");
  const [selectorSaving, setSelectorSaving] = useState(false);
  const [rfiControlSaving, setRfiControlSaving] = useState<
    Record<number, string>
  >({});
  const [rfiControlErrors, setRfiControlErrors] = useState<
    Record<number, string>
  >({});
  const [selectedSubmittals, setSelectedSubmittals] = useState<
    LinkedSubmittal[]
  >([]);
  const [submittalSelectorMeetingId, setSubmittalSelectorMeetingId] = useState<
    number | null | undefined
  >(undefined);
  const [submittalQuery, setSubmittalQuery] = useState("");
  const [submittalFloor, setSubmittalFloor] = useState("");
  const [submittalDiscipline, setSubmittalDiscipline] = useState("");
  const [submittalStatus, setSubmittalStatus] = useState("");
  const [submittalResponsible, setSubmittalResponsible] = useState("");
  const [submittalCandidates, setSubmittalCandidates] = useState<
    SubmittalCandidate[]
  >([]);
  const [submittalCandidateCache, setSubmittalCandidateCache] = useState<
    Map<number, SubmittalCandidate>
  >(new Map());
  const [submittalSelectedIds, setSubmittalSelectedIds] = useState<Set<number>>(
    new Set(),
  );
  const [submittalLoading, setSubmittalLoading] = useState(false);
  const [submittalError, setSubmittalError] = useState("");
  const [submittalSaving, setSubmittalSaving] = useState(false);
  const [selectedLensViewpoints, setSelectedLensViewpoints] = useState<
    LinkedLensViewpoint[]
  >([]);
  const [lensSelectorMeetingId, setLensSelectorMeetingId] = useState<
    number | null | undefined
  >(undefined);
  const [lensQuery, setLensQuery] = useState("");
  const [lensCandidates, setLensCandidates] = useState<
    LensViewpointCandidate[]
  >([]);
  const [lensCandidateCache, setLensCandidateCache] = useState<
    Map<number, LensViewpointCandidate>
  >(new Map());
  const [lensSelectedIds, setLensSelectedIds] = useState<Set<number>>(
    new Set(),
  );
  const [lensLoading, setLensLoading] = useState(false);
  const [lensError, setLensError] = useState("");
  const [lensSaving, setLensSaving] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState<Meeting | null>(null);
  const [validationSummary, setValidationSummary] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [draftStatus, setDraftStatus] = useMeetingDraftMachine();
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftReadError,setDraftReadError]=useState(false);
  const draftContext=useRef("");draftContext.current=JSON.stringify([projectId,token]);
  const draftReadSequence=useRef(0),draftOperationEpoch=useRef(0),draftPayloadRevision=useRef(0),draftDiscardLock=useRef(false);
  const canonicalSaveLock=useRef(false);
  const draftSaveChain=useRef<Promise<any>>(Promise.resolve(null));
  const draftBaseline=useRef<Record<string,unknown>|null>(null);
  const draftComparable=(payload:Record<string,unknown>)=>{const {updatedAt:_updatedAt,...fields}=payload;return fields;};
  const draftRestoreRef = useRef(false);
  const autoDraftRestoreAttemptedRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const meetingDateInputRef = useRef<HTMLInputElement | null>(null);
  const bottomValidationRef = useRef<HTMLDivElement | null>(null);
  const [scheduleDialogMeeting, setScheduleDialogMeeting] =
    useState<Meeting | null>(null);
  const [scheduleBuckets, setScheduleBuckets] = useState<BucketOption[]>([]);
  const [schedulePreview, setSchedulePreview] =
    useState<SchedulePreview | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleForm, setScheduleForm] = useState({
    bucketName: "",
    generalDeadline: "",
    targetBucketId: "",
    responsibleUserId: "",
    responsibleCompany: "",
    includeMode: "all",
    selectedLinkIds: [] as number[],
    createMissing: true,
    linkExisting: true,
    updateExisting: false,
    idempotencyKey: "",
  });
  const [deliverables, setDeliverables] = useState<DeliverableRow[]>([
    {
      floor: "UNDERGROUND",
      description: "",
      plumbing: "",
      hvac: "",
      fireProt: "",
      electrical: "",
      other: "",
      coordinator: "",
      deadline: "",
    },
    {
      floor: "CELLAR",
      description: "",
      plumbing: "",
      hvac: "",
      fireProt: "",
      electrical: "",
      other: "",
      coordinator: "",
      deadline: "",
    },
    {
      floor: "1ST FLOOR",
      description: "",
      plumbing: "",
      hvac: "",
      fireProt: "",
      electrical: "",
      other: "",
      coordinator: "",
      deadline: "",
    },
  ]);
  // Only imported/manual legacy rows enter this buffer. New Clash discussion
  // records are loaded from the canonical Clash Log after the Meeting is saved.
  const [viewpoints, setViewpoints] = useState<ViewpointRow[]>([]);
  const [aiSummaryText, setAiSummaryText] = useState("");
  const [audioUploading, setAudioUploading] = useState(false);
  const [showNoKeyModal, setShowNoKeyModal] = useState(false);
  const [audioProgress, setAudioProgress] = useState("");
  const loadMeetings = async () => {
    const scope = ++meetingScope.current;
    setError("");
    setLoading(true);
    try {
      if (!token) return;
      const workspace = await loadMeetingWorkspace<Meeting, ActionItem>({
        projectId,
        token,
      });
      if (scope !== meetingScope.current) return;
      if (workspace.meetings) setMeetings(workspace.meetings);
      if (workspace.actionItems) setActionItems(workspace.actionItems);
    } catch (error) {
      if (scope === meetingScope.current) { setMeetings([]); setActionItems([]); setError(t("Meetings and action items could not be verified. Reload before retrying.", "No se pudieron verificar reuniones y acciones. Recargue antes de reintentar.")); }
    } finally {
      if (scope === meetingScope.current) setLoading(false);
    }
  };

  useEffect(() => {
    setMeetings([]);
    setActionItems([]);
    loadMeetings();
    void loadDirectoryEntries().catch(() => {
      reportMeetingWorkflowFailure("MEETING_DIRECTORY_LOAD_FAILED");
      setError(t("The project directory could not be loaded.", "No se pudo cargar el directorio del proyecto."));
    });
    return () => { meetingScope.current += 1; };
  }, [projectId, token]);

  useEffect(() => {
    if (loading || actionItems.length === 0) return;
    const actionId = Number(
      new URLSearchParams(window.location.search).get("action"),
    );
    if (
      !Number.isInteger(actionId) ||
      actionId <= 0 ||
      !actionItems.some((item) => item.id === actionId)
    )
      return;
    setView("actions");
    const timer = window.setTimeout(() => {
      const row = document.querySelector(
        `[data-meeting-action-id="${actionId}"]`,
      ) as HTMLElement | null;
      if (row) {
        row.scrollIntoView({ block: "center" });
        row.style.outline = "3px solid #2563EB";
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loading, actionItems]);

  useEffect(() => {
    if (loading || meetings.length === 0) return;
    const meetingId = Number(
      new URLSearchParams(window.location.search).get("meeting"),
    );
    if (
      !Number.isInteger(meetingId) ||
      meetingId <= 0 ||
      !meetings.some((meeting) => meeting.id === meetingId)
    )
      return;
    setView("list");
    const timer = window.setTimeout(() => {
      const row = document.querySelector(
        `[data-meeting-id="${meetingId}"]`,
      ) as HTMLElement | null;
      if (row) {
        row.scrollIntoView({ block: "center" });
        row.style.outline = "3px solid #2563EB";
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loading, meetings]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const meetingDraftParam = params.get("meetingDraft");
    if (!meetingDraftParam || !token) return;
    const restoreDraft = async () => {
      if (meetingDraftParam === "new") {
        resetForm();
        setView("new");
        setDraftLoaded(true);
        await loadMeetingDraft(null);
      } else if (meetingDraftParam.startsWith("edit:")) {
        const meetingId = Number(meetingDraftParam.slice(5));
        if (!Number.isInteger(meetingId) || meetingId <= 0) return;
        const response = await fetch(`${API}/projects/${projectId}/meetings/${meetingId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) return;
        const meeting = (await response.json()) as Meeting;
        await openEditMeeting(meeting);
      }
      params.delete("meetingDraft");
      const next = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
      window.setTimeout(() => {
        const saveButton = [...document.querySelectorAll("button")].find((button) =>
          button.textContent?.includes(t("Save Meeting", "Guardar Reunión")),
        ) as HTMLButtonElement | undefined;
        saveButton?.focus();
      }, 0);
    };
    void restoreDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, token]);

  useEffect(() => {
    if (!token || view !== "list" || autoDraftRestoreAttemptedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("meetingDraft") || params.get("meeting") || params.get("action")) return;
    autoDraftRestoreAttemptedRef.current = true;
    const restoreSavedDraft = async () => {
      const restored = await loadMeetingDraft(null);
      if (restored) {
        setView("new");
        setDraftLoaded(true);
        window.setTimeout(() => {
          const saveButton = [...document.querySelectorAll("button")].find((button) =>
            button.textContent?.includes(t("Save Meeting", "Guardar Reunión")),
          ) as HTMLButtonElement | undefined;
          saveButton?.focus();
        }, 0);
      }
    };
    void restoreSavedDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, token, view]);

  const handleAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowed = [".mp3", ".mp4", ".m4a", ".wav", ".webm", ".ogg"];
    const ext = "." + file.name.split(".").pop()?.toLowerCase();
    if (!allowed.includes(ext)) {
      setError("Unsupported format. Use MP3, MP4, M4A, WAV, WebM, or OGG.");
      return;
    }
    setAudioUploading(true);
    const fileSizeMB = Math.round(file.size / 1024 / 1024);
    if (fileSizeMB > 100) {
      setAudioProgress(
        `Large file (${fileSizeMB}MB) ? compressing and splitting into parts. This may take a few minutes...`,
      );
    } else if (fileSizeMB > 25) {
      setAudioProgress(
        `File is ${fileSizeMB}MB ? compressing before upload...`,
      );
    } else {
      setAudioProgress(`Uploading (${fileSizeMB}MB)...`);
    }
    setError("");
    try {
      const formData = new FormData();
      formData.append("audio", file);
      const r = await fetch(
        `${API}/projects/${projectId}/meetings/transcribe-audio`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        },
      );
      if (!r.ok) {
        const d = await r
          .json()
          .catch(() => ({
            error: "parse_failed",
            message: "Could not read server response",
          }));
        if (d.code === "LEGACY_AI_AUDIO_RETIRED") {
          setError(
            t(
              "Audio transcription is temporarily unavailable until a governed audio provider is activated. Continue with manual meeting entry.",
              "La transcripción de audio no está disponible temporalmente hasta que se active un proveedor de audio gobernado. Continúe con la entrada manual de la reunión.",
            ),
          );
        } else if (d.error === "no_openai_key") {
          setShowNoKeyModal(true);
        } else {
          setError(
            `Error: ${d.message || d.error || "Unknown ? check API server logs"}`,
          );
        }
        return;
      }
      setAudioProgress("Extracting meeting data with AI...");
      const data = await r.json();
      if (data.title) setTitle(data.title);
      if (data.agenda?.length) setAgendaItems(data.agenda);
      if (data.attendees?.length) setAttendees(data.attendees);
      if (data.rfis?.length) setRfis(data.rfis);
      if (data.deliverables?.length) setDeliverables(data.deliverables);
      if (data.viewpoints?.length) setViewpoints(data.viewpoints);
      if (data.aiSummary) setAiSummaryText(data.aiSummary);
      setAudioProgress("");
    } catch (err) {
      setError(
        `Audio upload failed: ${err instanceof Error ? err.message : String(err)}${isDebug() ? " (debug: check console)" : ""}`,
      );
    } finally {
      setAudioUploading(false);
      setAudioProgress("");
      e.target.value = "";
    }
  };

  const toggleSection = (key: string) =>
    setExpandedSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const resetForm = () => {
    draftReadSequence.current++;draftOperationEpoch.current++;draftBaseline.current=null;setDraftReadError(false);
    const nextNum = String(meetings.length + 1).padStart(2, "0");
    setMeetingNumber(nextNum);
    setTitle("");
    setMeetingDate("");
    setMeetingTime("10:00");
    setLocation("");
    setAgendaItems([]);
    setAttendees([]);
    setRfis([]);
    setSelectedRfis([]);
    setSelectedSubmittals([]);
    setSelectedLensViewpoints([]);
    setDeliverables([
      {
        floor: "UNDERGROUND",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
      {
        floor: "CELLAR",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
      {
        floor: "1ST FLOOR",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
    ]);
    setViewpoints([]);
    setAiSummaryText("");
    setEditingMeeting(null);
    setValidationSummary([]);
    setFieldErrors({});
    setError("");
    setDraftStatus("idle");
    setDraftSavedAt(null);
    setDraftDirty(false);
    setDraftLoaded(false);
  };

  const currentDraftPayload = () => ({
    title,
    meetingDate,
    meetingTime,
    location,
    agendaItems,
    attendees,
    rfis,
    selectedRfis,
    selectedSubmittals,
    selectedLensViewpoints,
    deliverables,
    viewpoints,
    aiSummaryText,
    fieldErrors,
    validationSummary,
    updatedAt: new Date().toISOString(),
  });

  const applyDraftPayload = (payload: Record<string, unknown>) => {
    draftRestoreRef.current = true;
    setTitle(String(payload.title || ""));
    setMeetingDate(String(payload.meetingDate || ""));
    setMeetingTime(String(payload.meetingTime || "10:00"));
    setLocation(String(payload.location || ""));
    if (Array.isArray(payload.agendaItems))
      setAgendaItems(payload.agendaItems.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
    if (Array.isArray(payload.attendees))
      setAttendees((payload.attendees as Attendee[]).filter(attendee => Boolean(attendee.fullName?.trim() || attendee.company?.trim() || attendee.email?.trim())));
    if (Array.isArray(payload.rfis)) setRfis(payload.rfis as RFIRow[]);
    if (Array.isArray(payload.selectedRfis))
      setSelectedRfis(payload.selectedRfis as LinkedRfi[]);
    if (Array.isArray(payload.selectedSubmittals))
      setSelectedSubmittals(payload.selectedSubmittals as LinkedSubmittal[]);
    if (Array.isArray(payload.selectedLensViewpoints))
      setSelectedLensViewpoints(
        payload.selectedLensViewpoints as LinkedLensViewpoint[],
      );
    if (Array.isArray(payload.deliverables))
      setDeliverables(payload.deliverables as DeliverableRow[]);
    if (Array.isArray(payload.viewpoints))
      setViewpoints(payload.viewpoints as ViewpointRow[]);
    setAiSummaryText(String(payload.aiSummaryText || ""));
    if (payload.fieldErrors && typeof payload.fieldErrors === "object")
      setFieldErrors(payload.fieldErrors as Record<string, string>);
    if (Array.isArray(payload.validationSummary))
      setValidationSummary(payload.validationSummary as string[]);
    window.setTimeout(() => {
      draftRestoreRef.current = false;
    }, 0);
  };

  const draftQuery = (meetingId?: number | null) =>
    meetingId ? `?meeting_id=${meetingId}` : "";

  const validDraftReceipt = (draft: any, meetingId: number | null) => {
    const userId = useAuthStore.getState().user?.id;
    if (!draft || draft.projectId !== projectId || draft.userId !== userId ||
        (draft.meetingId ?? null) !== meetingId || draft.draftKey !== (meetingId ? `edit:${meetingId}` : "new") ||
        !draft.payload || typeof draft.payload !== "object" || Array.isArray(draft.payload) ||
        !Number.isFinite(Date.parse(draft.updatedAt)) || !Number.isFinite(Date.parse(draft.expiresAt))) {
      throw new Error("draft_receipt_invalid");
    }
    return draft;
  };
  const loadMeetingDraft = async (meetingId?: number | null, expectedCanonicalUpdatedAt?: string) => {
    if (!token) return false;
    const scope = draftContext.current, sequence = ++draftReadSequence.current;
    draftBaseline.current=null;setDraftLoaded(false); setDraftReadError(false);
    try {
      const response = await fetch(`${API}/projects/${projectId}/meetings/draft${draftQuery(meetingId)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!response.ok) throw new Error("draft_restore_failed");
      const draft = await response.json();
      if (scope !== draftContext.current || sequence !== draftReadSequence.current) return false;
      if (draft !== null) {
        validDraftReceipt(draft, meetingId ?? null);
        const canonicalVersion=expectedCanonicalUpdatedAt??editingMeeting?.updatedAt;
        if(meetingId&&canonicalVersion&&Date.parse(draft.canonicalUpdatedAt)!==Date.parse(canonicalVersion))throw new Error("draft_canonical_version_changed");
        applyDraftPayload(draft.payload);
        setDraftStatus("saved"); setDraftSavedAt(draft.updatedAt); setDraftDirty(false);
      }
      if(draft===null){draftRestoreRef.current=true;window.setTimeout(()=>{draftRestoreRef.current=false;},0);}
      setDraftLoaded(true); return draft !== null;
    } catch (failure) {
      if (scope === draftContext.current && sequence === draftReadSequence.current) { setDraftReadError(true); setDraftLoaded(false); if(failure instanceof Error&&failure.message==="draft_canonical_version_changed")setError(t("This draft uses an older meeting version. Discard the draft to continue from saved minutes.","Este borrador usa una versión anterior. Descarte el borrador para continuar desde las actas guardadas.")); }
      return false;
    }
  };
  const storeDraftPayload = (meetingId: number | null, payload: Record<string, unknown>) => {
    const scope = draftContext.current, epoch = draftOperationEpoch.current, readSequence=draftReadSequence.current;
    const save = async () => {
      if (scope !== draftContext.current || epoch !== draftOperationEpoch.current || readSequence!==draftReadSequence.current) throw new Error("draft_scope_changed");
      const response = await fetch(`${API}/projects/${projectId}/meetings/draft`, {method:"PUT",headers,body:JSON.stringify({meeting_id:meetingId,canonical_updated_at:editingMeeting?.updatedAt??null,payload})});
      if (!response.ok) throw new Error("draft_save_failed");
      const draft = validDraftReceipt(await response.json(),meetingId);
      if (!sameMeetingDraftPayload(draft.payload,payload)) throw new Error("draft_payload_receipt_mismatch");
      const reopened=await fetch(`${API}/projects/${projectId}/meetings/draft${draftQuery(meetingId)}`,{headers,cache:"no-store"});
      if (!reopened.ok) throw new Error("draft_reopen_failed");
      const saved=validDraftReceipt(await reopened.json(),meetingId);
      if (!sameMeetingDraftPayload(saved.payload,payload)) throw new Error("draft_persistence_mismatch");
      if(scope!==draftContext.current||epoch!==draftOperationEpoch.current||readSequence!==draftReadSequence.current)throw new Error("draft_scope_changed");
      return saved;
    };
    const pending=draftSaveChain.current.then(save,save);
    draftSaveChain.current=pending;
    return pending;
  };

  useEffect(() => {
    if(view!=="new"||!draftLoaded)return;
    const payload=currentDraftPayload(),comparable=draftComparable(payload);
    if(draftBaseline.current===null){draftBaseline.current=comparable;setDraftDirty(false);return;}
    if(sameMeetingDraftPayload(draftBaseline.current,comparable))return;
    setDraftDirty(true);
    const revision=++draftPayloadRevision.current,scope=draftContext.current,readSequence=draftReadSequence.current;
    const timer=window.setTimeout(async()=>{
      setDraftStatus("saving");
      try{
        const draft=await storeDraftPayload(editingMeeting?.id??null,payload);
        if(scope!==draftContext.current||revision!==draftPayloadRevision.current||readSequence!==draftReadSequence.current)return;
        draftBaseline.current=comparable;setDraftStatus("saved");setDraftSavedAt(draft.updatedAt);setDraftDirty(false);
      }catch{if(scope===draftContext.current&&readSequence===draftReadSequence.current){setDraftStatus("failed");setDraftDirty(true);}}
    },900);
    return()=>window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[projectId,token,editingMeeting?.id,view,draftLoaded,title,meetingDate,meetingTime,location,agendaItems,attendees,rfis,selectedRfis,selectedSubmittals,selectedLensViewpoints,deliverables,viewpoints,aiSummaryText]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (view !== "new" || !draftDirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [view, draftDirty, draftStatus]);

  const persistMeetingDraftNow = async () => {
    if(view!=="new"||!token)return true;
    if(!draftLoaded||draftDiscardLock.current)return false;
    const revision=draftPayloadRevision.current,scope=draftContext.current,readSequence=draftReadSequence.current,payload=currentDraftPayload();
    setDraftStatus("saving");
    try{
      const draft=await storeDraftPayload(editingMeeting?.id??null,payload);
      if(scope!==draftContext.current||revision!==draftPayloadRevision.current||readSequence!==draftReadSequence.current)return false;
      draftBaseline.current=draftComparable(payload);setDraftStatus("saved");setDraftSavedAt(draft.updatedAt);setDraftDirty(false);return true;
    }catch{if(scope===draftContext.current&&readSequence===draftReadSequence.current){setDraftStatus("failed");setDraftDirty(true);}return false;}
  };

  const confirmUnsafeNavigation = () =>
    !draftDirty ||
    window.confirm(
      t(
        "The Meeting draft could not be safely saved. Leave anyway and risk losing the latest changes?",
        "No se pudo guardar de forma segura el borrador de la Reunión. ¿Salir de todos modos y arriesgar perder los últimos cambios?",
      ),
    );

  const discardMeetingDraft = async () => {
    if(draftDiscardLock.current||(!draftLoaded&&!draftReadError))return;
    if(!window.confirm(t("Discard this saved Meeting draft?","¿Descartar este borrador guardado de la Reunión?")))return;
    draftDiscardLock.current=true;draftOperationEpoch.current++;setDraftLoaded(false);
    const scope=draftContext.current,meetingId=editingMeeting?.id??null;
    try{
      try{await draftSaveChain.current;}catch{setDraftStatus("failed");}
      const response=await fetch(`${API}/projects/${projectId}/meetings/draft${draftQuery(meetingId)}`,{method:"DELETE",headers});
      if(!response.ok)throw new Error("draft_discard_failed");
      const reopened=await fetch(`${API}/projects/${projectId}/meetings/draft${draftQuery(meetingId)}`,{headers,cache:"no-store"});
      if(!reopened.ok||(await reopened.json())!==null)throw new Error("draft_discard_not_verified");
      if(scope!==draftContext.current)return;
      setDraftStatus("idle");setDraftSavedAt(null);setDraftDirty(false);setDraftReadError(false);setError("");
      if(editingMeeting)await openEditMeeting(editingMeeting);else{resetForm();setView("list");}
    }catch{
      if(scope===draftContext.current){setDraftLoaded(true);setError(t("Draft discard could not be verified. Your form is preserved; retry discarding.","No se pudo verificar el descarte. Se conserva el formulario; reintente descartar."));}
    }finally{draftDiscardLock.current=false;}
  };

  const openNew = async () => {
    resetForm();
    setView("new");
    setDraftLoaded(true);
    void loadMeetingDraft(null);
  };

  const openEditMeeting = async (meeting: Meeting) => {
    setError("");
    const response = await fetch(
      `${API}/projects/${projectId}/meetings/${meeting.id}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) {
      setError(
        t(
          "Could not open this Meeting for editing.",
          "No se pudo abrir esta Reunión para editar.",
        ),
      );
      return;
    }
    const detail = (await response.json()) as Meeting & {
      attendees?: {
        companyId?: number | null;
        directoryEntryId?: number | null;
        fullName: string;
        company?: string | null;
        role?: string | null;
        externalEmail?: string | null;
      }[];
    };
    const when = new Date(detail.meetingDate);
    setEditingMeeting(detail);
    setMeetingNumber(String(meeting.id));
    setTitle(detail.title || "");
    setMeetingDate(
      Number.isNaN(when.getTime()) ? "" : when.toISOString().slice(0, 10),
    );
    setMeetingTime(
      Number.isNaN(when.getTime()) ? "10:00" : when.toTimeString().slice(0, 5),
    );
    setLocation(detail.location || "");
    setAgendaItems((detail.legacyAgendaItems ?? []).filter(item => item.trim().length > 0));
    setAttendees(
      detail.attendees?.length
        ? detail.attendees.map((attendee) => ({
            trade: "",
            company: attendee.company || "",
            companyId: attendee.companyId || null,
            directoryEntryId: attendee.directoryEntryId || null,
            fullName: attendee.fullName,
            role: attendee.role || "",
            email: attendee.externalEmail || "",
            phone: "",
          }))
        : [],
    );
    setRfis([]);
    setSelectedRfis(detail.linkedRfis ?? []);
    setSelectedSubmittals(detail.linkedSubmittals ?? []);
    setSelectedLensViewpoints(detail.linkedLensViewpoints ?? []);
    setDeliverables([
      {
        floor: "UNDERGROUND",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
      {
        floor: "CELLAR",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
      {
        floor: "1ST FLOOR",
        description: "",
        plumbing: "",
        hvac: "",
        fireProt: "",
        electrical: "",
        other: "",
        coordinator: "",
        deadline: "",
      },
    ]);
    setViewpoints([]);
    setAiSummaryText(detail.aiSummary || "");
    setError("");
    setValidationSummary([]);
    setFieldErrors({});
    setView("new");
    setDraftLoaded(true);
    void loadMeetingDraft(meeting.id,detail.updatedAt);
  };

  const createNextMeeting = async (meeting: Meeting) => {
    if (!canWrite || actionSaving) return;
    setActionSaving(true);
    setError("");
    setSuccessMessage("");
    try {
      const nextDate = new Date(meeting.meetingDate);
      nextDate.setDate(nextDate.getDate() + 7);
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/${meeting.id}/create-next`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ meeting_date: nextDate.toISOString() }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "meeting_create_next_failed");
      await loadMeetings();
      setSuccessMessage(
        t(
          result.replayed
            ? "The next meeting already existed and was reopened from saved state."
            : "Next meeting created with attendees and unresolved agenda items.",
          result.replayed
            ? "La próxima reunión ya existía y se recuperó del estado guardado."
            : "Próxima reunión creada con asistentes y asuntos pendientes.",
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : t("Could not create the next meeting.", "No se pudo crear la próxima reunión."),
      );
    } finally {
      setActionSaving(false);
    }
  };

  const lifecycleLabel = (status: string) => ({
    draft_agenda: t("Draft agenda", "Agenda borrador"),
    published_agenda: t("Published agenda", "Agenda publicada"),
    in_progress: t("In progress", "En curso"),
    draft_minutes: t("Draft minutes", "Acta borrador"),
    published_minutes: t("Published minutes", "Acta publicada"),
    cancelled: t("Cancelled", "Cancelada"),
  } as Record<string, string>)[status] ?? status;

  const changeMeetingLifecycle = async (meeting: Meeting, status: string) => {
    if (!canWrite || publicationSaving !== null) return;
    setPublicationSaving(meeting.id); setError(""); setSuccessMessage("");
    try {
      const response = await fetch(`${API}/projects/${projectId}/meetings/${meeting.id}/lifecycle`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "meeting_lifecycle_update_failed");
      await loadMeetings();
      setSuccessMessage(t("Meeting status updated and audited.", "Estado de la reunión actualizado y auditado."));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not update the meeting status.", "No se pudo actualizar el estado."));
    } finally { setPublicationSaving(null); }
  };

  const publishMeeting = async (meeting: Meeting, kind: "agenda" | "minutes") => {
    if (!canWrite || publicationSaving !== null) return;
    setPublicationSaving(meeting.id); setError(""); setSuccessMessage("");
    try {
      const response = await fetch(`${API}/projects/${projectId}/meetings/${meeting.id}/publications`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ kind }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "meeting_publication_failed");
      await loadMeetings();
      setSuccessMessage(t(
        `${kind === "agenda" ? "Agenda" : "Minutes"} version ${result.version} published with immutable evidence.`,
        `${kind === "agenda" ? "Agenda" : "Acta"} versión ${result.version} publicada con evidencia inmutable.`,
      ));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not publish this meeting.", "No se pudo publicar esta reunión."));
    } finally { setPublicationSaving(null); }
  };

  const togglePublicationHistory = async (meeting: Meeting) => {
    if (publicationHistory[meeting.id]) {
      setPublicationHistory((previous) => ({ ...previous, [meeting.id]: undefined }));
      return;
    }
    setPublicationHistoryError((previous) => ({ ...previous, [meeting.id]: "" }));
    try {
      const response = await fetch(`${API}/projects/${projectId}/meetings/${meeting.id}/publications`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const rows = await response.json();
      if (!response.ok) throw new Error(rows.error ?? "meeting_publication_history_failed");
      setPublicationHistory((previous) => ({ ...previous, [meeting.id]: rows }));
    } catch (cause) {
      setPublicationHistoryError((previous) => ({
        ...previous,
        [meeting.id]: cause instanceof Error ? cause.message : t("Could not load publication history.", "No se pudo cargar el historial de publicación."),
      }));
    }
  };

  const meetingPdfUrl = (meetingId: number) =>
    `${API}/projects/${projectId}/reports/meeting-minutes/pdf?meeting_id=${meetingId}`;
  const downloadMeetingPdf = async (meeting: Meeting) => {
    if (!token) return;
    try {
      await downloadAuthenticatedPdf(meetingPdfUrl(meeting.id), token, `meeting-minutes-${meeting.id}.pdf`);
    } catch {
      setError(t("Could not prepare the Meeting Minutes PDF.", "No se pudo preparar el PDF del Acta de Reunión."));
    }
  };
  const meetingReportScopeLabel = (meeting: Meeting) =>
    `${meeting.title || t("Selected meeting", "Reunión seleccionada")} · ${new Date(
      meeting.meetingDate,
    ).toLocaleDateString()}`;
  const meetingReportHelp = t(
    "Creates the official meeting minutes PDF for the selected meeting, including the current saved attendees, notes, action items, and linked records supported by the report.",
    "Crea el PDF oficial de actas para la reunión seleccionada, incluyendo los asistentes, notas, acciones y registros vinculados guardados que admite el reporte.",
  );
  const openOriginalLensViewpoint = (lensViewpointId: number) =>
    window.location.assign(
      `/projects/${projectId}/clash-reports?view=lens&viewpoint=${lensViewpointId}`,
    );

  const loadRfiCandidates = async () => {
    if (selectorMeetingId === undefined) return;
    setSelectorLoading(true);
    setSelectorError("");
    try {
      const params = new URLSearchParams();
      if (selectorQuery.trim()) params.set("q", selectorQuery.trim());
      if (selectorMeetingId !== null)
        params.set("meeting_id", String(selectorMeetingId));
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/rfi-candidates?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!response.ok)
        throw new Error(
          t(
            "Could not load project RFIs.",
            "No se pudieron cargar los RFI del proyecto.",
          ),
        );
      const rows = (await response.json()) as RfiCandidate[];
      const locallySelected = new Set(selectedRfis.map((rfi) => rfi.rfiId));
      const normalizedRows = rows.map((row) => ({
        ...row,
        alreadyAdded:
          row.alreadyAdded ||
          (selectorMeetingId === null && locallySelected.has(row.id)),
      }));
      setSelectorCandidates(normalizedRows);
      setSelectorCandidateCache((previous) => {
        const next = new Map(previous);
        normalizedRows.forEach((row) => next.set(row.id, row));
        return next;
      });
    } catch (err) {
      setSelectorError(
        err instanceof Error
          ? err.message
          : t(
              "Could not load project RFIs.",
              "No se pudieron cargar los RFI del proyecto.",
            ),
      );
    } finally {
      setSelectorLoading(false);
    }
  };

  useEffect(() => {
    if (selectorMeetingId === undefined) return;
    const timer = window.setTimeout(() => {
      void loadRfiCandidates();
    }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectorMeetingId, selectorQuery, projectId]);

  const openRfiSelector = (meetingId: number | null) => {
    setSelectorQuery("");
    setSelectorSelectedIds(new Set());
    setSelectorCandidates([]);
    setSelectorCandidateCache(new Map());
    setSelectorError("");
    setSelectorMeetingId(meetingId);
  };

  const closeRfiSelector = () => {
    if (!selectorSaving) setSelectorMeetingId(undefined);
  };

  const addSelectedExistingRfis = async () => {
    const ids = [...selectorSelectedIds];
    if (!ids.length) return;
    setSelectorSaving(true);
    setSelectorError("");
    try {
      if (selectorMeetingId === null) {
        const byId = selectorCandidateCache;
        setSelectedRfis((prev) => {
          const existing = new Set(prev.map((row) => row.rfiId));
          return [
            ...prev,
            ...ids
              .filter((id) => !existing.has(id))
              .map((id) => {
                const row = byId.get(id)!;
                return {
                  rfiId: row.id,
                  rfiNumber: row.number,
                  title: row.title,
                  description: row.description,
                  status: row.status,
                  responsible: row.responsible,
                };
              }),
          ];
        });
      } else if (selectorMeetingId !== undefined) {
        const response = await fetch(
          `${API}/projects/${projectId}/meetings/${selectorMeetingId}/rfis`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ rfi_ids: ids }),
          },
        );
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(
            body.error ||
              t(
                "Could not add the selected RFIs.",
                "No se pudieron añadir los RFI seleccionados.",
              ),
          );
        }
        await loadMeetings();
        const currentMeeting = editingMeeting;
        if (currentMeeting?.id === selectorMeetingId) {
          await openEditMeeting(currentMeeting);
        }
      }
      setSelectorMeetingId(undefined);
    } catch (err) {
      setSelectorError(
        err instanceof Error
          ? err.message
          : t(
              "Could not add the selected RFIs.",
              "No se pudieron añadir los RFI seleccionados.",
            ),
      );
    } finally {
      setSelectorSaving(false);
    }
  };

  const removeMeetingRfi = async (meetingId: number, rfiId: number) => {
    const response = await fetch(
      `${API}/projects/${projectId}/meetings/${meetingId}/rfis/${rfiId}`,
      { method: "DELETE", headers },
    );
    if (!response.ok) {
      setError(
        t(
          "Could not remove the meeting link.",
          "No se pudo quitar el enlace del acta.",
        ),
      );
      return;
    }
    await loadMeetings();
    const currentMeeting = editingMeeting;
    if (currentMeeting?.id === meetingId) {
      await openEditMeeting(currentMeeting);
    }
  };

  const openOriginalRfi = async (rfiId: number) => {
    if (!confirmUnsafeNavigation()) return;
    if (!(await persistMeetingDraftNow())) {
      if (!confirmUnsafeNavigation()) return;
    }
    const params = new URLSearchParams({ rfi: String(rfiId) });
    if (view === "new") {
      params.set("returnTab", "meetings");
      params.set("meetingDraft", editingMeeting ? `edit:${editingMeeting.id}` : "new");
    }
    window.location.assign(`/projects/${projectId}/rfis?${params.toString()}`);
  };

  const updateCanonicalRfiFromMeeting = async (
    rfi: LinkedRfi,
    updates: { status?: string; assignedToId?: number | null },
  ) => {
    setRfiControlSaving((prev) => ({ ...prev, [rfi.rfiId]: "saving" }));
    setRfiControlErrors((prev) => {
      const next = { ...prev };
      delete next[rfi.rfiId];
      return next;
    });
    try {
      const response = await fetch(
        `${API}/projects/${projectId}/rfis/${rfi.rfiId}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            ...updates,
            expected_updated_at: rfi.currentUpdatedAt,
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          body.error ||
            t("Could not update the RFI.", "No se pudo actualizar el RFI."),
        );
      }
      const updated = await response.json();
      const assignedMember = memberList.find(
        (member) => member.userId === updated.assignedToId,
      );
      const apply = (rows: LinkedRfi[]) =>
        rows.map((row) =>
          row.rfiId === rfi.rfiId
            ? {
                ...row,
                currentStatus: updated.status || row.currentStatus,
                currentResponsible:
                  assignedMember?.userFullName ||
                  updated.ballInCourt ||
                  updated.submittedToCompany ||
                  updated.submittedToPerson ||
                  row.currentResponsible,
                assignedToId: updated.assignedToId ?? null,
                currentUpdatedAt: updated.updatedAt || row.currentUpdatedAt,
              }
            : row,
        );
      setSelectedRfis((prev) => apply(prev));
      setMeetings((prev) =>
        prev.map((meeting) =>
          meeting.linkedRfis
            ? { ...meeting, linkedRfis: apply(meeting.linkedRfis) }
            : meeting,
        ),
      );
      setRfiControlSaving((prev) => ({ ...prev, [rfi.rfiId]: "saved" }));
    } catch (err) {
      setRfiControlSaving((prev) => {
        const next = { ...prev };
        delete next[rfi.rfiId];
        return next;
      });
      setRfiControlErrors((prev) => ({
        ...prev,
        [rfi.rfiId]:
          err instanceof Error
            ? err.message
            : t("Could not update the RFI.", "No se pudo actualizar el RFI."),
      }));
    }
  };

  const RfiSelectorModal = () =>
    selectorMeetingId !== undefined ? (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Add Existing RFI", "Añadir RFI existente")}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1100,
          background: "rgba(15,23,42,0.58)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 12,
        }}
      >
          <div
            style={{
            background: "white",
            borderRadius: 12,
            width: "min(720px, calc(100vw - 24px))",
            maxHeight: "calc(100vh - 24px)",
            display: "flex",
            flexDirection: "column",
            boxShadow: "0 24px 80px rgba(0,0,0,.25)",
          }}
        >
          <div
            style={{
              padding: "16px 16px 10px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 17, fontWeight: 800 }}>
                {t("Add Existing RFI", "Añadir RFI existente")}
              </div>
              <div style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}>
                {t(
                  "Select one or more RFIs from this project.",
                  "Seleccione uno o más RFI de este proyecto.",
                )}
              </div>
            </div>
            <button
              aria-label={t("Close", "Cerrar")}
              onClick={closeRfiSelector}
              style={{
                border: 0,
                background: "transparent",
                cursor: "pointer",
                padding: 6,
              }}
            >
              <X size={18} />
            </button>
          </div>
          <div style={{ padding: "0 16px 12px", position: "relative" }}>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: 28,
                top: 11,
                color: "#6B7280",
              }}
            />
            <input
              autoFocus
              className="input"
              value={selectorQuery}
              onChange={(e) => setSelectorQuery(e.target.value)}
              placeholder={t(
                "Search RFI number, title, or description",
                "Buscar número, título o descripción del RFI",
              )}
              style={{ width: "100%", paddingLeft: 34, margin: 0 }}
            />
          </div>
          <div style={{ overflowY: "auto", padding: "0 16px", minHeight: 160 }}>
            {selectorLoading && (
              <div
                style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
              >
                {t("Loading RFIs?", "Cargando RFI?")}
              </div>
            )}
            {!selectorLoading && selectorError && (
              <div
                style={{ padding: 24, textAlign: "center", color: "#B91C1C" }}
              >
                <div>{selectorError}</div>
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => void loadRfiCandidates()}
                  style={{ marginTop: 10 }}
                >
                  <RefreshCw size={12} style={{ marginRight: 5 }} />
                  {t("Retry", "Reintentar")}
                </button>
              </div>
            )}
            {!selectorLoading &&
              !selectorError &&
              selectorCandidates.length === 0 && (
                <div
                  style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
                >
                  {selectorQuery
                    ? t("No matching RFIs.", "No hay RFI coincidentes.")
                    : t(
                        "No RFIs exist in this project.",
                        "No existen RFI en este proyecto.",
                      )}
                </div>
              )}
            {!selectorLoading &&
              !selectorError &&
              selectorCandidates.map((rfi) => {
                const checked = selectorSelectedIds.has(rfi.id);
                return (
                  <label
                    key={rfi.id}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "flex-start",
                      padding: "12px 4px",
                      borderBottom: "1px solid #E5E7EB",
                      cursor: rfi.alreadyAdded ? "default" : "pointer",
                      opacity: rfi.alreadyAdded ? 0.65 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked || rfi.alreadyAdded}
                      disabled={rfi.alreadyAdded}
                      onChange={() =>
                        setSelectorSelectedIds((prev) => {
                          const next = new Set(prev);
                          checked ? next.delete(rfi.id) : next.add(rfi.id);
                          return next;
                        })
                      }
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 7,
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>{rfi.number}</strong>
                        <span style={{ fontSize: 13 }}>{rfi.title}</span>
                        {rfi.alreadyAdded && (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#166534",
                              background: "#DCFCE7",
                              padding: "2px 6px",
                              borderRadius: 10,
                            }}
                          >
                            {t("Already added", "Ya añadido")}
                          </span>
                        )}
                      </div>
                      {rfi.description && rfi.description !== rfi.title && (
                        <div
                          style={{
                            fontSize: 12,
                            color: "#4B5563",
                            marginTop: 3,
                            overflowWrap: "anywhere",
                          }}
                        >
                          {rfi.description}
                        </div>
                      )}
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 10,
                          fontSize: 11,
                          color: "#6B7280",
                          marginTop: 5,
                        }}
                      >
                        <span>
                          {t("Status", "Estado")}: {configuredStateLabel("rfi_status", rfi.status)}
                        </span>
                        <span>
                          {t("Responsible", "Responsable")}:{" "}
                          {rfi.responsible || "?"}
                        </span>
                      </div>
                    </div>
                  </label>
                );
              })}
          </div>
          <div
            style={{
              padding: 16,
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: 8,
              borderTop: "1px solid #E5E7EB",
            }}
          >
            <button className="btn btn-outline" onClick={closeRfiSelector}>
              {t("Cancel", "Cancelar")}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void addSelectedExistingRfis()}
              disabled={!selectorSelectedIds.size || selectorSaving}
            >
              {selectorSaving
                ? t("Adding?", "Añadiendo?")
                : t(
                    `Add Selected (${selectorSelectedIds.size})`,
                    `Añadir seleccionados (${selectorSelectedIds.size})`,
                  )}
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const loadSubmittalCandidates = async () => {
    if (submittalSelectorMeetingId === undefined) return;
    setSubmittalLoading(true);
    setSubmittalError("");
    try {
      const params = new URLSearchParams();
      if (submittalQuery.trim()) params.set("q", submittalQuery.trim());
      if (submittalFloor.trim()) params.set("floor", submittalFloor.trim());
      if (submittalDiscipline.trim())
        params.set("discipline", submittalDiscipline.trim());
      if (submittalStatus.trim()) params.set("status", submittalStatus.trim());
      if (submittalResponsible.trim())
        params.set("responsible", submittalResponsible.trim());
      if (submittalSelectorMeetingId !== null)
        params.set("meeting_id", String(submittalSelectorMeetingId));
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/submittal-candidates?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!response.ok)
        throw new Error(
          t(
            "Could not load project Submittals.",
            "No se pudieron cargar los Submittals del proyecto.",
          ),
        );
      const rows = (await response.json()) as SubmittalCandidate[];
      const locallySelected = new Set(
        selectedSubmittals.map((row) => row.submittalId),
      );
      const normalized = rows.map((row) => ({
        ...row,
        alreadyAdded:
          row.alreadyAdded ||
          (submittalSelectorMeetingId === null && locallySelected.has(row.id)),
      }));
      setSubmittalCandidates(normalized);
      setSubmittalCandidateCache((previous) => {
        const next = new Map(previous);
        normalized.forEach((row) => next.set(row.id, row));
        return next;
      });
    } catch (err) {
      setSubmittalError(
        err instanceof Error
          ? err.message
          : t(
              "Could not load project Submittals.",
              "No se pudieron cargar los Submittals del proyecto.",
            ),
      );
    } finally {
      setSubmittalLoading(false);
    }
  };

  useEffect(() => {
    if (submittalSelectorMeetingId === undefined) return;
    const timer = window.setTimeout(() => {
      void loadSubmittalCandidates();
    }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    submittalSelectorMeetingId,
    submittalQuery,
    submittalFloor,
    submittalDiscipline,
    submittalStatus,
    submittalResponsible,
    projectId,
  ]);

  const openSubmittalSelector = (meetingId: number | null) => {
    setSubmittalQuery("");
    setSubmittalFloor("");
    setSubmittalDiscipline("");
    setSubmittalStatus("");
    setSubmittalResponsible("");
    setSubmittalSelectedIds(new Set());
    setSubmittalCandidates([]);
    setSubmittalCandidateCache(new Map());
    setSubmittalError("");
    setSubmittalSelectorMeetingId(meetingId);
  };

  const closeSubmittalSelector = () => {
    if (!submittalSaving) setSubmittalSelectorMeetingId(undefined);
  };

  const addSelectedSubmittals = async () => {
    const ids = [...submittalSelectedIds];
    if (!ids.length) return;
    setSubmittalSaving(true);
    setSubmittalError("");
    try {
      if (submittalSelectorMeetingId === null) {
        setSelectedSubmittals((previous) => {
          const existing = new Set(previous.map((row) => row.submittalId));
          return [
            ...previous,
            ...ids
              .filter((id) => !existing.has(id))
              .map((id) => {
                const row = submittalCandidateCache.get(id)!;
                return {
                  submittalId: row.id,
                  number: row.number,
                  title: row.title,
                  description: row.description,
                  floor: row.floor,
                  discipline: row.discipline,
                  disciplineBucket: row.disciplineBucket,
                  status: row.status,
                  responsible: row.responsible,
                  deadline: row.deadline,
                };
              }),
          ];
        });
      } else if (submittalSelectorMeetingId !== undefined) {
        const response = await fetch(
          `${API}/projects/${projectId}/meetings/${submittalSelectorMeetingId}/submittals`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ submittal_ids: ids }),
          },
        );
        if (!response.ok) {
          throw new Error(
            t(
              "Could not add the selected Submittals.",
              "No se pudieron añadir los Submittals seleccionados.",
            ),
          );
        }
        await loadMeetings();
        const currentMeeting = editingMeeting;
        if (currentMeeting?.id === submittalSelectorMeetingId) {
          await openEditMeeting(currentMeeting);
        }
      }
      setSubmittalSelectorMeetingId(undefined);
    } catch (err) {
      setSubmittalError(
        err instanceof Error
          ? err.message
          : t(
              "Could not add the selected Submittals.",
              "No se pudieron añadir los Submittals seleccionados.",
            ),
      );
    } finally {
      setSubmittalSaving(false);
    }
  };

  const removeMeetingSubmittal = async (
    meetingId: number,
    submittalId: number,
  ) => {
    const response = await fetch(
      `${API}/projects/${projectId}/meetings/${meetingId}/submittals/${submittalId}`,
      { method: "DELETE", headers },
    );
    if (!response.ok) {
      setError(
        t(
          "Could not remove the meeting link.",
          "No se pudo quitar el enlace del acta.",
        ),
      );
      return;
    }
    await loadMeetings();
    const currentMeeting = editingMeeting;
    if (currentMeeting?.id === meetingId) {
      await openEditMeeting(currentMeeting);
    }
  };

  const openOriginalSubmittal = (submittalId: number) =>
    window.location.assign(
      `/projects/${projectId}/submittals?submittal=${submittalId}`,
    );

  const loadLensCandidates = async () => {
    if (lensSelectorMeetingId === undefined) return;
    setLensLoading(true);
    setLensError("");
    try {
      const params = new URLSearchParams();
      if (lensQuery.trim()) params.set("q", lensQuery.trim());
      if (lensSelectorMeetingId !== null)
        params.set("meeting_id", String(lensSelectorMeetingId));
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/lens-viewpoint-candidates?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!response.ok)
        throw new Error(
          t(
            "Could not load Lens Viewpoints.",
            "No se pudieron cargar los Puntos de vista Lens.",
          ),
        );
      const rows = (await response.json()) as LensViewpointCandidate[];
      const locallySelected = new Set(
        selectedLensViewpoints.map((row) => row.lensViewpointId),
      );
      const normalized = rows.map((row) => ({
        ...row,
        alreadyAdded:
          row.alreadyAdded ||
          (lensSelectorMeetingId === null && locallySelected.has(row.id)),
      }));
      setLensCandidates(normalized);
      setLensCandidateCache((previous) => {
        const next = new Map(previous);
        normalized.forEach((row) => next.set(row.id, row));
        return next;
      });
    } catch (err) {
      setLensError(
        err instanceof Error
          ? err.message
          : t(
              "Could not load Lens Viewpoints.",
              "No se pudieron cargar los Puntos de vista Lens.",
            ),
      );
    } finally {
      setLensLoading(false);
    }
  };

  useEffect(() => {
    if (lensSelectorMeetingId === undefined) return;
    const timer = window.setTimeout(() => {
      void loadLensCandidates();
    }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lensSelectorMeetingId, lensQuery, projectId]);

  const openLensSelector = (meetingId: number | null) => {
    setLensQuery("");
    setLensSelectedIds(new Set());
    setLensCandidates([]);
    setLensCandidateCache(new Map());
    setLensError("");
    setLensSelectorMeetingId(meetingId);
  };

  const closeLensSelector = () => {
    if (!lensSaving) setLensSelectorMeetingId(undefined);
  };

  const addSelectedLensViewpoints = async () => {
    const ids = [...lensSelectedIds];
    if (!ids.length) return;
    setLensSaving(true);
    setLensError("");
    try {
      if (lensSelectorMeetingId === null) {
        setSelectedLensViewpoints((previous) => {
          const existing = new Set(previous.map((row) => row.lensViewpointId));
          return [
            ...previous,
            ...ids
              .filter((id) => !existing.has(id))
              .map((id) => {
                const row = lensCandidateCache.get(id)!;
                return { ...row, lensViewpointId: row.id };
              }),
          ];
        });
      }
      setLensSelectorMeetingId(undefined);
    } catch (err) {
      setLensError(
        err instanceof Error
          ? err.message
          : t(
              "Could not add Lens Viewpoints.",
              "No se pudieron añadir los Puntos de vista Lens.",
            ),
      );
    } finally {
      setLensSaving(false);
    }
  };

  const LensSelectorModal = () =>
    lensSelectorMeetingId !== undefined ? (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(
          "Add Existing Lens Viewpoint",
          "Añadir punto de vista Lens existente",
        )}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1100,
          background: "rgba(15,23,42,0.58)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 12,
        }}
      >
        <div
          style={{
            background: "white",
            borderRadius: 12,
            width: "min(760px, calc(100vw - 24px))",
            maxHeight: "calc(100vh - 24px)",
            display: "flex",
            flexDirection: "column",
            boxShadow: "0 24px 80px rgba(0,0,0,.25)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "16px 16px 10px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 17, fontWeight: 800 }}>
                {t(
                  "Add Existing Lens Viewpoint",
                  "Añadir punto de vista Lens existente",
                )}
              </div>
              <div style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}>
                {t(
                  "Select active canonical Lens Viewpoints from this project. Meeting saves snapshots and never edits Lens.",
                  "Seleccione Puntos de vista Lens canónicos activos de este proyecto. El acta guarda capturas y nunca edita Lens.",
                )}
              </div>
            </div>
            <button
              type="button"
              aria-label={t("Close", "Cerrar")}
              onClick={closeLensSelector}
              style={{
                border: 0,
                background: "transparent",
                cursor: "pointer",
                padding: 6,
              }}
            >
              <X size={18} />
            </button>
          </div>
          <div style={{ padding: "0 16px 12px", position: "relative" }}>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: 28,
                top: 11,
                color: "#6B7280",
              }}
            />
            <input
              autoFocus
              className="input"
              value={lensQuery}
              onChange={(event) => setLensQuery(event.target.value)}
              placeholder={t(
                "Search code, note, floor, trade, or responsible",
                "Buscar código, nota, piso, oficio o responsable",
              )}
              style={{ width: "100%", paddingLeft: 34, margin: 0 }}
            />
          </div>
          <div style={{ overflowY: "auto", padding: "0 16px", minHeight: 160 }}>
            {lensLoading && (
              <div
                style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
              >
                {t(
                  "Loading Lens Viewpoints?",
                  "Cargando Puntos de vista Lens?",
                )}
              </div>
            )}
            {!lensLoading && lensError && (
              <div
                style={{ padding: 24, textAlign: "center", color: "#B91C1C" }}
              >
                <div>{lensError}</div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  onClick={() => void loadLensCandidates()}
                  style={{ marginTop: 10 }}
                >
                  <RefreshCw size={12} style={{ marginRight: 5 }} />
                  {t("Retry", "Reintentar")}
                </button>
              </div>
            )}
            {!lensLoading && !lensError && lensCandidates.length === 0 && (
              <div
                style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
              >
                {lensQuery
                  ? t(
                      "No Lens Viewpoints match this search.",
                      "Ningún Punto de vista Lens coincide con esta búsqueda.",
                    )
                  : t(
                      "No active Lens Viewpoints exist in this project.",
                      "No existen Puntos de vista Lens activos en este proyecto.",
                    )}
              </div>
            )}
            {!lensLoading &&
              !lensError &&
              lensCandidates.map((viewpoint) => {
                const checked = lensSelectedIds.has(viewpoint.id);
                return (
                  <label
                    key={viewpoint.id}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "flex-start",
                      padding: "12px 4px",
                      borderBottom: "1px solid #E5E7EB",
                      cursor: viewpoint.alreadyAdded ? "default" : "pointer",
                      opacity: viewpoint.alreadyAdded ? 0.65 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked || viewpoint.alreadyAdded}
                      disabled={viewpoint.alreadyAdded}
                      onChange={() =>
                        setLensSelectedIds((previous) => {
                          const next = new Set(previous);
                          checked
                            ? next.delete(viewpoint.id)
                            : next.add(viewpoint.id);
                          return next;
                        })
                      }
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 7,
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>
                          {viewpoint.code}
                        </strong>
                        <span style={{ fontSize: 13 }}>
                          {viewpoint.note || t("No note", "Sin nota")}
                        </span>
                        {viewpoint.alreadyAdded && (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#166534",
                              background: "#DCFCE7",
                              padding: "2px 6px",
                              borderRadius: 10,
                            }}
                          >
                            {t("Already added", "Ya añadido")}
                          </span>
                        )}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 10,
                          fontSize: 11,
                          color: "#6B7280",
                          marginTop: 5,
                        }}
                      >
                        <span>
                          {t("Floor", "Piso")}: {viewpoint.floor || "?"}
                        </span>
                        <span>
                          {t("Trade", "Oficio")}: {viewpoint.trade || "?"}
                        </span>
                        <span>
                          {t("Status", "Estado")}:{" "}
                          {humanLabel(viewpoint.status)}
                        </span>
                        <span>
                          {t("Responsible", "Responsable")}:{" "}
                          {viewpoint.responsible || "?"}
                        </span>
                        <span>
                          {t("Revision", "Revisión")}:{" "}
                          {viewpoint.revisionNumber}
                        </span>
                      </div>
                    </div>
                  </label>
                );
              })}
          </div>
          <div
            style={{
              padding: 16,
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: 8,
              borderTop: "1px solid #E5E7EB",
            }}
          >
            <button
              type="button"
              className="btn btn-outline"
              onClick={closeLensSelector}
            >
              {t("Cancel", "Cancelar")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void addSelectedLensViewpoints()}
              disabled={!lensSelectedIds.size || lensSaving}
            >
              {lensSaving
                ? t("Adding?", "Añadiendo?")
                : t(
                    `Add Selected (${lensSelectedIds.size})`,
                    `Añadir seleccionados (${lensSelectedIds.size})`,
                  )}
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const openScheduleDialog = async (meeting: Meeting) => {
    const defaultDate = meeting.meetingDate
      ? new Date(meeting.meetingDate).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    setScheduleDialogMeeting(meeting);
    setSchedulePreview(null);
    setScheduleError("");
    setScheduleForm({
      bucketName: `Meeting Follow-Up - ${new Date(meeting.meetingDate).toLocaleDateString("en-US")}`,
      generalDeadline: defaultDate,
      targetBucketId: "",
      responsibleUserId: "",
      responsibleCompany: "",
      includeMode: "all",
      selectedLinkIds: (meeting.linkedSubmittals ?? [])
        .map((link) => link.id)
        .filter(Boolean) as number[],
      createMissing: true,
      linkExisting: true,
      updateExisting: false,
      idempotencyKey: `m4-${meeting.id}-${Date.now()}`,
    });
    const response = await fetch(
      `${API}/projects/${projectId}/schedule/buckets`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (response.ok) setScheduleBuckets(await response.json());
  };

  const schedulePayload = () => ({
    idempotency_key: scheduleForm.idempotencyKey,
    bucket_name: scheduleForm.bucketName,
    target_bucket_id: scheduleForm.targetBucketId
      ? Number(scheduleForm.targetBucketId)
      : undefined,
    general_deadline: scheduleForm.generalDeadline,
    responsible_user_id: scheduleForm.responsibleUserId
      ? Number(scheduleForm.responsibleUserId)
      : undefined,
    responsible_company: scheduleForm.responsibleCompany || undefined,
    include_mode: scheduleForm.includeMode,
    selected_meeting_submittal_link_ids: scheduleForm.selectedLinkIds,
    create_missing_tasks: scheduleForm.createMissing,
    link_existing_tasks: scheduleForm.linkExisting,
    update_existing_tasks: scheduleForm.updateExisting,
  });

  const loadSchedulePreview = async () => {
    if (!scheduleDialogMeeting) return;
    setScheduleBusy(true);
    setScheduleError("");
    try {
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/${scheduleDialogMeeting.id}/schedule-bucket/preview`,
        { method: "POST", headers, body: JSON.stringify(schedulePayload()) },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setScheduleError(
          data.error ||
            t(
              "Could not preview Schedule work.",
              "No se pudo previsualizar el trabajo de planificacion.",
            ),
        );
        return;
      }
      setSchedulePreview(data);
    } finally {
      setScheduleBusy(false);
    }
  };

  const createScheduleBucket = async () => {
    if (!scheduleDialogMeeting) return;
    setScheduleBusy(true);
    setScheduleError("");
    try {
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/${scheduleDialogMeeting.id}/schedule-bucket`,
        { method: "POST", headers, body: JSON.stringify(schedulePayload()) },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setScheduleError(
          data.error ||
            t(
              "Could not create Schedule Bucket.",
              "No se pudo crear el grupo de planificacion.",
            ),
        );
        return;
      }
      await loadMeetings();
      setScheduleDialogMeeting(null);
    } finally {
      setScheduleBusy(false);
    }
  };

  const syncScheduleBucket = async (
    meetingId: number,
    bucketLinkId: number,
  ) => {
    const meeting = meetings.find((row) => row.id === meetingId);
    const bucketLink = meeting?.scheduleBuckets?.find(
      (row) => row.id === bucketLinkId,
    );
    if (!meeting || !bucketLink) return;
    const response = await fetch(
      `${API}/projects/${projectId}/meetings/${meetingId}/schedule-bucket/${bucketLinkId}/sync`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          general_deadline: bucketLink.deadline
            ? new Date(bucketLink.deadline).toISOString().slice(0, 10)
            : new Date().toISOString().slice(0, 10),
          include_mode: "all",
          selected_meeting_submittal_link_ids: (meeting.linkedSubmittals ?? [])
            .map((link) => link.id)
            .filter(Boolean),
          create_missing_tasks: true,
          link_existing_tasks: true,
          update_existing_tasks: false,
        }),
      },
    );
    if (!response.ok) {
      setError(
        t(
          "Could not sync Schedule Bucket.",
          "No se pudo sincronizar el grupo de planificacion.",
        ),
      );
      return;
    }
    await loadMeetings();
  };

  const SubmittalSelectorModal = () =>
    submittalSelectorMeetingId !== undefined ? (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(
          "Add from Submittal Log",
          "Añadir desde el Registro de Submittals",
        )}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1100,
          background: "rgba(15,23,42,0.58)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 12,
        }}
      >
        <div
          style={{
            background: "white",
            borderRadius: 12,
            width: "min(880px, calc(100vw - 24px))",
            maxHeight: "calc(100vh - 24px)",
            display: "flex",
            flexDirection: "column",
            boxShadow: "0 24px 80px rgba(0,0,0,.25)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "16px 16px 10px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 17, fontWeight: 800 }}>{t("Add from Submittal Log", "Añadir desde el Registro de Submittals")}</div>
              <div style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}>
                {t(
                  "Select one or more existing Submittals from this project.",
                  "Seleccione uno o más Submittals existentes de este proyecto.",
                )}
              </div>
            </div>
            <button
              aria-label={t("Close", "Cerrar")}
              onClick={closeSubmittalSelector}
              style={{
                border: 0,
                background: "transparent",
                cursor: "pointer",
                padding: 6,
              }}
            >
              <X size={18} />
            </button>
          </div>
          <div
            style={{
              padding: "0 16px 12px",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
              gap: 8,
            }}
          >
            <div style={{ position: "relative", gridColumn: "1 / -1" }}>
              <Search
                size={15}
                style={{
                  position: "absolute",
                  left: 12,
                  top: 11,
                  color: "#6B7280",
                }}
              />
              <input
                autoFocus
                className="input"
                value={submittalQuery}
                onChange={(event) => setSubmittalQuery(event.target.value)}
                placeholder={t(
                  "Search number, title, or description",
                  "Buscar número, título o descripción",
                )}
                style={{ width: "100%", paddingLeft: 34, margin: 0 }}
              />
            </div>
            <input
              className="input"
              value={submittalFloor}
              onChange={(event) => setSubmittalFloor(event.target.value)}
              placeholder={t("Floor / area", "Piso / área")}
              style={{ margin: 0, minWidth: 0 }}
            />
            <input
              className="input"
              value={submittalDiscipline}
              onChange={(event) => setSubmittalDiscipline(event.target.value)}
              placeholder={t("Discipline / trade", "Disciplina / oficio")}
              style={{ margin: 0, minWidth: 0 }}
            />
            <input
              className="input"
              value={submittalStatus}
              onChange={(event) => setSubmittalStatus(event.target.value)}
              placeholder={t("Status", "Estado")}
              style={{ margin: 0, minWidth: 0 }}
            />
            <input
              className="input"
              value={submittalResponsible}
              onChange={(event) => setSubmittalResponsible(event.target.value)}
              placeholder={t(
                "Responsible person / company",
                "Persona / empresa responsable",
              )}
              style={{ margin: 0, minWidth: 0 }}
            />
          </div>
          <div style={{ overflowY: "auto", padding: "0 16px", minHeight: 160 }}>
            {submittalLoading && (
              <div
                style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
              >
                {t("Loading Submittals?", "Cargando Submittals?")}
              </div>
            )}
            {!submittalLoading && submittalError && (
              <div
                style={{ padding: 24, textAlign: "center", color: "#B91C1C" }}
              >
                <div>{submittalError}</div>
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => void loadSubmittalCandidates()}
                  style={{ marginTop: 10 }}
                >
                  <RefreshCw size={12} style={{ marginRight: 5 }} />
                  {t("Retry", "Reintentar")}
                </button>
              </div>
            )}
            {!submittalLoading &&
              !submittalError &&
              submittalCandidates.length === 0 && (
                <div
                  style={{ padding: 32, textAlign: "center", color: "#6B7280" }}
                >
                  {submittalQuery ||
                  submittalFloor ||
                  submittalDiscipline ||
                  submittalStatus ||
                  submittalResponsible
                    ? t(
                        "No Submittals match these filters.",
                        "Ningún Submittal coincide con estos filtros.",
                      )
                    : t(
                        "No Submittals exist in this project.",
                        "No existen Submittals en este proyecto.",
                      )}
                </div>
              )}
            {!submittalLoading &&
              !submittalError &&
              submittalCandidates.map((submittal) => {
                const checked = submittalSelectedIds.has(submittal.id);
                return (
                  <label
                    key={submittal.id}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "flex-start",
                      padding: "12px 4px",
                      borderBottom: "1px solid #E5E7EB",
                      cursor: submittal.alreadyAdded ? "default" : "pointer",
                      opacity: submittal.alreadyAdded ? 0.65 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked || submittal.alreadyAdded}
                      disabled={submittal.alreadyAdded}
                      onChange={() =>
                        setSubmittalSelectedIds((previous) => {
                          const next = new Set(previous);
                          checked
                            ? next.delete(submittal.id)
                            : next.add(submittal.id);
                          return next;
                        })
                      }
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 7,
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>
                          {submittal.number}
                        </strong>
                        <span style={{ fontSize: 13 }}>{submittal.title}</span>
                        {submittal.alreadyAdded && (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#166534",
                              background: "#DCFCE7",
                              padding: "2px 6px",
                              borderRadius: 10,
                            }}
                          >
                            {t("Already added", "Ya añadido")}
                          </span>
                        )}
                      </div>
                      {submittal.description &&
                        submittal.description !== submittal.title && (
                          <div
                            style={{
                              fontSize: 12,
                              color: "#4B5563",
                              marginTop: 3,
                              overflowWrap: "anywhere",
                            }}
                          >
                            {submittal.description}
                          </div>
                        )}
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 10,
                          fontSize: 11,
                          color: "#6B7280",
                          marginTop: 5,
                        }}
                      >
                        <span>
                          {t("Floor / area", "Piso / área")}:{" "}
                          {submittal.floor || "?"}
                        </span>
                        <span>
                          {t("Discipline", "Disciplina")}:{" "}
                          {submittal.discipline || "?"}
                        </span>
                        <span>
                          {t("Status", "Estado")}:{" "}
                          {configuredStateLabel("submittal_status", submittal.status)}
                        </span>
                        <span>
                          {t("Responsible", "Responsable")}:{" "}
                          {submittal.responsible || "?"}
                        </span>
                        <span>
                          {t("Deadline", "Fecha límite")}:{" "}
                          {submittal.deadline
                            ? new Date(submittal.deadline).toLocaleDateString()
                            : "?"}
                        </span>
                      </div>
                    </div>
                  </label>
                );
              })}
          </div>
          <div
            style={{
              padding: 16,
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: 8,
              borderTop: "1px solid #E5E7EB",
            }}
          >
            <button
              className="btn btn-outline"
              onClick={closeSubmittalSelector}
            >
              {t("Cancel", "Cancelar")}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void addSelectedSubmittals()}
              disabled={!submittalSelectedIds.size || submittalSaving}
            >
              {submittalSaving
                ? t("Adding?", "Añadiendo?")
                : t(
                    `Add Selected (${submittalSelectedIds.size})`,
                    `Añadir seleccionados (${submittalSelectedIds.size})`,
                  )}
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const buildNotes = () => {
    const parts: string[] = [];
    const agenda = agendaItems.filter(Boolean);
    if (agenda.length)
      parts.push(
        "AGENDA:\n" + agenda.map((a, i) => `${i + 1}. ${a}`).join("\n"),
      );
    const att = attendees.filter((a) => a.fullName);
    if (att.length)
      parts.push(
        "ATTENDEES:\n" +
          att
            .map(
              (a) =>
                `${a.trade} | ${a.company} | ${a.fullName} | ${a.role} | ${a.email} | ${a.phone}`,
            )
            .join("\n"),
      );
    const rfiRows = rfis.filter((r) => r.description);
    if (rfiRows.length)
      parts.push(
        "RFIS:\n" +
          rfiRows
            .map(
              (r) =>
                `${r.rfiNumber} | ${r.description} | ${r.status} | ${r.responsible}`,
            )
            .join("\n"),
      );
    const delRows = deliverables.filter(
      (d) => d.description || d.plumbing || d.hvac,
    );
    if (delRows.length)
      parts.push(
        "DELIVERABLES:\n" +
          delRows
            .map(
              (d) =>
                `${d.floor} | ${d.description} | PL:${d.plumbing} | HVAC:${d.hvac} | FP:${d.fireProt} | ELE:${d.electrical} | DEADLINE:${d.deadline}`,
            )
            .join("\n"),
      );
    const vpRows = viewpoints.filter((v) => v.description);
    if (vpRows.length)
      parts.push(
        "VIEWPOINTS:\n" +
          vpRows
            .map(
              (v) =>
                `${v.floor} | ${v.responsible} | ${v.viewpoint} | ${v.description} | ${v.deadline}`,
            )
            .join("\n"),
      );
    return parts.join("\n\n");
  };

  const validateMeetingForm = () => {
    const nextErrors: Record<string, string> = {};
    if (!title.trim())
      nextErrors.title = t(
        "Enter a meeting title before saving.",
        "Ingrese un título de reunión antes de guardar.",
      );
    if (!meetingDate)
      nextErrors.meetingDate = t(
        "Choose the meeting date before saving.",
        "Seleccione la fecha de la reunión antes de guardar.",
      );
    const incompleteAttendeeIndex = attendees.findIndex(
      (attendee) =>
        !attendee.fullName.trim() &&
        !![
          attendee.company,
          attendee.role,
          attendee.email,
          attendee.phone,
        ].find((value) => value?.trim()),
    );
    if (incompleteAttendeeIndex >= 0)
      nextErrors.attendees = t(
        `Attendee row ${incompleteAttendeeIndex + 1} needs a name, or clear the row.`,
        `La fila de asistente ${incompleteAttendeeIndex + 1} necesita nombre, o limpie la fila.`,
      );
    return nextErrors;
  };

  const showValidationErrors = (nextErrors: Record<string, string>) => {
    const messages = Object.values(nextErrors);
    setFieldErrors(nextErrors);
    setValidationSummary(messages);
    setError(messages.join(" "));
    window.setTimeout(() => {
      if (nextErrors.title) titleInputRef.current?.focus();
      else if (nextErrors.meetingDate) meetingDateInputRef.current?.focus();
      else bottomValidationRef.current?.focus();
      bottomValidationRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 0);
  };

  const saveMeeting = async () => {
    if(canonicalSaveLock.current||draftDiscardLock.current||!draftLoaded)return;
    const nextErrors = validateMeetingForm();
    if (Object.keys(nextErrors).length) {
      showValidationErrors(nextErrors);
      return;
    }
    canonicalSaveLock.current=true;draftOperationEpoch.current++;setDraftLoaded(false);
    const scope=draftContext.current;
    setSaving(true);
    setError("");
    setValidationSummary([]);
    setFieldErrors({});
    try {
      try{await draftSaveChain.current;}catch{setDraftStatus("failed");}
      const dateTime = `${meetingDate}T${meetingTime}:00`;
      const notes = buildNotes();
      const body = {
        title,
        meeting_date: dateTime,
        location,
        notes,
        ai_summary: aiSummaryText || undefined,
        expected_updated_at: editingMeeting?.updatedAt,
        attendees: attendees
          .filter((a) => a.fullName)
          .map((a) => ({
            full_name: a.fullName,
            company_id: a.companyId || undefined,
            directory_entry_id: a.directoryEntryId || undefined,
            company: a.company,
            role: a.role,
            external_email: a.email || undefined,
          })),
        rfi_ids: selectedRfis.map((rfi) => rfi.rfiId),
        submittal_ids: selectedSubmittals.map(
          (submittal) => submittal.submittalId,
        ),
        lens_viewpoint_ids: selectedLensViewpoints.map(
          (viewpoint) => viewpoint.lensViewpointId,
        ),
      };
      const r = await fetch(
        editingMeeting
          ? `${API}/projects/${projectId}/meetings/${editingMeeting.id}`
          : `${API}/projects/${projectId}/meetings`,
        {
          method: editingMeeting ? "PATCH" : "POST",
          headers: editingMeeting
            ? headers
            : { ...headers, "Idempotency-Key": createIdempotencyKeyRef.current },
          body: JSON.stringify(body),
        },
      );
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        const message =
          d.error === "meeting_stale_update"
            ? t(
                "This Meeting changed after you opened it. Reload and review before saving.",
                "Esta Reunión cambió después de abrirla. Recargue y revise antes de guardar.",
              )
            : d.error ||
              t("Error saving Meeting.", "Error al guardar la Reunión.");
        showValidationErrors({ server: message });
        return;
      }
      if(scope!==draftContext.current)return;
      draftReadSequence.current++;
      await loadMeetings();
      if (!editingMeeting)
        createIdempotencyKeyRef.current = `meeting-${crypto.randomUUID()}`;
      setView("list");
    } catch {
      if(scope===draftContext.current)setError(t("Meeting save could not be confirmed. Your form is preserved; retry saving.","No se pudo confirmar el guardado. Se conserva el formulario; reintente guardar."));
    } finally {
      canonicalSaveLock.current=false;setSaving(false);setDraftLoaded(true);
    }
  };

  useEffect(() => {
    summaryRequestEpoch.current++;
    summaryRequestLock.current = false;
    setAiLoading(false);
    return () => { summaryRequestEpoch.current++; };
  }, [projectId, token, editingMeeting?.id]);
  const generateAISummary = async () => {
    if (!token || !canWrite || summaryRequestLock.current) return;
    if (!editingMeeting) {
      setError(t("Save this meeting, then reopen it to generate a summary from its saved notes.", "Guarde esta reunión y vuelva a abrirla para generar un resumen de sus notas guardadas."));
      return;
    }
    const scope = ++summaryRequestEpoch.current;
    const meetingId = editingMeeting.id;
    summaryRequestLock.current = true;
    setAiLoading(true);
    setError("");
    try {
      const response = await fetch(
        `${API}/projects/${projectId}/meetings/${meetingId}/ai-summary`,
        { method: "POST", headers, body: JSON.stringify({expected_updated_at:editingMeeting.updatedAt}) },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : t("The summary provider is unavailable. Your saved meeting was not duplicated.", "El proveedor de resúmenes no está disponible. No se duplicó su reunión guardada."));
      if (typeof body.summary !== "string") throw new Error(t("The summary response could not be verified. Reopen the saved meeting.", "No se pudo verificar el resumen. Vuelva a abrir la reunión guardada."));
      if (scope !== summaryRequestEpoch.current) return;
      if(body.meeting?.id!==meetingId||body.meeting?.projectId!==projectId||typeof body.meeting?.updatedAt!=="string"||!Number.isFinite(Date.parse(body.meeting.updatedAt)))throw new Error(t("The saved summary version could not be verified. Reopen this meeting before saving.","No se verificó la versión guardada del resumen. Reabra la reunión antes de guardar."));
      setEditingMeeting(current => current?.id===meetingId?{...current,updatedAt:body.meeting.updatedAt}:current);
      setAiSummaryText(body.summary);
      await loadMeetings();
    } catch (error) {
      if (scope === summaryRequestEpoch.current) setError(error instanceof Error ? error.message : t("Summary could not be generated. Retry after checking the provider.", "No se pudo generar el resumen. Revise el proveedor y reintente."));
    } finally {
      if (scope === summaryRequestEpoch.current) { summaryRequestLock.current = false; setAiLoading(false); }
    }
  };

  const updateActionItem = async (id: number, status: string) => {
    if (!token || !canWrite || actionSaveLock.current) return;
    const scope = meetingScope.current;
    actionSaveLock.current = true;
    setActionSaving(true);
    try {
      await updateMeetingActionItem({ projectId, token }, id, status);
      if (scope === meetingScope.current) await loadMeetings();
    } catch (error) {
      if (scope === meetingScope.current) setError(t("Action update could not be confirmed. Reload the saved action before retrying.", "No se pudo confirmar la actualización. Recargue la acción guardada antes de reintentar."));
    } finally { actionSaveLock.current = false; setActionSaving(false); }
  };

  const openActions = actionItems.filter(
    (a) => a.status !== "completed" && a.status !== "cancelled",
  );
  const overdueActions = actionItems.filter((a) => a.isOverdue);

  const SectionHeader = ({
    label,
    sectionKey,
  }: {
    label: string;
    sectionKey: string;
  }) => (
    <div
      onClick={() => toggleSection(sectionKey)}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        background: "#1E3A5F",
        color: "white",
        padding: "8px 14px",
        borderRadius: expandedSections[sectionKey] ? "8px 8px 0 0" : 8,
        cursor: "pointer",
        marginBottom: expandedSections[sectionKey] ? 0 : 8,
        userSelect: "none",
      }}
    >
      <span
        style={{
          fontWeight: 700,
          fontSize: 13,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {label}
      </span>
      {expandedSections[sectionKey] ? (
        <ChevronUp size={14} />
      ) : (
        <ChevronDown size={14} />
      )}
    </div>
  );

  if (view === "list" || view === "actions")
    return (
      <div className="tab-content-wrapper">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 12,
            alignItems: "center",
            marginBottom: 20,
          }}
        >
          <div>
            <h2 style={{ fontWeight: 700, fontSize: 18, margin: 0 }}>
              {t("Meeting Minutes", "Actas de Reunión")}
            </h2>
            <p style={{ margin: "4px 0 0", color: "#6B7280", fontSize: 13 }}>
              {t(
                "Record meetings, track deliverables, and manage action items",
                "Registra reuniones, entregables y acciones",
              )}
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <MeetingCurrentViewExports projectId={projectId} token={token} lang={lang} view={view==="actions"?"actions":"meetings"} />
            <MeetingDocumentImport projectId={projectId} token={token} lang={lang} canWrite={canWrite} onImported={loadMeetings} />
            {canWrite && (
              <button
                className="btn btn-primary"
                onClick={openNew}
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <Plus size={14} /> {t("New Meeting", "Nueva Reunión")}
              </button>
            )}
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns:
              "repeat(auto-fit, minmax(min(150px, 100%), 1fr))",
            gap: 12,
            marginBottom: 20,
          }}
        >
          {[
            {
              label: t("Total Meetings", "Total Reuniones"),
              value: meetings.length,
              color: "#1D4ED8",
            },
            {
              label: t("Open Actions", "Acciones Abiertas"),
              value: openActions.length,
              color: "#D97706",
            },
            {
              label: t("Overdue", "Vencidas"),
              value: overdueActions.length,
              color: overdueActions.length > 0 ? "#DC2626" : "#16A34A",
            },
            {
              label: t("Completed", "Completadas"),
              value: actionItems.filter((a) => a.status === "completed").length,
              color: "#16A34A",
            },
          ].map((s) => (
            <div
              key={s.label}
              style={{
                background: "white",
                border: "1px solid #E5E7EB",
                borderRadius: 10,
                padding: "14px 18px",
                minWidth: 0,
              }}
            >
              <div style={{ fontSize: 24, fontWeight: 800, color: s.color }}>
                {s.value}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: "#6B7280",
                  marginTop: 2,
                  overflowWrap: "anywhere",
                }}
              >
                {s.label}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button
            className={`btn btn-sm ${view === "list" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setView("list")}
          >
            <ClipboardList size={13} style={{ marginRight: 4 }} />
            {t("Meetings", "Reuniones")}
          </button>
          <button
            className={`btn btn-sm ${view === "actions" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setView("actions")}
          >
            <CheckCircle2 size={13} style={{ marginRight: 4 }} />
            {t("Action Items", "Acciones")}{" "}
            {openActions.length > 0 && `(${openActions.length})`}
          </button>
        </div>

        {loading && (
          <div style={{ color: "#6B7280", padding: 40, textAlign: "center" }}>
            {t("Loading...", "Cargando...")}
          </div>
        )}

        {!loading &&
          view === "list" &&
          (meetings.length === 0 ? (
            <div style={{ textAlign: "center", padding: 60, color: "#9CA3AF" }}>
              <ClipboardList
                size={40}
                color="#D1D5DB"
                style={{ display: "block", margin: "0 auto 12px" }}
              />
              <div style={{ fontWeight: 600 }}>
                {t(
                  "No meetings recorded yet",
                  "Sin reuniones registradas aún",
                )}
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {meetings.map((m) => (
                <div
                  key={m.id}
                  data-meeting-id={m.id}
                  style={{
                    background: "white",
                    border: "1px solid #E5E7EB",
                    borderRadius: 10,
                    padding: 16,
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 10,
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <div style={{ flex: "1 1 260px" }}>
                    <div
                      style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}
                    >
                      {m.title}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "#6B7280",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 12,
                      }}
                    >
                      <span>
                        <Calendar size={11} style={{ marginRight: 3 }} />
                        {new Date(m.meetingDate).toLocaleDateString()}{" "}
                        {new Date(m.meetingDate).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      {m.location && (
                        <span>
                          <MapPin size={11} style={{ marginRight: 3 }} />
                          {m.location}
                        </span>
                      )}
                      <span>
                        <Users size={11} style={{ marginRight: 3 }} />
                        {m.attendeeCount} {t("attendees", "asistentes")}
                      </span>
                      <span>
                        <CheckCircle2 size={11} style={{ marginRight: 3 }} />
                        {m.openActionItems} {t("open", "abiertas")}
                      </span>
                    </div>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      alignItems: "flex-start",
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      aria-label={t("Meeting lifecycle", "Ciclo de la reunión")}
                      style={{fontSize:11,fontWeight:800,padding:"6px 9px",borderRadius:999,background:"#E0E7FF",color:"#3730A3"}}
                    >
                      {lifecycleLabel(m.lifecycleStatus)}
                    </span>
                    {canWrite && m.lifecycleStatus === "draft_agenda" && (
                      <button className="btn btn-sm btn-primary" disabled={publicationSaving === m.id} onClick={() => void publishMeeting(m, "agenda")}>
                        {t("Publish Agenda", "Publicar Agenda")}
                      </button>
                    )}
                    {canWrite && m.lifecycleStatus === "published_agenda" && (
                      <button className="btn btn-sm btn-primary" disabled={publicationSaving === m.id} onClick={() => void changeMeetingLifecycle(m, "in_progress")}>
                        {t("Start Meeting", "Iniciar Reunión")}
                      </button>
                    )}
                    {canWrite && m.lifecycleStatus === "in_progress" && (
                      <button className="btn btn-sm btn-primary" disabled={publicationSaving === m.id} onClick={() => void changeMeetingLifecycle(m, "draft_minutes")}>
                        {t("Complete Meeting", "Completar Reunión")}
                      </button>
                    )}
                    {canWrite && m.lifecycleStatus === "draft_minutes" && (
                      <button className="btn btn-sm btn-primary" disabled={publicationSaving === m.id} onClick={() => void publishMeeting(m, "minutes")}>
                        {t("Publish Minutes", "Publicar Acta")}
                      </button>
                    )}
                    {canWrite && (
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={actionSaving}
                        onClick={() => void createNextMeeting(m)}
                      >
                        <Plus size={13} style={{ marginRight: 4 }} />
                        {t("Create Next", "Crear Próxima")}
                      </button>
                    )}
                    {canWrite && (
                      <button
                        className="btn btn-sm btn-outline"
                        onClick={() => void openEditMeeting(m)}
                      >
                        {t("Edit Meeting", "Editar Reunión")}
                      </button>
                    )}
                    <div
                      aria-label={t(
                        "Meeting report actions",
                        "Acciones de reporte de reunión",
                      )}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        maxWidth: 330,
                        padding: 8,
                        border: "1px solid #DBEAFE",
                        borderRadius: 10,
                        background: "#F8FAFC",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          letterSpacing: "0.04em",
                          textTransform: "uppercase",
                          color: "#1D4ED8",
                        }}
                      >
                        {t(
                          "Generate Meeting Minutes Report",
                          "Generar reporte de actas",
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: "#475569" }}>
                        {meetingReportScopeLabel(m)}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={() => downloadMeetingPdf(m)}
                          title={meetingReportHelp}
                          aria-label={t(
                            "Generate meeting minutes PDF report",
                            "Generar reporte PDF de actas",
                          )}
                        >
                          <Download size={12} style={{ marginRight: 4 }} />
                          {t("Meeting Minutes PDF", "PDF de Actas")}
                        </button>
                      </div>
                      <div style={{ fontSize: 11, color: "#64748B" }}>
                        {t(
                          "PDF is the formal minutes artifact. Registers and linked records remain available in their source modules.",
                          "El PDF es el documento formal de actas. Los registros y vínculos permanecen disponibles en sus módulos de origen.",
                        )}
                      </div>
                    </div>
                    {canWrite && (
                      <button
                        className="btn btn-sm btn-outline"
                        onClick={() => openRfiSelector(m.id)}
                      >
                        <Plus size={12} style={{ marginRight: 4 }} />
                        {t("Add Existing RFI", "Añadir RFI existente")}
                      </button>
                    )}
                    {canWrite && (
                      <button
                        className="btn btn-sm btn-outline"
                        onClick={() => openSubmittalSelector(m.id)}
                      >
                        <Plus size={12} style={{ marginRight: 4 }} />
                        {t(
                          "Add from Submittal Log",
                          "Añadir desde el Registro de Submittals",
                        )}
                      </button>
                    )}
                    {canWrite && !!m.linkedSubmittals?.length && (
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => void openScheduleDialog(m)}
                      >
                        <Calendar size={12} style={{ marginRight: 4 }} />
                        {t(
                          "Create Schedule Bucket",
                          "Crear grupo de planificacion",
                        )}
                      </button>
                    )}
                    {canWrite && (
                      <button
                        title={t("Delete meeting", "Eliminar reunión")}
                        onClick={() =>
                          setDeleteTarget({ id: m.id, label: m.title })
                        }
                        style={{
                          padding: "5px 9px",
                          border: "1px solid #FECACA",
                          borderRadius: 6,
                          background: "#FEF2F2",
                          color: "#DC2626",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  <div style={{flexBasis:"100%"}}>
                    <button className="btn btn-sm btn-outline" onClick={() => void togglePublicationHistory(m)}>
                      {publicationHistory[m.id]
                        ? t("Hide publication history", "Ocultar historial de publicación")
                        : t("View publication history", "Ver historial de publicación")}
                    </button>
                    {publicationHistoryError[m.id] && <div role="alert" style={{fontSize:12,color:"#B91C1C",marginTop:6}}>{publicationHistoryError[m.id]}</div>}
                    {publicationHistory[m.id] && (
                      <div aria-label={t("Immutable publication history", "Historial inmutable de publicaciones")} style={{display:"grid",gap:6,marginTop:8}}>
                        {publicationHistory[m.id]!.length === 0 ? (
                          <div style={{fontSize:12,color:"#64748B"}}>{t("No agenda or minutes have been published yet.", "Aún no se publicó agenda ni acta.")}</div>
                        ) : publicationHistory[m.id]!.map((publication) => (
                          <div key={publication.id} style={{fontSize:12,padding:8,border:"1px solid #E2E8F0",borderRadius:8,background:"#F8FAFC"}}>
                            <strong>{publication.kind === "agenda" ? t("Agenda", "Agenda") : t("Minutes", "Acta")} v{publication.version}</strong>
                            {" · "}{new Date(publication.publishedAt).toLocaleString()}
                            {" · "}{t("Evidence", "Evidencia")}: <code>{publication.snapshotSha256.slice(0, 12)}</code>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {canWrite && <MeetingActionCreate projectId={projectId} meetingId={m.id} members={memberList} onSaved={loadMeetings} />}
                  {!!m.linkedRfis?.length && (
                    <div style={{ flexBasis: "100%", display: "grid", gap: 8 }}>
                      {m.linkedRfis.map((rfi) => (
                        <div
                          key={rfi.rfiId}
                          style={{
                            border: "1px solid #DBEAFE",
                            background: "#F8FAFC",
                            borderRadius: 8,
                            padding: 10,
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 10,
                            alignItems: "center",
                          }}
                        >
                          <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>
                              {rfi.rfiNumber} · {rfi.title}
                            </div>
                            <div
                              style={{
                                display: "flex",
                                gap: 8,
                                flexWrap: "wrap",
                                marginTop: 4,
                              }}
                            >
                              <select
                                value={rfi.currentStatus || rfi.status}
                                onChange={(event) =>
                                  void updateCanonicalRfiFromMeeting(rfi, {
                                    status: event.target.value,
                                  })
                                }
                                disabled={
                                  !canWrite ||
                                  rfiControlSaving[rfi.rfiId] === "saving"
                                }
                                style={{ fontSize: 11, padding: "3px 6px" }}
                              >
                                {rfiStatusOptions.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {getLabel("rfi_status", option.value)}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={rfi.assignedToId || ""}
                                onChange={(event) =>
                                  void updateCanonicalRfiFromMeeting(rfi, {
                                    assignedToId: event.target.value
                                      ? Number(event.target.value)
                                      : undefined,
                                  })
                                }
                                disabled={
                                  !canWrite ||
                                  rfiControlSaving[rfi.rfiId] === "saving"
                                }
                                style={{ fontSize: 11, padding: "3px 6px" }}
                              >
                                <option value="">
                                  {rfi.currentResponsible ||
                                    rfi.responsible ||
                                    t("Responsible", "Responsable")}
                                </option>
                                {memberList.map((member) => (
                                  <option key={member.userId} value={member.userId}>
                                    {member.userFullName} -{" "}
                                    {member.userCompanyName || member.userEmail}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {rfiControlErrors[rfi.rfiId] && (
                              <div role="alert" style={{ fontSize: 11, color: "#B91C1C", marginTop: 4 }}>
                                {rfiControlErrors[rfi.rfiId]}
                              </div>
                            )}
                          </div>
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() => openOriginalRfi(rfi.rfiId)}
                          >
                            <ExternalLink
                              size={12}
                              style={{ marginRight: 4 }}
                            />
                            {t("View RFI", "Ver RFI")}
                          </button>
                          {canWrite && (
                            <button
                              className="btn btn-sm btn-outline"
                              onClick={() =>
                                void removeMeetingRfi(m.id, rfi.rfiId)
                              }
                            >
                              {t("Remove link", "Quitar enlace")}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!m.linkedSubmittals?.length && (
                    <div style={{ flexBasis: "100%", display: "grid", gap: 8 }}>
                      {m.linkedSubmittals.map((submittal) => (
                        <div
                          key={submittal.submittalId}
                          style={{
                            border: "1px solid #C7D2FE",
                            background: "#F8FAFC",
                            borderRadius: 8,
                            padding: 10,
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 10,
                            alignItems: "center",
                          }}
                        >
                          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>
                              {submittal.number} · {submittal.title}
                            </div>
                            {submittal.description &&
                              submittal.description !== submittal.title && (
                                <div
                                  style={{
                                    fontSize: 12,
                                    color: "#4B5563",
                                    marginTop: 2,
                                  }}
                                >
                                  {submittal.description}
                                </div>
                              )}
                            <div
                              style={{
                                fontSize: 11,
                                color: "#6B7280",
                                marginTop: 4,
                              }}
                            >
                              {[
                                submittal.floor,
                                submittal.discipline,
                                humanLabel(submittal.status),
                                submittal.responsible,
                                submittal.deadline
                                  ? new Date(
                                      submittal.deadline,
                                    ).toLocaleDateString()
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          </div>
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() =>
                              openOriginalSubmittal(submittal.submittalId)
                            }
                          >
                            <ExternalLink
                              size={12}
                              style={{ marginRight: 4 }}
                            />
                            {t(
                              "Open Original Submittal",
                              "Abrir Submittal original",
                            )}
                          </button>
                          {canWrite && (
                            <button
                              className="btn btn-sm btn-outline"
                              onClick={() =>
                                void removeMeetingSubmittal(
                                  m.id,
                                  submittal.submittalId,
                                )
                              }
                            >
                              {t("Remove link", "Quitar enlace")}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!m.linkedLensViewpoints?.length && (
                    <div style={{ flexBasis: "100%", display: "grid", gap: 8 }}>
                      {m.linkedLensViewpoints.map((viewpoint) => (
                        <div
                          key={viewpoint.lensViewpointId}
                          style={{
                            border: "1px solid #DDD6FE",
                            background: "#FAF5FF",
                            borderRadius: 8,
                            padding: 10,
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 10,
                            alignItems: "center",
                          }}
                        >
                          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>
                              {viewpoint.code} ·{" "}
                              {viewpoint.note ||
                                t("Lens Viewpoint", "Punto de vista Lens")}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "#6B7280",
                                marginTop: 4,
                              }}
                            >
                              {[
                                viewpoint.floor,
                                viewpoint.trade,
                                humanLabel(viewpoint.status),
                                viewpoint.responsible,
                                `${t("Revision", "Revisión")} ${viewpoint.revisionNumber}`,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          </div>
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() =>
                              openOriginalLensViewpoint(
                                viewpoint.lensViewpointId,
                              )
                            }
                          >
                            <ExternalLink
                              size={12}
                              style={{ marginRight: 4 }}
                            />
                            {t(
                              "Open Lens Next Working View",
                              "Abrir Vista de trabajo de Lens Next",
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!m.legacyRfis?.length && (
                    <div
                      style={{
                        flexBasis: "100%",
                        padding: 10,
                        border: "1px dashed #D1D5DB",
                        borderRadius: 8,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: "#6B7280",
                          marginBottom: 5,
                        }}
                      >
                        {t(
                          "Legacy manual RFI notes",
                          "Notas RFI manuales anteriores",
                        )}
                      </div>
                      {m.legacyRfis.map((row, index) => (
                        <div
                          key={`${row.rfiNumber}-${index}`}
                          style={{ fontSize: 12 }}
                        >
                          {[
                            row.rfiNumber,
                            row.description,
                            row.status,
                            row.responsible,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!m.legacyDeliverables?.length && (
                    <div
                      style={{
                        flexBasis: "100%",
                        padding: 10,
                        border: "1px dashed #D1D5DB",
                        borderRadius: 8,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: "#6B7280",
                          marginBottom: 5,
                        }}
                      >
                        {t(
                          "Legacy manual Deliverable notes",
                          "Notas manuales anteriores de Entregables",
                        )}
                      </div>
                      {m.legacyDeliverables.map((row, index) => (
                        <div
                          key={`${row.raw}-${index}`}
                          style={{ fontSize: 12, overflowWrap: "anywhere" }}
                        >
                          {row.raw}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!m.scheduleBuckets?.length && (
                    <div style={{ flexBasis: "100%", display: "grid", gap: 8 }}>
                      {m.scheduleBuckets.map((bucket) => (
                        <div
                          key={bucket.id}
                          style={{
                            border: "1px solid #A7F3D0",
                            background: "#F0FDF4",
                            borderRadius: 8,
                            padding: 10,
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 10,
                            alignItems: "center",
                          }}
                        >
                          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 800 }}>
                              {t("Schedule Bucket", "Grupo de planificacion")}:{" "}
                              {bucket.bucketName}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "#166534",
                                marginTop: 4,
                              }}
                            >
                              {t("Tasks", "Tareas")}:{" "}
                              {bucket.tasks?.length ?? 0} -{" "}
                              {t("Last outcome", "Ultimo resultado")}:{" "}
                              {bucket.summary?.created ?? 0}{" "}
                              {t("created", "creadas")},{" "}
                              {bucket.summary?.linked ?? 0}{" "}
                              {t("linked", "enlazadas")},{" "}
                              {bucket.summary?.updated ?? 0}{" "}
                              {t("updated", "actualizadas")},{" "}
                              {bucket.summary?.skipped ?? 0}{" "}
                              {t("skipped", "omitidas")}
                            </div>
                          </div>
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() =>
                              window.location.assign(bucket.openPath)
                            }
                          >
                            <ExternalLink
                              size={12}
                              style={{ marginRight: 4 }}
                            />
                            {t(
                              "Open Schedule Bucket",
                              "Abrir grupo de planificacion",
                            )}
                          </button>
                          {canWrite && (
                            <button
                              className="btn btn-sm btn-outline"
                              onClick={() =>
                                void syncScheduleBucket(m.id, bucket.id)
                              }
                            >
                              <RefreshCw size={12} style={{ marginRight: 4 }} />
                              {t("Sync Schedule Bucket", "Sincronizar grupo")}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <MeetingClashesPanel
                    projectId={projectId}
                    meetingId={m.id}
                    links={m.linkedClashes ?? []}
                    canWrite={canWrite}
                    reload={loadMeetings}
                  />
                  {!!m.legacyViewpoints?.length && (
                    <div
                      style={{
                        flexBasis: "100%",
                        padding: 10,
                        border: "1px dashed #D1D5DB",
                        borderRadius: 8,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: "#6B7280",
                          marginBottom: 5,
                        }}
                      >
                        {t(
                          "Legacy manual Viewpoint / Clash rows",
                          "Filas manuales anteriores de Viewpoints / Clashes",
                        )}
                      </div>
                      {m.legacyViewpoints.map((row, index) => (
                        <div
                          key={`${row.raw}-${index}`}
                          style={{ fontSize: 12, overflowWrap: "anywhere" }}
                        >
                          {row.raw}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}

        {scheduleDialogMeeting && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t(
              "Create Schedule Bucket",
              "Crear grupo de planificacion",
            )}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1200,
              background: "rgba(15,23,42,0.58)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 12,
            }}
          >
            <div
              style={{
                background: "white",
                borderRadius: 12,
                width: "min(920px, calc(100vw - 24px))",
                maxHeight: "calc(100vh - 24px)",
                overflow: "auto",
                boxShadow: "0 24px 80px rgba(0,0,0,.25)",
              }}
            >
              <div
                style={{
                  padding: 16,
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  borderBottom: "1px solid #E5E7EB",
                }}
              >
                <div>
                  <div style={{ fontSize: 17, fontWeight: 900 }}>
                    {t(
                      "Create Schedule Bucket",
                      "Crear grupo de planificacion",
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: "#6B7280", marginTop: 3 }}>
                    {t(
                      "Review linked Submittals, choose Create/Link/Update behavior, then create traceable Schedule tasks.",
                      "Revise Submittals enlazados, elija Crear/Enlazar/Actualizar y cree tareas trazables.",
                    )}
                  </div>
                </div>
                <button
                  aria-label={t("Close", "Cerrar")}
                  onClick={() => setScheduleDialogMeeting(null)}
                  style={{
                    border: 0,
                    background: "transparent",
                    cursor: "pointer",
                    padding: 6,
                  }}
                >
                  <X size={18} />
                </button>
              </div>
              <div
                style={{
                  padding: 16,
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                  gap: 10,
                }}
              >
                <label>
                  <span className="label">
                    {t("Bucket name", "Nombre del grupo")}
                  </span>
                  <input
                    className="input"
                    value={scheduleForm.bucketName}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        bucketName: e.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  <span className="label">
                    {t("General deadline", "Fecha limite general")}
                  </span>
                  <input
                    className="input"
                    type="date"
                    value={scheduleForm.generalDeadline}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        generalDeadline: e.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  <span className="label">
                    {t(
                      "Target Schedule / Sprint",
                      "Cronograma / Sprint destino",
                    )}
                  </span>
                  <select
                    className="input"
                    value={scheduleForm.targetBucketId}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        targetBucketId: e.target.value,
                      }))
                    }
                  >
                    <option value="">
                      {t("Create named bucket", "Crear grupo con este nombre")}
                    </option>
                    {scheduleBuckets.map((bucket) => (
                      <option key={bucket.id} value={bucket.id}>
                        {bucket.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="label">
                    {t("Default responsible", "Responsable por defecto")}
                  </span>
                  <select
                    className="input"
                    value={scheduleForm.responsibleUserId}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        responsibleUserId: e.target.value,
                        responsibleCompany:
                          memberList.find(
                            (m) => String(m.userId) === e.target.value,
                          )?.userCompanyName || f.responsibleCompany,
                      }))
                    }
                  >
                    <option value="">
                      {t("Needs user review", "Requiere revision")}
                    </option>
                    {memberList.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.userFullName} - {m.userCompanyName || m.userEmail}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="label">
                    {t("Responsible company", "Empresa responsable")}
                  </span>
                  <input
                    className="input"
                    list="meeting-schedule-companies"
                    value={scheduleForm.responsibleCompany}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        responsibleCompany: e.target.value,
                      }))
                    }
                  />
                  <datalist id="meeting-schedule-companies">
                    {uniqueCompanies.map((company) => (
                      <option key={company} value={company} />
                    ))}
                  </datalist>
                </label>
                <label>
                  <span className="label">{t("Include", "Incluir")}</span>
                  <select
                    className="input"
                    value={scheduleForm.includeMode}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        includeMode: e.target.value,
                      }))
                    }
                  >
                    <option value="all">
                      {t(
                        "All linked Submittals",
                        "Todos los Submittals enlazados",
                      )}
                    </option>
                    <option value="pending">
                      {t(
                        "Only pending meeting actions",
                        "Solo acciones pendientes",
                      )}
                    </option>
                    <option value="selected">
                      {t("Selected only", "Solo seleccionados")}
                    </option>
                  </select>
                </label>
                <label
                  style={{ display: "flex", gap: 8, alignItems: "center" }}
                >
                  <input
                    type="checkbox"
                    checked={scheduleForm.createMissing}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        createMissing: e.target.checked,
                      }))
                    }
                  />
                  {t("Create missing tasks", "Crear tareas faltantes")}
                </label>
                <label
                  style={{ display: "flex", gap: 8, alignItems: "center" }}
                >
                  <input
                    type="checkbox"
                    checked={scheduleForm.linkExisting}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        linkExisting: e.target.checked,
                      }))
                    }
                  />
                  {t("Link existing tasks", "Enlazar tareas existentes")}
                </label>
                <label
                  style={{ display: "flex", gap: 8, alignItems: "center" }}
                >
                  <input
                    type="checkbox"
                    checked={scheduleForm.updateExisting}
                    onChange={(e) =>
                      setScheduleForm((f) => ({
                        ...f,
                        updateExisting: e.target.checked,
                      }))
                    }
                  />
                  {t(
                    "Update existing deadlines/assignments",
                    "Actualizar fechas/asignaciones existentes",
                  )}
                </label>
              </div>
              <div style={{ padding: "0 16px 12px", display: "grid", gap: 8 }}>
                {(scheduleDialogMeeting.linkedSubmittals ?? []).map((link) => (
                  <label
                    key={link.id || link.submittalId}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "flex-start",
                      padding: 8,
                      border: "1px solid #E5E7EB",
                      borderRadius: 8,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={scheduleForm.selectedLinkIds.includes(link.id!)}
                      onChange={(e) =>
                        setScheduleForm((f) => ({
                          ...f,
                          selectedLinkIds: e.target.checked
                            ? [...f.selectedLinkIds, link.id!]
                            : f.selectedLinkIds.filter((id) => id !== link.id),
                        }))
                      }
                    />
                    <span style={{ minWidth: 0 }}>
                      <strong>{link.number}</strong> {link.title}
                      <div style={{ fontSize: 11, color: "#6B7280" }}>
                        {[
                          link.floor,
                          link.discipline,
                          link.responsible ||
                            t("Needs user review", "Requiere revision"),
                          link.deadline
                            ? new Date(link.deadline).toLocaleDateString()
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" - ")}
                      </div>
                    </span>
                  </label>
                ))}
              </div>
              {scheduleError && (
                <div
                  style={{
                    margin: "0 16px 12px",
                    color: "#B91C1C",
                    background: "#FEF2F2",
                    border: "1px solid #FECACA",
                    borderRadius: 8,
                    padding: 10,
                  }}
                >
                  {scheduleError}{" "}
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={() => void loadSchedulePreview()}
                  >
                    {t("Retry", "Reintentar")}
                  </button>
                </div>
              )}
              {schedulePreview && (
                <div
                  style={{
                    margin: "0 16px 12px",
                    border: "1px solid #BFDBFE",
                    background: "#EFF6FF",
                    borderRadius: 8,
                    padding: 10,
                  }}
                >
                  <strong>
                    {schedulePreview.summary.selected}{" "}
                    {t("selected", "seleccionados")}
                  </strong>
                  : {schedulePreview.summary.create}{" "}
                  {t(
                    "new tasks will be created",
                    "tareas nuevas seran creadas",
                  )}
                  , {schedulePreview.summary.link}{" "}
                  {t("existing tasks linked", "tareas existentes enlazadas")},{" "}
                  {schedulePreview.summary.update}{" "}
                  {t("updated", "actualizadas")},{" "}
                  {schedulePreview.summary.skipped} {t("skipped", "omitidas")},{" "}
                  {schedulePreview.summary.conflicts}{" "}
                  {t("need review", "requieren revision")}.
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid #BFDBFE", fontSize: 12, color: "#1E3A5F" }}>
                    {t(
                      "Each follow-up keeps one canonical schedule record. Assigned work appears in My Work from that same record; BIMLog does not create a second task copy.",
                      "Cada seguimiento conserva un solo registro canónico de planificación. El trabajo asignado aparece en Mi trabajo desde ese mismo registro; BIMLog no crea una segunda copia de la tarea.",
                    )}
                  </div>
                </div>
              )}
              <div
                style={{
                  padding: 16,
                  display: "flex",
                  justifyContent: "flex-end",
                  flexWrap: "wrap",
                  gap: 8,
                  borderTop: "1px solid #E5E7EB",
                }}
              >
                <button
                  className="btn btn-outline"
                  onClick={() => setScheduleDialogMeeting(null)}
                >
                  {t("Cancel", "Cancelar")}
                </button>
                <button
                  className="btn btn-outline"
                  disabled={scheduleBusy}
                  onClick={() => void loadSchedulePreview()}
                >
                  {scheduleBusy
                    ? t("Loading...", "Cargando...")
                    : t("Preview", "Vista previa")}
                </button>
                <button
                  className="btn btn-primary"
                  disabled={scheduleBusy || !schedulePreview}
                  onClick={() => void createScheduleBucket()}
                >
                  {scheduleBusy
                    ? t("Creating...", "Creando...")
                    : t(
                        "Create Schedule Bucket",
                        "Crear grupo de planificacion",
                      )}
                </button>
              </div>
            </div>
          </div>
        )}

        {deleteTarget && (
          <DeleteConfirmModal
            open
            onClose={() => setDeleteTarget(null)}
            onDeleted={() => {
              setMeetings((prev) =>
                prev.filter((x) => x.id !== deleteTarget.id),
              );
              setDeleteTarget(null);
            }}
            endpoint={`${API}/projects/${projectId}/meetings/${deleteTarget.id}`}
            entityLabel={`Meeting "${deleteTarget.label}"`}
            warning={t(
              "Attendees and linked items will be removed.",
              "Asistentes y elementos enlazados serán eliminados.",
            )}
          />
        )}

        {successMessage && <p role="status">{successMessage}</p>}
        {actionSaving && <p role="status">{t("Saving action and reloading saved state…", "Guardando acción y recargando estado guardado…")}</p>}
        {error && <div role="alert"><p>{error}</p><button disabled={loading || actionSaving} onClick={() => void loadMeetings()}>{t("Reload saved meetings and actions", "Recargar reuniones y acciones guardadas")}</button></div>}
        {!loading && view === "actions" && (
          <MeetingActionItemsTable
            items={actionItems}
            canWrite={canWrite && !actionSaving}
            statusLabel={statusLabel}
            t={t}
            onComplete={(id) => void updateActionItem(id, "completed")}
          />
        )}
        <RfiSelectorModal />
        <SubmittalSelectorModal />
        <LensSelectorModal />
      </div>
    );

  return (
    <div className="tab-content-wrapper">
      <ReportsReturnBanner projectId={projectId} />
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
          alignItems: "center",
          marginBottom: 20,
        }}
      >
        <div style={{flex:"1 1 220px",minWidth:0,overflowWrap:"anywhere"}}>
          <div
            style={{
              fontSize: 11,
              color: "#6B7280",
              marginBottom: 4,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}
          >
            {editingMeeting
              ? t("Edit Meeting", "Editar Reunión")
              : t("New Meeting", "Nueva Reunión")}
          </div>
          <h2
            style={{
              fontWeight: 800,
              fontSize: 20,
              margin: 0,
              color: "#111827",
            }}
          >
            {title || t("Meeting Minutes", "Actas de Reunión")}
          </h2>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {editingMeeting && (
            <div
              aria-label={t(
                "Meeting report actions",
                "Acciones de reporte de reunión",
              )}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                flexWrap: "wrap",
                padding: "8px 10px",
                border: "1px solid #DBEAFE",
                borderRadius: 10,
                background: "#F8FAFC",
              }}
            >
              <div style={{ minWidth: 180 }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 800,
                    letterSpacing: "0.04em",
                    textTransform: "uppercase",
                    color: "#1D4ED8",
                  }}
                >
                  {t(
                    "Generate Meeting Minutes Report",
                    "Generar reporte de actas",
                  )}
                </div>
                <div style={{ fontSize: 12, color: "#475569" }}>
                  {meetingReportScopeLabel(editingMeeting)}
                </div>
              </div>
              <button
                className="btn btn-outline"
                onClick={() => downloadMeetingPdf(editingMeeting)}
                title={meetingReportHelp}
                aria-label={t(
                  "Generate meeting minutes PDF report",
                  "Generar reporte PDF de actas",
                )}
              >
                <Download size={12} style={{ marginRight: 4 }} />
                {t("Meeting Minutes PDF", "PDF de Actas")}
              </button>
            </div>
          )}
          <button
            className="btn btn-outline"
            onClick={() => {
              if (confirmUnsafeNavigation()) setView("list");
            }}
          >
            {t("Cancel", "Cancelar")}
          </button>
          <button type="button" className="btn btn-outline" disabled={!draftLoaded || draftStatus==="saving"} onClick={()=>void persistMeetingDraftNow()} style={{minHeight:44}}>
            {t("Save draft now","Guardar borrador ahora")}
          </button>

          <button
            className="btn btn-outline"
            onClick={() => void discardMeetingDraft()}
          >
            {t("Discard Draft", "Descartar borrador")}
          </button>
          <button
            className="btn btn-primary"
            onClick={saveMeeting}
            disabled={saving || !draftLoaded}
          >
            {saving
              ? t("Saving?", "Guardando?")
              : editingMeeting
                ? t("Save Changes", "Guardar cambios")
                : t("Save Meeting", "Guardar Reunión")}
          </button>
        </div>
      </div>

      {draftReadError && <div role="alert" style={{padding:12,border:"1px solid #fca5a5",borderRadius:8,marginBottom:12}}>
        {t("Could not restore draft. Saving is paused to protect your saved work.","No se pudo restaurar el borrador. Se pausó el guardado para proteger su trabajo.")}
        <button type="button" className="btn btn-outline" onClick={()=>void loadMeetingDraft(editingMeeting?.id??null,editingMeeting?.updatedAt)} style={{minHeight:44,margin:8}}>{t("Retry draft restore","Reintentar restauración")}</button>
      </div>}
      <div
        role={draftStatus === "failed" ? "alert" : "status"}
        aria-live="polite"
        style={{
          display: "flex",
          justifyContent: "flex-end",
          marginTop: -12,
          marginBottom: 12,
          fontSize: 12,
          color: draftStatus === "failed" ? "#B91C1C" : "#6B7280",
        }}
      >
        {draftStatus === "saving"
          ? t("Saving draft...", "Guardando borrador...")
          : draftStatus === "saved"
            ? `${t("Draft saved", "Borrador guardado")}${draftSavedAt ? ` ${new Date(draftSavedAt).toLocaleTimeString()}` : ""}`
            : draftStatus === "failed"
              ? t(
                  "Save failed - changes not safely stored",
                  "Error al guardar - los cambios no están almacenados de forma segura",
                )
              : ""}
      </div>

      {error && (
        <div
          style={{
            background: "#FEF2F2",
            border: "1px solid #FECACA",
            borderRadius: 8,
            padding: "10px 14px",
            color: "#DC2626",
            fontSize: 13,
            marginBottom: 16,
          }}
        >
          {error}
        </div>
      )}

      <div
        style={{
          background: "white",
          border: "1px solid #E5E7EB",
          borderRadius: 10,
          padding: 16,
          marginBottom: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 12,
            alignItems: "flex-start",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: 90,
              flexShrink: 0,
            }}
          >
            <label
              style={{
                fontSize: 11,
                color: "#6B7280",
                fontWeight: 600,
                textTransform: "uppercase",
                marginBottom: 4,
                display: "block",
              }}
            >
              {t("Meeting #", "Reunión #")}
            </label>
            <input
              className="input"
              value={meetingNumber}
              onChange={(e) => setMeetingNumber(e.target.value)}
              placeholder="01"
              style={{ marginTop: 0 }}
            />
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 2,
              minWidth: 200,
            }}
          >
            <label
              style={{
                fontSize: 11,
                color: "#6B7280",
                fontWeight: 600,
                textTransform: "uppercase",
                marginBottom: 4,
                display: "block",
              }}
            >
              {t("Title", "Título")} *
            </label>
            <input
              ref={titleInputRef}
              className="input"
              required
              aria-invalid={!!fieldErrors.title}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t(
                "e.g. Underground Coordination",
                "ej. Coordinación Subterránea",
              )}
              style={{
                marginTop: 0,
                borderColor: fieldErrors.title ? "#DC2626" : undefined,
              }}
            />
            {fieldErrors.title && (
              <div style={{ color: "#B91C1C", fontSize: 11, marginTop: 3 }}>
                {fieldErrors.title}
              </div>
            )}
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: 150,
              flexShrink: 0,
            }}
          >
            <label
              style={{
                fontSize: 11,
                color: "#6B7280",
                fontWeight: 600,
                textTransform: "uppercase",
                marginBottom: 4,
                display: "block",
              }}
            >
              {t("Date", "Fecha")} *
            </label>
            <input
              ref={meetingDateInputRef}
              className="input"
              type="date"
              required
              aria-invalid={!!fieldErrors.meetingDate}
              value={meetingDate}
              onChange={(e) => setMeetingDate(e.target.value)}
              style={{
                marginTop: 0,
                borderColor: fieldErrors.meetingDate ? "#DC2626" : undefined,
              }}
            />
            {fieldErrors.meetingDate && (
              <div style={{ color: "#B91C1C", fontSize: 11, marginTop: 3 }}>
                {fieldErrors.meetingDate}
              </div>
            )}
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: 120,
              flexShrink: 0,
            }}
          >
            <label
              style={{
                fontSize: 11,
                color: "#6B7280",
                fontWeight: 600,
                textTransform: "uppercase",
                marginBottom: 4,
                display: "block",
              }}
            >
              {t("Time", "Hora")}
            </label>
            <input
              className="input"
              type="time"
              value={meetingTime}
              onChange={(e) => setMeetingTime(e.target.value)}
              style={{ marginTop: 0 }}
            />
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              minWidth: 160,
            }}
          >
            <label
              style={{
                fontSize: 11,
                color: "#6B7280",
                fontWeight: 600,
                textTransform: "uppercase",
                marginBottom: 4,
                display: "block",
              }}
            >
              {t("Location", "Lugar")}
            </label>
            <input
              className="input"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={t(
                "Conference Room / Zoom / Site",
                "Sala / Zoom / Obra",
              )}
              style={{ marginTop: 0 }}
            />
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <SectionHeader label={t("Agenda", "Agenda")} sectionKey="agenda" />
        {expandedSections.agenda && (
          <div
            style={{
              background: "white",
              border: "1px solid #E5E7EB",
              borderTop: "none",
              borderRadius: "0 0 8px 8px",
              padding: 14,
            }}
          >
            {agendaItems.length === 0 && (
              <div style={{ marginBottom: 10, color: "#64748B", fontSize: 12 }}>
                {t("No agenda items yet. Add only the topics this meeting will cover.", "Aún no hay puntos de agenda. Agregue únicamente los temas que tratará esta reunión.")}
              </div>
            )}
            {agendaItems.map((item, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 6,
                }}
              >
                <span
                  style={{
                    fontSize: 12,
                    color: "#6B7280",
                    width: 20,
                    textAlign: "right",
                    flexShrink: 0,
                  }}
                >
                  {i + 1}.
                </span>
                <input
                  className="input"
                  value={item}
                  onChange={(e) => {
                    const a = [...agendaItems];
                    a[i] = e.target.value;
                    setAgendaItems(a);
                  }}
                  placeholder={t(`Agenda item ${i + 1}`, `Punto ${i + 1}`)}
                  style={{ flex: 1 }}
                />
                <button
                  onClick={() =>
                    setAgendaItems(agendaItems.filter((_, j) => j !== i))
                  }
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: "#9CA3AF",
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <button
              className="btn btn-sm btn-outline"
              onClick={() => setAgendaItems([...agendaItems, ""])}
              style={{ marginTop: 4 }}
            >
              <Plus size={12} style={{ marginRight: 4 }} />
              {t("Add Item", "Agregar Punto")}
            </button>
          </div>
        )}
      </div>

      <div style={{ marginBottom: 12 }}>
        <SectionHeader
          label={t("Attendees", "Asistentes")}
          sectionKey="attendees"
        />
        {expandedSections.attendees && (
          <div
            style={{
              background: "white",
              border: "1px solid #E5E7EB",
              borderTop: "none",
              borderRadius: "0 0 8px 8px",
              overflow: "hidden",
            }}
          >
            <MeetingAttendeePasteReview
              canWrite={canWrite}
              existingEmails={attendees.map((attendee) => attendee.email)}
              onConfirm={(rows) => setAttendees((current) => [
                ...current,
                ...rows.map((row) => ({ trade: "", company: row.company, fullName: row.fullName, role: "", email: row.email, phone: "" })),
              ])}
            />
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {[
                    t("Trade", "Oficio"),
                    t("Company", "Empresa"),
                    t("Name", "Nombre"),
                    t("Role", "Rol"),
                    t("Email", "Email"),
                    t("Phone", "Teléfono"),
                    "",
                  ].map((h) => (
                    <th key={h} style={TH_STYLE}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {attendees.map((a, i) => {
                  const people = companyPeople(a.company);
                  const companyListId =
                    `meeting-${projectId}-attendee-${i}-companies`;
                  const isFreeTextPerson =
                    freeTextPersons.includes(i) ||
                    (a.company !== "" && people.length === 0);
                  const selectStyle = {
                    border: "1px solid #D1D5DB",
                    borderRadius: 4,
                    fontSize: 12,
                    padding: "2px 4px",
                    width: "100%",
                    background: "white",
                  } as const;
                  const inputStyle = {
                    border: "none",
                    outline: "none",
                    width: "100%",
                    fontSize: 12,
                    background: "transparent",
                  } as const;
                  return (
                    <Fragment key={i}>
                      <tr style={{ borderBottom: "1px solid #F3F4F6" }}>
                        <MeetingParticipantField
                          label={t("Trade", "Oficio")}
                          value={a.trade}
                          onChange={(value) => {
                            const arr = [...attendees];
                            arr[i] = { ...arr[i], trade: value };
                            setAttendees(arr);
                          }}
                        />
                        <td style={CELL_STYLE}>
                          <input
                            list={companyListId}
                            value={a.company}
                            onChange={(e) => {
                              const typedCompany = e.target.value;
                              const canonicalCompany = companyMap.get(
                                companyKey(typedCompany),
                              );
                              const arr = [...attendees];
                              arr[i] = {
                                ...arr[i],
                                company: canonicalCompany || typedCompany,
                                companyId: canonicalCompany
                                  ? companyIdByName.get(
                                      companyKey(canonicalCompany),
                                    ) || null
                                  : null,
                                directoryEntryId: null,
                                fullName: "",
                                email: "",
                              };
                              setAttendees(arr);
                            }}
                            style={selectStyle}
                            aria-label={t("Company", "Empresa")}
                            placeholder={t(
                              "Select or type a company",
                              "Seleccione o escriba una empresa",
                            )}
                            autoComplete="off"
                          />
                          <datalist id={companyListId}>
                            {uniqueCompanies.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </datalist>
                          <button
                            type="button"
                            onClick={() => {
                              setAddCompanyIndex(
                                addCompanyIndex === i ? null : i,
                              );
                            }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 4,
                              marginTop: 4,
                              padding: "2px 6px",
                              fontSize: 10,
                              borderRadius: 4,
                              border: "1px dashed #2563EB",
                              background:
                                addCompanyIndex === i
                                  ? "#EFF6FF"
                                  : "transparent",
                              cursor: "pointer",
                              color: "#2563EB",
                            }}
                          >
                            <Plus size={11} />
                            {t(
                              "Add company not in list",
                              "Agregar empresa fuera de lista",
                            )}
                          </button>
                        </td>
                        <td style={CELL_STYLE}>
                          {isFreeTextPerson ? (
                            <input
                              value={a.fullName}
                              onChange={(e) => {
                                const arr = [...attendees];
                                arr[i] = {
                                  ...arr[i],
                                  fullName: e.target.value,
                                };
                                setAttendees(arr);
                              }}
                              placeholder={t("Name", "Nombre")}
                              style={inputStyle}
                            />
                          ) : (
                            <select
                              value={a.fullName}
                              onChange={(e) => {
                                const sel = people.find(
                                  (m) => m.userFullName === e.target.value,
                                );
                                const arr = [...attendees];
                                arr[i] = {
                                  ...arr[i],
                                  fullName: e.target.value,
                                  email: sel ? sel.userEmail : arr[i].email,
                                  role: sel ? sel.role || arr[i].role : arr[i].role,
                                  phone: sel
                                    ? (sel as { phone?: string }).phone ||
                                      arr[i].phone
                                    : arr[i].phone,
                                  trade: sel
                                    ? (sel as { trade?: string }).trade ||
                                      arr[i].trade
                                    : arr[i].trade,
                                  directoryEntryId: sel
                                    ? (sel as { directoryEntryId?: number }).directoryEntryId ||
                                      arr[i].directoryEntryId
                                    : arr[i].directoryEntryId,
                                };
                                setAttendees(arr);
                              }}
                              style={selectStyle}
                            >
                              <option value="">
                                {t("Select a person", "Seleccionar una persona")}
                              </option>
                              {people.map((m) => (
                                <option
                                  key={m.userEmail}
                                  value={m.userFullName}
                                >
                                  {m.userFullName}
                                </option>
                              ))}
                              {a.fullName &&
                                !people.some(
                                  (m) => m.userFullName === a.fullName,
                                ) && (
                                  <option value={a.fullName}>
                                    {a.fullName}
                                  </option>
                                )}
                            </select>
                          )}
                          {a.company && people.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setFreeTextPersons((prev) =>
                                  prev.includes(i)
                                    ? prev.filter((x) => x !== i)
                                    : [...prev, i],
                                )
                              }
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 4,
                                marginTop: 4,
                                padding: "2px 6px",
                                fontSize: 10,
                                borderRadius: 4,
                                border: "1px dashed #2563EB",
                                background: freeTextPersons.includes(i)
                                  ? "#EFF6FF"
                                  : "transparent",
                                cursor: "pointer",
                                color: "#2563EB",
                              }}
                            >
                              <UserPlus size={11} />
                              {freeTextPersons.includes(i)
                                ? t("Select from list", "Seleccionar de lista")
                                : t(
                                    "Add person not in list",
                                    "Agregar persona fuera de lista",
                                  )}
                            </button>
                          )}
                          {isFreeTextPerson && a.companyId && a.fullName && (
                            <button
                              type="button"
                              onClick={() => void saveAttendeeContact(i)}
                              disabled={contactSaving[i]}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 4,
                                marginTop: 4,
                                padding: "2px 6px",
                                fontSize: 10,
                                borderRadius: 4,
                                border: "1px solid #16A34A",
                                background: "#F0FDF4",
                                cursor: contactSaving[i] ? "not-allowed" : "pointer",
                                color: "#166534",
                              }}
                            >
                              <UserPlus size={11} />
                              {contactSaving[i]
                                ? t("Saving...", "Guardando...")
                                : t("Save contact", "Guardar contacto")}
                            </button>
                          )}
                          {contactErrors[i] && (
                            <div
                              role="alert"
                              style={{
                                marginTop: 4,
                                fontSize: 11,
                                color: "#B91C1C",
                              }}
                            >
                              {contactErrors[i]}
                            </div>
                          )}
                        </td>
                        <MeetingParticipantField
                          label={t("Role", "Rol")}
                          value={a.role}
                          onChange={(value) => {
                            const arr = [...attendees];
                            arr[i] = { ...arr[i], role: value };
                            setAttendees(arr);
                          }}
                        />
                        <MeetingParticipantField
                          type="email"
                          label={t("Email", "Email")}
                          value={a.email}
                          onChange={(value) => {
                            const arr = [...attendees];
                            arr[i] = { ...arr[i], email: value };
                            setAttendees(arr);
                          }}
                        />
                        <MeetingParticipantField
                          type="tel"
                          label={t("Phone", "Teléfono")}
                          value={a.phone}
                          onChange={(value) => {
                            const arr = [...attendees];
                            arr[i] = { ...arr[i], phone: value };
                            setAttendees(arr);
                          }}
                        />
                        <td style={CELL_STYLE}>
                          <button
                            onClick={() => {
                              setAttendees(attendees.filter((_, j) => j !== i));
                              if (addCompanyIndex === i) resetAddCompanyForm();
                              else if (
                                addCompanyIndex !== null &&
                                addCompanyIndex > i
                              )
                                setAddCompanyIndex(addCompanyIndex - 1);
                              setFreeTextPersons((prev) =>
                                prev
                                  .filter((j) => j !== i)
                                  .map((j) => (j > i ? j - 1 : j)),
                              );
                            }}
                            style={{
                              background: "none",
                              border: "none",
                              cursor: "pointer",
                              color: "#9CA3AF",
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </td>
                      </tr>
                      {addCompanyIndex === i && (
                        <tr>
                          <td colSpan={7} style={{ ...CELL_STYLE, padding: 0 }}>
                            <div
                              style={{
                                margin: 10,
                                padding: "12px 14px",
                                background: "#EFF6FF",
                                borderRadius: 8,
                                border: "1px solid #BFDBFE",
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: "#1D4ED8",
                                  marginBottom: 10,
                                }}
                              >
                                {t(
                                  "New Company Details",
                                  "Detalles de Nueva Empresa",
                                )}
                              </div>
                              <div
                                style={{
                                  display: "grid",
                                  gridTemplateColumns: "1fr 1fr",
                                  gap: 8,
                                  marginBottom: 8,
                                }}
                              >
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Company Name *", "Nombre *")}
                                  </div>
                                  <input
                                    value={newCompanyName}
                                  onChange={(e) =>
                                      setNewCompanyName(e.target.value)
                                    }
                                    placeholder={t(
                                      "e.g. VOREA Group",
                                      "ej. VOREA Group",
                                    )}
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Contact Person", "Persona de Contacto")}
                                  </div>
                                  <input
                                    value={newContactPerson}
                                    onChange={(e) =>
                                      setNewContactPerson(e.target.value)
                                    }
                                    placeholder={t(
                                      "e.g. John Smith",
                                      "ej. Juan García",
                                    )}
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Email", "Correo")}
                                  </div>
                                  <input
                                    value={newCompanyEmail}
                                    onChange={(e) =>
                                      setNewCompanyEmail(e.target.value)
                                    }
                                    placeholder="email@company.com"
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Phone", "Teléfono")}
                                  </div>
                                  <input
                                    value={newCompanyPhone}
                                    onChange={(e) =>
                                      setNewCompanyPhone(e.target.value)
                                    }
                                    placeholder="+1 (555) 000-0000"
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div style={{ gridColumn: "1 / -1" }}>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Address", "Dirección")}
                                  </div>
                                  <input
                                    value={newCompanyAddress}
                                    onChange={(e) =>
                                      setNewCompanyAddress(e.target.value)
                                    }
                                    placeholder={t(
                                      "Street address, City, State",
                                      "Calle, Ciudad, Estado",
                                    )}
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Website", "Sitio web")}
                                  </div>
                                  <input
                                    value={newCompanyWebsite}
                                    onChange={(e) =>
                                      setNewCompanyWebsite(e.target.value)
                                    }
                                    placeholder="https://"
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Trade / discipline", "Trade / disciplina")}
                                  </div>
                                  <input
                                    value={newCompanyIndustry}
                                    onChange={(e) =>
                                      setNewCompanyIndustry(e.target.value)
                                    }
                                    placeholder={t("Electrical", "Eléctrico")}
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Company type", "Tipo de empresa")}
                                  </div>
                                  <input
                                    value={newCompanyType}
                                    onChange={(e) =>
                                      setNewCompanyType(e.target.value)
                                    }
                                    placeholder={t("Customer / subcontractor", "Cliente / subcontratista")}
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                                <div>
                                  <div
                                    style={{
                                      fontSize: 10,
                                      color: "#6B7280",
                                      fontWeight: 700,
                                      marginBottom: 3,
                                    }}
                                  >
                                    {t("Notes", "Notas")}
                                  </div>
                                  <input
                                    value={newCompanyNotes}
                                    onChange={(e) =>
                                      setNewCompanyNotes(e.target.value)
                                    }
                                    style={{
                                      width: "100%",
                                      fontSize: 12,
                                      border: "1px solid #BFDBFE",
                                      borderRadius: 6,
                                      padding: "5px 8px",
                                    }}
                                  />
                                </div>
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  gap: 8,
                                  justifyContent: "flex-end",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={resetAddCompanyForm}
                                  disabled={addingCompanyIndex === i}
                                  style={{
                                    padding: "5px 12px",
                                    fontSize: 11,
                                    borderRadius: 6,
                                    border: "1px solid #D1D5DB",
                                    background: "white",
                                    cursor: "pointer",
                                  }}
                                >
                                  {t("Cancel", "Cancelar")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleAddCompany(i)}
                                  disabled={addingCompanyIndex === i}
                                  style={{
                                    padding: "5px 14px",
                                    fontSize: 11,
                                    borderRadius: 6,
                                    background:
                                      addingCompanyIndex === i
                                        ? "#93C5FD"
                                        : "#2563EB",
                                    color: "white",
                                    border: "none",
                                    cursor:
                                      addingCompanyIndex === i
                                        ? "not-allowed"
                                        : "pointer",
                                    fontWeight: 700,
                                  }}
                                >
                                  {addingCompanyIndex === i
                                    ? t("Adding...", "Agregando...")
                                    : t("Add Company", "Agregar Empresa")}
                                </button>
                              </div>
                              {companyAddErrors[i] && (
                                <div
                                  role="alert"
                                  style={{
                                    marginTop: 8,
                                    fontSize: 11,
                                    color: "#B91C1C",
                                    fontWeight: 600,
                                  }}
                                >
                                  {companyAddErrors[i]}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            <div style={{ padding: 10 }}>
              {attendees.length === 0 && (
                <div style={{ marginBottom: 10, color: "#64748B", fontSize: 12 }}>
                  {t("No attendees yet. Select an existing project contact or add a person intentionally.", "Aún no hay asistentes. Seleccione un contacto existente del proyecto o agregue una persona intencionalmente.")}
                </div>
              )}
              <button
                className="btn btn-sm btn-outline"
                onClick={() =>
                  setAttendees([
                    ...attendees,
                    {
                      trade: "",
                      company: "",
                      companyId: null,
                      directoryEntryId: null,
                      fullName: "",
                      role: "",
                      email: "",
                      phone: "",
                    },
                  ])
                }
              >
                <Plus size={12} style={{ marginRight: 4 }} />
                {t("Add Attendee", "Agregar Asistente")}
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ marginBottom: 12 }}>
        <SectionHeader label="RFIs" sectionKey="rfis" />
        {expandedSections.rfis && (
          <div
            style={{
              background: "white",
              border: "1px solid #E5E7EB",
              borderTop: "none",
              borderRadius: "0 0 8px 8px",
              overflow: "hidden",
            }}
          >
            {selectedRfis.map((rfi) => (
              <div
                key={rfi.rfiId}
                style={{
                  padding: 10,
                  borderBottom: "1px solid #E5E7EB",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <div style={{ flex: "1 1 220px" }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    {rfi.rfiNumber} · {rfi.title}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                      marginTop: 6,
                    }}
                  >
                    <select
                      value={rfi.currentStatus || rfi.status}
                      onChange={(event) =>
                        void updateCanonicalRfiFromMeeting(rfi, {
                          status: event.target.value,
                        })
                      }
                      disabled={!canWrite || rfiControlSaving[rfi.rfiId] === "saving"}
                      style={{ fontSize: 11, padding: "3px 6px" }}
                    >
                      {rfiStatusOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {getLabel("rfi_status", option.value)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={rfi.assignedToId || ""}
                      onChange={(event) =>
                        void updateCanonicalRfiFromMeeting(rfi, {
                          assignedToId: event.target.value
                            ? Number(event.target.value)
                            : undefined,
                        })
                      }
                      disabled={!canWrite || rfiControlSaving[rfi.rfiId] === "saving"}
                      style={{ fontSize: 11, padding: "3px 6px" }}
                    >
                      <option value="">
                        {rfi.currentResponsible ||
                          rfi.responsible ||
                          t("Responsible", "Responsable")}
                      </option>
                      {memberList.map((member) => (
                        <option key={member.userId} value={member.userId}>
                          {member.userFullName} -{" "}
                          {member.userCompanyName || member.userEmail}
                        </option>
                      ))}
                    </select>
                  </div>
                  {rfiControlErrors[rfi.rfiId] && (
                    <div role="alert" style={{ fontSize: 11, color: "#B91C1C", marginTop: 4 }}>
                      {rfiControlErrors[rfi.rfiId]}
                    </div>
                  )}
                </div>
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => openOriginalRfi(rfi.rfiId)}
                >
                  <ExternalLink size={12} style={{ marginRight: 4 }} />
                  {t("View RFI", "Ver RFI")}
                </button>
                {!editingMeeting && (
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={() =>
                      setSelectedRfis((prev) =>
                        prev.filter((item) => item.rfiId !== rfi.rfiId),
                      )
                    }
                  >
                    {t("Remove", "Quitar")}
                  </button>
                )}
              </div>
            ))}
            {rfis.length > 0 && (
              <div
                style={{
                  padding: "8px 10px",
                  fontSize: 11,
                  fontWeight: 700,
                  color: "#6B7280",
                  background: "#F9FAFB",
                }}
              >
                {t(
                  "Imported manual RFI notes (preserved as legacy text)",
                  "Notas RFI manuales importadas (conservadas como texto anterior)",
                )}
              </div>
            )}
            {rfis.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {[
                      "RFI #",
                      t("Description", "Descripción"),
                      t("Status", "Estado"),
                      t("Responsible", "Responsable"),
                      "",
                    ].map((h) => (
                      <th key={h} style={TH_STYLE}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rfis.map((r, i) => (
                    <tr key={i} style={{ borderBottom: "1px solid #F3F4F6" }}>
                      <td style={{ ...CELL_STYLE, width: 100 }}>
                        <input
                          readOnly
                          value={r.rfiNumber}
                          placeholder="EAST-15"
                          style={{
                            border: "none",
                            outline: "none",
                            width: "100%",
                            fontSize: 12,
                            background: "transparent",
                          }}
                        />
                      </td>
                      <td style={CELL_STYLE}>
                        <input
                          readOnly
                          value={r.description}
                          style={{
                            border: "none",
                            outline: "none",
                            width: "100%",
                            fontSize: 12,
                            background: "transparent",
                          }}
                        />
                      </td>
                      <td style={{ ...CELL_STYLE, width: 120 }}>
                        <select
                          disabled
                          value={r.status}
                          style={{
                            border: "1px solid #D1D5DB",
                            borderRadius: 4,
                            fontSize: 11,
                            padding: "2px 4px",
                            background:
                              r.status === "COMPLETE"
                                ? "#DCFCE7"
                                : r.status === "SUBMITTED"
                                  ? "#DBEAFE"
                                  : "#FEF3C7",
                            color:
                              r.status === "COMPLETE"
                                ? "#16A34A"
                                : r.status === "SUBMITTED"
                                  ? "#1D4ED8"
                                  : "#D97706",
                            fontWeight: 600,
                            width: "100%",
                          }}
                        >
                          <option value="PENDING">PENDING</option>
                          <option value="SUBMITTED">SUBMITTED</option>
                          <option value="COMPLETE">COMPLETE</option>
                          <option value="IN REVIEW">IN REVIEW</option>
                        </select>
                      </td>
                      <td style={CELL_STYLE}>
                        <input
                          readOnly
                          value={r.responsible}
                          style={{
                            border: "none",
                            outline: "none",
                            width: "100%",
                            fontSize: 12,
                            background: "transparent",
                          }}
                        />
                      </td>
                      <td style={CELL_STYLE}>
                        <span aria-hidden="true">?</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div style={{ padding: 10 }}>
              {!editingMeeting && (
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => openRfiSelector(null)}
                >
                  <Plus size={12} style={{ marginRight: 4 }} />
                  {t("Add Existing RFI", "Añadir RFI existente")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div style={{ marginBottom: 12 }}>
        <SectionHeader
          label={t("Submittals / Deliverables", "Submittals / Entregables")}
          sectionKey="deliverables"
        />
        {expandedSections.deliverables && (
          <div
            style={{
              background: "white",
              border: "1px solid #E5E7EB",
              borderTop: "none",
              borderRadius: "0 0 8px 8px",
              overflow: "hidden",
            }}
          >
            <div style={{ overflowX: "auto" }}>
              <table
                style={{
                  width: "100%",
                  minWidth: 940,
                  borderCollapse: "collapse",
                }}
              >
                <thead>
                  <tr>
                    {[
                      t("Floor/Area", "Piso/Área"),
                      t("Description", "Descripción"),
                      t("Plumbing", "Plomería"),
                      t("HVAC", "Climatización"),
                      t("Fire protection", "Protección contra incendios"),
                      t("Electrical", "Electricidad"),
                      t("Other", "Otro"),
                      t("Coordinator", "Coordinador"),
                      t("Deadline", "Fecha Límite"),
                      "",
                    ].map((h) => (
                      <th key={h} style={{ ...TH_STYLE, fontSize: 10 }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {selectedSubmittals.map((submittal) => (
                    <tr
                      key={submittal.submittalId}
                      style={{ borderBottom: "1px solid #F3F4F6" }}
                    >
                      <td style={CELL_STYLE}>{submittal.floor || "?"}</td>
                      <td style={CELL_STYLE}>
                        <div style={{ fontWeight: 700 }}>
                          {submittal.number} · {submittal.title}
                        </div>
                        {submittal.description &&
                          submittal.description !== submittal.title && (
                            <div style={{ color: "#6B7280", marginTop: 2 }}>
                              {submittal.description}
                            </div>
                          )}
                        <div
                          style={{
                            color: "#6B7280",
                            marginTop: 2,
                            fontSize: 10,
                          }}
                        >
                          {submittal.discipline ||
                            t(
                              "No discipline assigned",
                              "Sin disciplina asignada",
                            )}
                        </div>
                      </td>
                      {(
                        [
                          "plumbing",
                          "hvac",
                          "fireProtection",
                          "electrical",
                          "other",
                        ] as const
                      ).map((bucket) => (
                        <td
                          key={bucket}
                          style={{
                            ...CELL_STYLE,
                            width: 90,
                            fontWeight:
                              submittal.disciplineBucket === bucket ? 700 : 400,
                          }}
                        >
                          {submittal.disciplineBucket === bucket
                            ? statusLabel(submittal.status)
                            : "?"}
                        </td>
                      ))}
                      <td style={{ ...CELL_STYLE, width: 110 }}>
                        {submittal.responsible || "?"}
                      </td>
                      <td style={{ ...CELL_STYLE, width: 100 }}>
                        {submittal.deadline
                          ? new Date(submittal.deadline).toLocaleDateString()
                          : "?"}
                      </td>
                      <td style={CELL_STYLE}>
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            aria-label={t(
                              "Open Original Submittal",
                              "Abrir Submittal original",
                            )}
                            title={t(
                              "Open Original Submittal",
                              "Abrir Submittal original",
                            )}
                            onClick={() =>
                              openOriginalSubmittal(submittal.submittalId)
                            }
                            style={{
                              background: "none",
                              border: "none",
                              cursor: "pointer",
                              color: "#2563EB",
                            }}
                          >
                            <ExternalLink size={12} />
                          </button>
                          {canWrite && (
                            <button
                              aria-label={t(
                                "Remove Submittal",
                                "Quitar Submittal",
                              )}
                              onClick={() => {
                                if (editingMeeting) {
                                  void removeMeetingSubmittal(
                                    editingMeeting.id,
                                    submittal.submittalId,
                                  );
                                  return;
                                }
                                setSelectedSubmittals((previous) =>
                                  previous.filter(
                                    (row) =>
                                      row.submittalId !== submittal.submittalId,
                                  ),
                                );
                              }}
                              style={{
                                background: "none",
                                border: "none",
                                cursor: "pointer",
                                color: "#9CA3AF",
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!!deliverables.some(
              (row) =>
                row.description ||
                row.plumbing ||
                row.hvac ||
                row.fireProt ||
                row.electrical ||
                row.other,
            ) && (
              <div
                style={{
                  margin: 10,
                  padding: 10,
                  border: "1px dashed #D1D5DB",
                  borderRadius: 8,
                }}
              >
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#6B7280",
                    marginBottom: 5,
                  }}
                >
                  {t(
                    "Legacy manual Deliverable rows (preserved)",
                    "Filas manuales anteriores de Entregables (conservadas)",
                  )}
                </div>
                {deliverables
                  .filter(
                    (row) =>
                      row.description ||
                      row.plumbing ||
                      row.hvac ||
                      row.fireProt ||
                      row.electrical ||
                      row.other,
                  )
                  .map((row, index) => (
                    <div key={index} style={{ fontSize: 12 }}>
                      {[
                        row.floor,
                        row.description,
                        row.plumbing && `PL:${row.plumbing}`,
                        row.hvac && `HVAC:${row.hvac}`,
                        row.fireProt && `FP:${row.fireProt}`,
                        row.electrical && `ELE:${row.electrical}`,
                        row.other && `OTHER:${row.other}`,
                        row.deadline,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  ))}
              </div>
            )}
            <div style={{ padding: 10 }}>
              {canWrite && (
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() =>
                    openSubmittalSelector(editingMeeting?.id ?? null)
                  }
                >
                  <Plus size={12} style={{ marginRight: 4 }} />
                  {t(
                    "Add from Submittal Log",
                    "Añadir desde el Registro de Submittals",
                  )}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div style={{ marginBottom: 12 }}>
        <SectionHeader
          label={t("Lens Viewpoints", "Puntos de vista Lens")}
          sectionKey="viewpoints"
        />
        {expandedSections.viewpoints && (
          <div
            style={{
              background: "white",
              border: "1px solid #E5E7EB",
              borderTop: "none",
              borderRadius: "0 0 8px 8px",
              overflow: "hidden",
            }}
          >
            <div style={{ padding: 10, display: "grid", gap: 8 }}>
              {selectedLensViewpoints.length === 0 && (
                <div style={{ color: "#6B7280", fontSize: 12 }}>
                  {t(
                    "No Lens Viewpoints selected yet.",
                    "No hay Puntos de vista Lens seleccionados todavía.",
                  )}
                </div>
              )}
              {selectedLensViewpoints.map((viewpoint) => (
                <div
                  key={viewpoint.lensViewpointId}
                  style={{
                    border: "1px solid #DDD6FE",
                    background: "#FAF5FF",
                    borderRadius: 8,
                    padding: 10,
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 10,
                    alignItems: "center",
                  }}
                >
                  <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>
                      {viewpoint.code} ·{" "}
                      {viewpoint.note ||
                        t("Lens Viewpoint", "Punto de vista Lens")}
                    </div>
                    <div
                      style={{ fontSize: 11, color: "#6B7280", marginTop: 4 }}
                    >
                      {[
                        viewpoint.floor,
                        viewpoint.trade,
                        humanLabel(viewpoint.status),
                        viewpoint.responsible,
                        `${t("Revision", "Revisión")} ${viewpoint.revisionNumber}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={() =>
                      openOriginalLensViewpoint(viewpoint.lensViewpointId)
                    }
                  >
                    <ExternalLink size={12} style={{ marginRight: 4 }} />
                    {t(
                      "Open Lens Next Working View",
                      "Abrir Vista de trabajo de Lens Next",
                    )}
                  </button>
                  {!editingMeeting && (
                    <button
                      className="btn btn-sm btn-outline"
                      onClick={() =>
                        setSelectedLensViewpoints((previous) =>
                          previous.filter(
                            (row) =>
                              row.lensViewpointId !== viewpoint.lensViewpointId,
                          ),
                        )
                      }
                    >
                      {t("Remove", "Quitar")}
                    </button>
                  )}
                </div>
              ))}
              {!editingMeeting && (
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    onClick={() => openLensSelector(null)}
                  >
                    <Plus size={12} style={{ marginRight: 4 }} />
                    {t(
                      "Add Existing Lens Viewpoint",
                      "Añadir punto de vista Lens existente",
                    )}
                  </button>
                </div>
              )}
              {!!viewpoints.some((row) => row.description || row.viewpoint) && (
                <div
                  style={{
                    padding: 10,
                    color: "#6B7280",
                    fontSize: 11,
                    border: "1px dashed #D1D5DB",
                    borderRadius: 8,
                  }}
                >
                  {t(
                    "Imported manual Viewpoint / Clash rows are preserved as legacy meeting text and are separate from Lens links.",
                    "Las filas manuales anteriores de Viewpoint / Clash se conservan como texto anterior del acta y están separadas de los enlaces Lens.",
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div
        style={{
          background: "white",
          border: "1px solid #E5E7EB",
          borderRadius: 10,
          padding: 16,
          marginBottom: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: aiSummaryText ? 12 : 0,
          }}
        >
          <div
            style={{
              fontWeight: 700,
              fontSize: 13,
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Sparkles size={14} color="#2563EB" />{" "}
            {t("AI Summary", "Resumen IA")}
          </div>
          <button
            className="btn btn-sm btn-outline"
            onClick={generateAISummary}
            disabled={aiLoading}
            style={{ display: "flex", alignItems: "center", gap: 4 }}
          >
            <Sparkles size={12} />
            {aiLoading
              ? t("Generating?", "Generando?")
              : t("Generate Summary", "Generar Resumen")}
          </button>
        </div>
        {aiSummaryText && (
          <div
            style={{
              background: "#EFF6FF",
              borderRadius: 8,
              padding: 12,
              borderLeft: "3px solid #2563EB",
              fontSize: 13,
              color: "#1E40AF",
              lineHeight: 1.6,
            }}
          >
            {aiSummaryText}
          </div>
        )}
      </div>

      {validationSummary.length > 0 && (
        <div
          ref={bottomValidationRef}
          tabIndex={-1}
          role="alert"
          aria-live="assertive"
          style={{
            background: "#FEF2F2",
            border: "1px solid #FECACA",
            borderRadius: 8,
            padding: "10px 14px",
            color: "#B91C1C",
            fontSize: 13,
            margin: "0 0 12px",
          }}
        >
          <div style={{ fontWeight: 800, marginBottom: 4 }}>
            {t(
              "Fix these items before saving:",
              "Corrija estos puntos antes de guardar:",
            )}
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {validationSummary.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          gap: 8,
          paddingTop: 8,
        }}
      >
        <button
          className="btn btn-outline"
          onClick={() => {
            if (confirmUnsafeNavigation()) setView("list");
          }}
        >
          {t("Cancel", "Cancelar")}
        </button>
          <button type="button" className="btn btn-outline" disabled={!draftLoaded || draftStatus==="saving"} onClick={()=>void persistMeetingDraftNow()} style={{minHeight:44}}>
            {t("Save draft now","Guardar borrador ahora")}
          </button>

        <button
          className="btn btn-outline"
          onClick={() => void discardMeetingDraft()}
        >
          {t("Discard Draft", "Descartar borrador")}
        </button>
        <button
          className="btn btn-primary"
          onClick={saveMeeting}
          disabled={saving || !draftLoaded}
        >
          {saving
            ? t("Saving?", "Guardando?")
            : editingMeeting
              ? t("Save Changes", "Guardar cambios")
              : t("Save Meeting", "Guardar Reunión")}
        </button>
      </div>

      {draftReadError && <div role="alert" style={{padding:12,border:"1px solid #fca5a5",borderRadius:8,marginBottom:12}}>
        {t("Could not restore draft. Saving is paused to protect your saved work.","No se pudo restaurar el borrador. Se pausó el guardado para proteger su trabajo.")}
        <button type="button" className="btn btn-outline" onClick={()=>void loadMeetingDraft(editingMeeting?.id??null,editingMeeting?.updatedAt)} style={{minHeight:44,margin:8}}>{t("Retry draft restore","Reintentar restauración")}</button>
      </div>}
      <div
        role={draftStatus === "failed" ? "alert" : "status"}
        aria-live="polite"
        style={{
          textAlign: "right",
          marginTop: 6,
          fontSize: 12,
          color: draftStatus === "failed" ? "#B91C1C" : "#6B7280",
        }}
      >
        {draftStatus === "saving"
          ? t("Saving draft...", "Guardando borrador...")
          : draftStatus === "saved"
            ? `${t("Draft saved", "Borrador guardado")}${draftSavedAt ? ` ${new Date(draftSavedAt).toLocaleTimeString()}` : ""}`
            : draftStatus === "failed"
              ? t(
                  "Save failed - changes not safely stored",
                  "Error al guardar - los cambios no están almacenados de forma segura",
                )
              : ""}
      </div>

      {showNoKeyModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
          }}
        >
          <div
            style={{
              background: "white",
              borderRadius: 12,
              padding: 28,
              maxWidth: 480,
              width: "90%",
              boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
            }}
          >
            <div
              style={{
                fontSize: 18,
                fontWeight: 800,
                marginBottom: 8,
                color: "#111827",
              }}
            >
              OpenAI API Key Required
            </div>
            <div
              style={{
                fontSize: 14,
                color: "#6B7280",
                lineHeight: 1.6,
                marginBottom: 20,
              }}
            >
              Audio transcription uses OpenAI Whisper. You need to add your own
              OpenAI API key in your Profile to use this feature.
              <br />
              <br />
              <strong>Cost:</strong> ~$0.006 per minute of audio (~$0.36 per
              hour). You pay OpenAI directly ? BIMLog never charges for
              transcription.
              <br />
              <br />
              <strong>How to get a key:</strong> Go to{" "}
              <a
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noreferrer"
                style={{ color: "#2563EB" }}
              >
                platform.openai.com/api-keys
              </a>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setShowNoKeyModal(false);
                  window.location.href = "/profile";
                }}
              >
                Go to Profile ? Add Key
              </button>
              <button
                className="btn btn-outline"
                onClick={() => setShowNoKeyModal(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      <RfiSelectorModal />
      <SubmittalSelectorModal />
      <LensSelectorModal />
    </div>
  );
}
