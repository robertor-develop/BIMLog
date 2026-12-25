import { ownsViewerHistory } from "../lib/viewer-history-scope";
import { getRolesByPermission } from "../middlewares/config-validator";
import { lockRegister, nextOfficialNumber } from "../lib/official-number";
import { calendarDate, formatCalendarDate } from "@workspace/api-zod";
import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import {
  submittalsTable, usersTable, notificationsTable, activityLogTable, projectsTable,
  projectMembersTable, companiesTable, rfisTable,
  submittalRegisterTable, submittalViewEventsTable,
  linkedItemsTable, agentInsightsTable, filesTable,
} from "@workspace/db/schema";
import { sendEmail, makeSubmittalAssignedEmail, makeProcurementAlertEmail, makeRapidApprovalEmail, getUserLang, notifEnabled } from "../lib/email";
import { eq, and, count, isNull, or, inArray } from "drizzle-orm";
import { ListSubmittalsParams, UpdateSubmittalParams, canonicalSpreadsheetInput, canonicalSpreadsheetJsonOptions, canonicalSpreadsheetWriteOptions, spreadsheetDateOnlyToUtcDate } from "@workspace/api-zod";
import { authMiddleware, requireProjectMember, requirePermission } from "../middlewares/auth";
import { getDefaultValue } from "../middlewares/config-validator";
import { storage } from "../lib/storage-adapter";
import { singleFileUpload } from "../middlewares/multipart";
import { addPageNumbers, computeContentHash, createPdfDocument, drawBrandedHeader, REPORT_THEMES, reportFileName } from "../lib/pdf-kit";
import { extractFileText } from "../lib/extract-file-text";
import { getAnthropicClientForUser, sendAiUsageError } from "../lib/ai-usage";
import * as XLSX from "xlsx";
import { changeRegisterPackageLink, deleteUnlinkedRegisterRequirement, readRegisterCoverage, RegisterCoverageError } from "../lib/submittal-register-coverage";

const router: IRouter = Router();

function rejectStaleSubmittalMutation(
  res: Response,
  expectedUpdatedAt: unknown,
  actualUpdatedAt: Date,
): boolean {
  if (typeof expectedUpdatedAt !== "string" || expectedUpdatedAt !== actualUpdatedAt.toISOString()) {
    res.status(409).json({
      code: "SUBMITTAL_STALE_UPDATE",
      error: "This submittal changed after it was opened. Refresh it before saving again.",
      currentUpdatedAt: actualUpdatedAt.toISOString(),
    });
    return true;
  }
  return false;
}

// ─── PDF constants ────────────────────────────────────────────────────────────
const LETTER_HEIGHT = 792;
const LETTER_WIDTH  = 612;
const MARGIN        = 50;
const CONTENT_W     = LETTER_WIDTH - MARGIN * 2;
const CONTENT_BOT   = LETTER_HEIGHT - 65;

// Landscape log constants
const LOG_MARGIN     = 36;
const LOG_W          = 792;
const LOG_H          = 612;
const LOG_CONTENT_W  = LOG_W - LOG_MARGIN * 2;
const LOG_CONTENT_BOT = LOG_H - 50;

function fmtD(d: Date | string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}
function fmtTs(d: Date | string) {
  return new Date(d).toLocaleString("en-US", {
    year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function filterKey(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function cleanLabel(value: string | null | undefined): string {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

function titleLabel(value: string | null | undefined): string {
  const clean = cleanLabel(value);
  if (!clean) return "";
  return clean
    .replace(/_/g, " ")
    .replace(/\b\w/g, char => char.toUpperCase())
    .replace(/\bHvac\b/g, "HVAC")
    .replace(/\bRfi\b/g, "RFI");
}

function trackerTradeLabel(value: string | null | undefined): string {
  const key = filterKey(value);
  if (!key) return "";
  if (["hvac", "mechanical", "mech", "mep mechanical", "air conditioning"].includes(key)) return "HVAC";
  if (["plumbing", "plumb", "plbg"].includes(key)) return "Plumbing";
  if (["electrical", "electric", "elec"].includes(key)) return "Electrical";
  if (["fire protection", "fire", "fire sprinkler", "fp"].includes(key)) return "Fire Protection";
  if (["architectural", "architecture", "arch"].includes(key)) return "Architectural";
  return titleLabel(value);
}

function trackerDrawingTypeLabel(value: string | null | undefined): string {
  const key = filterKey(value);
  if (!key) return "";
  if (key.includes("sleeve") && (key.includes("vertical") || /\bv\b/.test(key))) return "Sleeve V";
  if (key.includes("sleeve") && (key.includes("horizontal") || /\bh\b/.test(key))) return "Sleeve H";
  if (key.includes("shop") && key.includes("drawing")) return "Shop Drawing";
  if (key === "shop" || key === "shop drawing" || key === "shop drawings") return "Shop Drawing";
  if (key === "shop_drawing") return "Shop Drawing";
  if (key.includes("sleeve")) return "Sleeve";
  return titleLabel(value);
}

function trackerTrade(s: typeof submittalsTable.$inferSelect): string {
  if (s.trade) return trackerTradeLabel(s.trade);
  const raw = `${s.submittalCategory ?? ""} ${s.submittalType ?? ""}`.toLowerCase();
  if (raw.includes("plumb")) return "Plumbing";
  if (raw.includes("hvac") || raw.includes("mechanical")) return "HVAC";
  if (raw.includes("fire")) return "Fire Protection";
  if (raw.includes("electr")) return "Electrical";
  if (raw.includes("arch")) return "Architectural";
  return "Other";
}

function trackerFloor(s: typeof submittalsTable.$inferSelect): string {
  return cleanLabel(s.floor) || "Unassigned";
}

function trackerDecision(s: typeof submittalsTable.$inferSelect): string {
  const decision = (s.reviewDecision || "").replace(/_/g, " ").trim();
  if (decision) return decision.replace(/\b\w/g, c => c.toUpperCase());
  return "Pending";
}

function trackerType(s: typeof submittalsTable.$inferSelect): string {
  return trackerDrawingTypeLabel(s.submittalCategory || s.submittalType) || "Other";
}

function trackerTypeMatches(filter: string, actual: string): boolean {
  const filterValue = filterKey(filter);
  if (!filterValue) return true;
  const actualKey = filterKey(actual);
  if (filterValue === "sleeve") return actualKey === "sleeve" || actualKey === "sleeve v" || actualKey === "sleeve h";
  return actualKey === filterValue;
}

function trackerDateValue(s: typeof submittalsTable.$inferSelect): string {
  const raw = s.reviewedAt || s.dateRequired || s.dueDate || s.dateSubmitted || s.createdAt;
  return calendarDate(raw) ?? "";
}

function trackerDateLabel(s: typeof submittalsTable.$inferSelect): string {
  const raw = trackerDateValue(s);
  if (!raw) return "";
  const d = new Date(`${raw}T00:00:00`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString("en-US");
}

function filterTrackerSubmittals(req: Request, subs: Array<typeof submittalsTable.$inferSelect>) {
  const floor = filterKey(String(req.query.floor || ""));
  const trade = filterKey(String(req.query.trade || ""));
  const type = String(req.query.type || "").trim();
  const date = String(req.query.date || "").trim();
  const status = filterKey(String(req.query.status || ""));
  return subs.filter((submittal) => {
    if (floor && filterKey(trackerFloor(submittal)) !== floor) return false;
    if (trade && filterKey(trackerTrade(submittal)) !== trade) return false;
    if (!trackerTypeMatches(type, trackerType(submittal))) return false;
    if (date && trackerDateValue(submittal) !== date) return false;
    if (status && filterKey(submittal.status || "Unknown") !== status) return false;
    return true;
  });
}

function filterSubmittalLogExport(req: Request, subs: Array<typeof submittalsTable.$inferSelect>) {
  const search = String(req.query.search || "").trim().toLowerCase();
  const status = String(req.query.status || "").trim();
  const type = String(req.query.type || "").trim();

  return subs.filter((submittal) => {
    if (search) {
      const searchable = [
        submittal.title,
        submittal.number,
        submittal.specSection,
        submittal.manufacturer,
      ].map(value => String(value || "").toLowerCase());
      if (!searchable.some(value => value.includes(search))) return false;
    }
    if (status && submittal.status !== status) return false;
    if (type && submittal.submittalCategory !== type && submittal.submittalType !== type) return false;
    return true;
  });
}

function submittalLogFilterSummary(req: Request, shown: number, total: number): string {
  return [
    req.query.search ? `Search: ${req.query.search}` : "Search: All",
    req.query.status ? `Status: ${req.query.status}` : "Status: All",
    req.query.type ? `Type: ${req.query.type}` : "Type: All",
    `Visible rows: ${shown} of ${total}`,
  ].join(" | ");
}

function attachmentDisplayName(value: string): string {
  try {
    const url = new URL(value, "https://bimlog.app");
    return url.searchParams.get("name") || decodeURIComponent(url.pathname.split("/").pop() || value);
  } catch {
    return value;
  }
}

function trackerRows(subs: Array<typeof submittalsTable.$inferSelect>) {
  return subs.map((submittal) => {
    const type = trackerType(submittal);
    return {
      "Floor": trackerFloor(submittal),
      "Shop": type === "Shop" ? "X" : "",
      "Sleeve V": type === "Sleeve V" ? "X" : "",
      "Sleeve H": type === "Sleeve H" ? "X" : "",
      "Submittal": trackerDecision(submittal),
      "Date": trackerDateLabel(submittal),
      "Description": submittal.title || submittal.description || "",
      "Status": submittal.status || "",
      "Version": "R0",
      "RFI Open": submittal.linkedRfiId ? `RFI-${submittal.linkedRfiId}` : "",
      "RFI Close": "",
      "RFI Description": submittal.ballInCourt ? `Current Responsible Party: ${submittal.ballInCourt}` : "",
      "Submittal No": submittal.number,
      "Trade": trackerTrade(submittal),
      "Drawing Type": type,
      "Responsible Company": submittal.responsibleCompany || submittal.submittedByCompany || "",
      "Attachments": ((submittal.attachmentsJson as string[] | null) || []).map(attachmentDisplayName).join("; "),
      "Notes": submittal.description || "",
    };
  });
}

function trackerSummaryRows(subs: Array<typeof submittalsTable.$inferSelect>) {
  const grouped = new Map<string, { floor: string; shop: number; sleeveV: number; sleeveH: number; other: number; total: number; pending: number; approved: number; overdue: number }>();
  const now = Date.now();
  for (const submittal of subs) {
    const floor = trackerFloor(submittal);
    const type = trackerType(submittal);
    const row = grouped.get(floor) || { floor, shop: 0, sleeveV: 0, sleeveH: 0, other: 0, total: 0, pending: 0, approved: 0, overdue: 0 };
    row.total += 1;
    if (type === "Shop") row.shop += 1;
    else if (type === "Sleeve V") row.sleeveV += 1;
    else if (type === "Sleeve H") row.sleeveH += 1;
    else row.other += 1;
    const status = (submittal.status || "").toLowerCase();
    if (status === "approved" || status === "approved_as_noted") row.approved += 1;
    else row.pending += 1;
    const due = submittal.dateRequired || submittal.dueDate;
    if (due && new Date(due).getTime() < now && !["approved", "approved_as_noted", "closed"].includes(status)) row.overdue += 1;
    grouped.set(floor, row);
  }
  return Array.from(grouped.values()).sort((a, b) => a.floor.localeCompare(b.floor)).map((row) => ({
    "Building Level": row.floor,
    "Shop": row.shop,
    "Sleeve V": row.sleeveV,
    "Sleeve H": row.sleeveH,
    "Other": row.other,
    "Total": row.total,
    "Pending": row.pending,
    "Approved": row.approved,
    "Overdue": row.overdue,
  }));
}

function subToJson(s: typeof submittalsTable.$inferSelect, extras: Record<string, unknown> = {}) {
  return {
    ...s,
    ...extras,
    dueDate: s.dueDate?.toISOString(),
    dateSubmitted: s.dateSubmitted?.toISOString(),
    dateRequired: s.dateRequired?.toISOString(),
    reviewedAt: s.reviewedAt?.toISOString(),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

function cleanCell(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function parseDateCell(value: unknown): Date | null {
  return spreadsheetDateOnlyToUtcDate(value, serial => XLSX.SSF.parse_date_code(serial));
}

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[#/().:_-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readRowsFromSheet(sheet: XLSX.WorkSheet): Record<string, unknown>[] {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, canonicalSpreadsheetJsonOptions({ header: 1, defval: "", raw: true }));
  const headerIndex = matrix.findIndex((row) => {
    const headers = row.map(normalizeHeader);
    return headers.includes("description") || headers.includes("submittal no") || headers.includes("number");
  });
  if (headerIndex < 0) return [];
  const headers = matrix[headerIndex].map(normalizeHeader);
  return matrix.slice(headerIndex + 1).map((row) => {
    const record: Record<string, unknown> = {};
    headers.forEach((header, index) => {
      if (header) record[header] = row[index];
    });
    return record;
  }).filter(row => Object.values(row).some(value => String(value ?? "").trim() !== ""));
}

function getMappedCell(row: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null && String(row[name]).trim() !== "") return row[name];
  }
  return undefined;
}

function extractSpreadsheetSubmittals(buffer: Buffer, filename: string) {
  if (!/\.(xlsx|xls|csv)$/i.test(filename)) return [];
  const spreadsheet = canonicalSpreadsheetInput(buffer, filename, "buffer", { cellDates: true });
  const workbook = XLSX.read(spreadsheet.data, spreadsheet.options);
  const trackingRows = workbook.Sheets["Tracking Table"] ? readRowsFromSheet(workbook.Sheets["Tracking Table"]) : [];
  const detailsRows = workbook.Sheets["Details"] ? readRowsFromSheet(workbook.Sheets["Details"]) : [];
  let rows: Record<string, unknown>[] = [];
  if (trackingRows.length || detailsRows.length) {
    const maxRows = Math.max(trackingRows.length, detailsRows.length);
    rows = Array.from({ length: maxRows }, (_, index) => ({
      ...(trackingRows[index] || {}),
      ...(detailsRows[index] || {}),
    }));
  } else {
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) return [];
    rows = readRowsFromSheet(workbook.Sheets[sheetName]);
    if (rows.length === 0) {
      rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], canonicalSpreadsheetJsonOptions({ defval: "", raw: true }))
        .map((rawRow) => {
          const row: Record<string, unknown> = {};
          Object.entries(rawRow).forEach(([key, value]) => {
            row[normalizeHeader(key)] = value;
          });
          return row;
        });
    }
  }
  return rows.map((rawRow) => {
    const row: Record<string, unknown> = {};
    Object.entries(rawRow).forEach(([key, value]) => { row[normalizeHeader(key)] = value; });
    const number = cleanCell(getMappedCell(row, ["submittal no", "submittal #", "submittal number", "number", "no", "submittal"]));
    const title = cleanCell(getMappedCell(row, ["description", "submittal name", "name", "title", "file name", "filename"]));
    const drawingType = cleanCell(getMappedCell(row, ["drawing type", "type", "submittal type"]));
    return {
      number,
      title,
      description: cleanCell(getMappedCell(row, ["notes", "rfi description", "open items"])),
      status: cleanCell(getMappedCell(row, ["status", "submittal status"])),
      specSection: cleanCell(getMappedCell(row, ["spec section", "specification section", "section"])),
      submittalType: drawingType || "Shop Drawing",
      trade: cleanCell(getMappedCell(row, ["trade", "discipline"])),
      floor: cleanCell(getMappedCell(row, ["building level", "floor", "level"])),
      responsibleCompany: cleanCell(getMappedCell(row, ["responsible company", "contractor", "company"])),
      dateRequired: parseDateCell(getMappedCell(row, ["date", "due date", "date required", "required date"])),
      reviewDecision: cleanCell(getMappedCell(row, ["review decision", "submittal", "review", "review status", "structural engineer", "mep engineer", "architect", "owner"])),
    };
  }).filter(r => r.title || r.number);
}

// ─── GET /projects/:projectId/submittals ──────────────────────────────────────
router.get("/projects/:projectId/submittals", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = ListSubmittalsParams.parse({ projectId: req.params.projectId });
    const submittals = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt)))
      .orderBy(submittalsTable.createdAt);

    const results = await Promise.all(submittals.map(async (s) => {
      const submitter = await db.select().from(usersTable).where(eq(usersTable.id, s.submittedById)).limit(1);
      let assignedToName: string | undefined;
      if (s.assignedToId) {
        const assignee = await db.select().from(usersTable).where(eq(usersTable.id, s.assignedToId)).limit(1);
        assignedToName = assignee[0]?.fullName;
      }
      return { ...subToJson(s), submittedByName: submitter[0]?.fullName || "", assignedToName };
    }));

    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── POST /projects/:projectId/submittals ─────────────────────────────────────
router.post("/projects/:projectId/submittals", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    const { projectId } = ListSubmittalsParams.parse({ projectId: req.params.projectId });
    const body = req.body as Record<string, unknown>;

    if (!body.title || typeof body.title !== "string") {
      res.status(400).json({ error: "title is required" });
      return;
    }

    const user = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
    const company = user[0]?.companyId
      ? await db.select().from(companiesTable).where(eq(companiesTable.id, user[0].companyId)).limit(1)
      : [];

    const submittal = await db.transaction(async writer => {
      const number = await nextOfficialNumber(writer, projectId, "SUB");
      const [submittal] = await writer.insert(submittalsTable).values({
        projectId,
        number,
        title: body.title as string,
        description: (body.description as string) || null,
        status: "pending",
        submittalType: (body.submittalType as string) || "shop_drawing",
        submittalCategory: (body.submittalCategory as string) || null,
        specSection: (body.specSection as string) || null,
        drawingNumber: (body.drawingNumber as string) || null,
        drawingTitle: (body.drawingTitle as string) || null,
        trade: (body.trade as string) || null,
        floor: (body.floor as string) || null,
        responsibleCompany: (body.responsibleCompany as string) || null,
        submittedById: req.user!.userId,

        submittedByCompany: (body.submittedByCompany as string) || company[0]?.name || req.user!.companyName || null,
        submittedByPerson: (body.submittedByPerson as string) || req.user!.fullName || null,
        submittedByEmail: (body.submittedByEmail as string) || user[0]?.email || null,
        submittedByPhone: (body.submittedByPhone as string) || null,
        submittedByAddress: (body.submittedByAddress as string) || null,

        submittedToCompany: (body.submittedToCompany as string) || null,
        submittedToPerson: (body.submittedToPerson as string) || null,
        submittedToEmail: (body.submittedToEmail as string) || null,
        submittedToExternal: (body.submittedToExternal as boolean) || false,

        manufacturer: (body.manufacturer as string) || null,
        modelNumber: (body.modelNumber as string) || null,
        dateSubmitted: body.dateSubmitted ? new Date(body.dateSubmitted as string) : new Date(),
        dateRequired: body.dateRequired ? new Date(body.dateRequired as string) : null,
        dueDate: body.dueDate ? new Date(body.dueDate as string) : null,

        procurementStatus: (body.procurementStatus as string) || "not_ordered",
        ballInCourt: (body.ballInCourt as string) || (body.submittedToCompany as string) || null,

        linkedRfiId: (body.linkedRfiId as number) || null,
        parentSubmittalId: (body.parentSubmittalId as number) || null,
        revisionNumber: (body.revisionNumber as number) || 0,

        distributionList: (body.distributionList as string[]) || [],
        attachmentsJson: (body.attachmentsJson as string[]) || [],
      }).returning();

      await writer.insert(activityLogTable).values({
        projectId,
        userId: req.user!.userId,
        userFullName: req.user!.fullName,
        userCompanyName: req.user!.companyName,
        actionType: "create",
        entityType: "submittal",
        entityId: submittal.id,
        details: `Created submittal ${number}: ${body.title}`,
      });

      return submittal;
    });
    res.status(201).json({ ...subToJson(submittal), submittedByName: req.user!.fullName });

    // ── T4: Submittal Assigned email ────────────────────────────────────────
    if (submittal.submittedToEmail) {
      setImmediate(async () => {
        try {
          const project = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
          const recipientUser = await db.select().from(usersTable).where(eq(usersTable.email, submittal.submittedToEmail!)).limit(1);
          const prefs = recipientUser[0]?.notificationPreferences;
          if (!notifEnabled(prefs, "submittal_assigned")) return;
          const lang = getUserLang(prefs);
          const dueStr = submittal.dateRequired ? formatCalendarDate(submittal.dateRequired) : null;
          await sendEmail({
            to: submittal.submittedToEmail!,
            subject: lang === "es"
              ? `Nuevo Entregable para Revisión: ${submittal.number} — ${submittal.title}`
              : `New Submittal for Review: ${submittal.number} — ${submittal.title}`,
            html: makeSubmittalAssignedEmail({
              lang,
              submittalNumber: submittal.number,
              title: submittal.title,
              specSection: submittal.specSection,
              projectName: project[0]?.name || "Unknown Project",
              submittedByName: req.user!.fullName,
              dateRequired: dueStr,
              projectId,
            }),
          });
        } catch (emailError) {
          console.error("[submittals] Failed to send submittal assigned email:", emailError instanceof Error ? emailError.message : emailError);
        }
      });
    }
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Bad request" });
  }
});

// GET /projects/:projectId/submittals/export-excel
router.get("/projects/:projectId/submittals/export-excel", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const subs = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt)))
      .orderBy(submittalsTable.createdAt);

    const filteredSubs = filterSubmittalLogExport(req, subs);
    if (filteredSubs.length === 0) {
      res.status(400).json({ error: "No visible submittals match the export filters" });
      return;
    }
    const filterSummary = submittalLogFilterSummary(req, filteredSubs.length, subs.length);
    const projectLabel = project ? `${project.name}${project.code ? ` (${project.code})` : ""}` : `Project ${projectId}`;
    const fmt = (value: Date | string | null | undefined) => formatCalendarDate(value, "en-US", "");
    const daysOutstanding = (value: Date | string | null | undefined) => {
      if (!value) return "";
      return Math.ceil((new Date(value).getTime() - Date.now()) / 86400000);
    };
    const rows = filteredSubs.map(s => ({
      "Number": s.number,
      "Revision": s.revisionNumber ?? 0,
      "Title": s.title,
      "Trade": s.trade || "",
      "Floor": s.floor || "",
      "Responsible Company": s.responsibleCompany || "",
      "Type": s.submittalCategory || s.submittalType || "",
      "Status": s.status || "",
      "Spec Section": s.specSection || "",
      "Submitted By Company": s.submittedByCompany || "",
      "Submitted By Contact": s.submittedByPerson || "",
      "Submitted By Email": s.submittedByEmail || "",
      "Submitted To Company": s.submittedToCompany || "",
      "Submitted To Contact": s.submittedToPerson || "",
      "Submitted To Email": s.submittedToEmail || "",
      "Date Submitted": fmt(s.dateSubmitted),
      "Date Required": fmt(s.dateRequired || s.dueDate),
      "Days Outstanding": daysOutstanding(s.dateRequired || s.dueDate),
      "Ball in Court": s.ballInCourt || "",
      "Linked RFI": s.linkedRfiId ? `RFI-${s.linkedRfiId}` : "",
      "Attachments": ((s.attachmentsJson as string[] | null) || []).map(attachmentDisplayName).join("; "),
      "Description": s.description || "",
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([
      ["BIMLog by IgniteSmart", projectLabel],
      ["Submittals — Current View", `Generated ${new Date().toLocaleString("en-US")}`],
      ["Filters", filterSummary],
      [],
    ]);
    XLSX.utils.sheet_add_json(worksheet, rows, { origin: "A5" });
    const headers = Object.keys(rows[0] || {
      "Number": "", "Revision": "", "Title": "", "Trade": "", "Floor": "", "Responsible Company": "", "Type": "", "Status": "", "Spec Section": "",
      "Submitted By Company": "", "Submitted By Contact": "", "Submitted By Email": "", "Submitted To Company": "", "Submitted To Contact": "",
      "Submitted To Email": "", "Date Submitted": "", "Date Required": "", "Days Outstanding": "", "Ball in Court": "", "Linked RFI": "",
      "Attachments": "", "Description": "",
    });
    worksheet["!cols"] = headers.map(header => {
      const maxValue = Math.max(header.length, ...rows.map(row => String((row as Record<string, unknown>)[header] || "").length));
      return { wch: Math.min(Math.max(maxValue + 2, 12), 45) };
    });
    worksheet["!autofilter"] = {
      ref: XLSX.utils.encode_range({
        s: { r: 4, c: 0 },
        e: { r: Math.max(rows.length + 4, 4), c: headers.length - 1 },
      }),
    };
    XLSX.utils.book_append_sheet(workbook, worksheet, "Submittal Log");
    const buffer = XLSX.write(workbook, canonicalSpreadsheetWriteOptions({ type: "buffer", bookType: "xlsx" }));
    const fileBase = String(project?.code || project?.name || `Project${projectId}`).replace(/[^\w.-]+/g, "-");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fileBase}-Submittals-Current-View.xlsx"`);
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.get("/projects/:projectId/submittals/export-all", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const subs = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt)))
      .orderBy(submittalsTable.createdAt);
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const [exportingCompany] = await db
      .select({ name: companiesTable.name })
      .from(usersTable)
      .innerJoin(companiesTable, eq(companiesTable.id, usersTable.companyId))
      .where(eq(usersTable.id, req.user!.userId))
      .limit(1);

    const filteredSubs = filterSubmittalLogExport(req, subs);
    const filterSummary = submittalLogFilterSummary(req, filteredSubs.length, subs.length);
    const doc = createPdfDocument({ margin: LOG_MARGIN, size: "LETTER", layout: "landscape", autoFirstPage: true, bufferPages: true });
    doc.page.margins.bottom = 0;
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => {
      const buf = Buffer.concat(chunks);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName("Submittals — Current View")}"`);
      res.setHeader("Content-Length", buf.length);
      res.send(buf);
    });

    let y = LOG_MARGIN;

    // Header band
    doc.rect(0, 0, LOG_W, 60).fill(REPORT_THEMES.submittal.log.dark);
    doc.fillColor("white").fontSize(16).font("Helvetica-Bold")
      .text(`${exportingCompany?.name || "Company"}  |  SUBMITTALS — CURRENT VIEW`, LOG_MARGIN, 10, { width: LOG_CONTENT_W, lineBreak: false, ellipsis: true });
    doc.fillColor("#93C5FD").fontSize(9).font("Helvetica")
      .text(`${project?.name || "Project"} | Generated ${new Date().toLocaleDateString()}`, LOG_MARGIN, 29, { width: LOG_CONTENT_W, lineBreak: false });
    doc.fillColor("white").fontSize(9)
      .text(`${filteredSubs.length} visible of ${subs.length} submittals`, LOG_MARGIN + LOG_CONTENT_W - 260, 29, { width: 260, align: "right", lineBreak: false });
    doc.fillColor("#DBEAFE").fontSize(7.5)
      .text(filterSummary, LOG_MARGIN, 45, { width: LOG_CONTENT_W, lineBreak: false });
    y = 70;

    // Column defs (landscape 792-72=720 content)
    const COLS = [
      { label: "Number",         w: 54 },
      { label: "Rev",            w: 34 },
      { label: "Title",          w: 94 },
      { label: "Type",           w: 58 },
      { label: "Status",         w: 62 },
      { label: "Submitted By",   w: 72 },
      { label: "Submitted To",   w: 72 },
      { label: "Date Submitted", w: 60 },
      { label: "Date Required",  w: 60 },
      { label: "Days Out",       w: 44 },
      { label: "Ball in Court",  w: 110 },
    ];

    let pageNumber = 1;
    let cx = LOG_MARGIN;
    const drawColumnHeader = () => {
      const headerHeight = 24;
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, headerHeight).fill("#EFF6FF");
      cx = LOG_MARGIN;
      COLS.forEach(col => {
        doc.fillColor("#1E3A5F").fontSize(7).font("Helvetica-Bold")
          .text(col.label, cx + 3, y + 5, {
            width: col.w - 6,
            height: headerHeight - 8,
            ellipsis: true,
          });
        cx += col.w;
      });
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, headerHeight).stroke("#BFDBFE");
      y += headerHeight;
    };
    drawColumnHeader();

    const STATUS_COLORS: Record<string, string> = {
      approved: "#15803D", approved_as_noted: "#1D4ED8", rejected: "#DC2626",
      revise_resubmit: "#EA580C", under_review: "#B45309", submitted: "#374151", pending: "#9CA3AF",
    };

    filteredSubs.forEach((sub, idx) => {
      const rowH = 30;
      if (y + rowH > LOG_CONTENT_BOT) {
        doc.addPage();
        doc.page.margins.bottom = 0;
        pageNumber += 1;
        doc.rect(0, 0, LOG_W, 60).fill(REPORT_THEMES.submittal.log.dark);
        doc.fillColor("white").fontSize(14).font("Helvetica-Bold")
          .text(`${exportingCompany?.name || "Company"}  |  SUBMITTALS — CURRENT VIEW — CONTINUED`, LOG_MARGIN, 12, { width: LOG_CONTENT_W, lineBreak: false, ellipsis: true });
        doc.fillColor("#DBEAFE").fontSize(8).font("Helvetica")
          .text(`${project?.name || "Project"}${project?.code ? ` (${project.code})` : ""}`, LOG_MARGIN, 33, { width: LOG_CONTENT_W - 120, lineBreak: false, ellipsis: true });
        doc.fillColor("#DBEAFE").fontSize(8).font("Helvetica")
          .text(`Page ${pageNumber}`, LOG_MARGIN + LOG_CONTENT_W - 120, 33, { width: 120, align: "right", lineBreak: false });
        y = 70;
        drawColumnHeader();
      }
      const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, rowH).fill(bg);

      const days = sub.dateRequired
        ? Math.ceil((new Date(sub.dateRequired).getTime() - Date.now()) / 86400000)
        : null;
      const daysStr = days !== null ? (days < 0 ? `${Math.abs(days)}d over` : `${days}d`) : "-";

      const rawStatus = sub.status || "-";
      const vals = [
        sub.number,
        `R${sub.revisionNumber ?? 0}`,
        sub.title,
        (sub.submittalCategory || sub.submittalType || "").replace(/_/g, " "),
        rawStatus.replace(/_/g, " "),
        sub.submittedByCompany || "-",
        sub.submittedToCompany || "-",
        formatCalendarDate(sub.dateSubmitted),
        formatCalendarDate(sub.dateRequired || sub.dueDate),
        daysStr,
        sub.ballInCourt || "-",
      ];

      cx = LOG_MARGIN;
      COLS.forEach((col, ci) => {
        const color = ci === 4 ? (STATUS_COLORS[rawStatus] || "#374151") : "#374151";
        doc.fillColor(color).fontSize(6.5).font(ci === 0 ? "Helvetica-Bold" : "Helvetica")
          .text(String(vals[ci] ?? "-"), cx + 3, y + 4, {
            width: col.w - 6,
            height: rowH - 8,
            ellipsis: true,
          });
        cx += col.w;
      });
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, rowH).stroke("#F1F5F9");
      y += rowH;
    });

    if (filteredSubs.length === 0) {
      doc.fillColor("#64748B").fontSize(10).font("Helvetica")
        .text(
          "No submittals match the selected current-view filters. This empty result is intentional.",
          LOG_MARGIN,
          y + 24,
          { width: LOG_CONTENT_W, align: "center" },
        );
    }
    const generatedAt = new Date();
    const reportNumber = `SUB-CURRENT-${project?.code || projectId}-${generatedAt.toISOString().slice(0, 10).replace(/-/g, "")}`;
    addPageNumbers(doc, {
      margin: LOG_MARGIN,
      footerY: LOG_H - 22,
      fingerprintY: LOG_H - 34,
      companyName: exportingCompany?.name || "Company",
      projectName: project?.name,
      reportNumber,
      timestamp: generatedAt.toISOString(),
      contentHash: computeContentHash({
        projectId,
        filterSummary,
        rows: filteredSubs.map((sub) => ({
          id: sub.id,
          number: sub.number,
          title: sub.title,
          status: sub.status,
          dateSubmitted: sub.dateSubmitted,
          dateRequired: sub.dateRequired,
          ballInCourt: sub.ballInCourt,
        })),
      }),
    });
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// Live tracker exports must stay before /submittals/:submittalId.
router.get("/projects/:projectId/submittals/tracker-excel", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const subs = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt)))
      .orderBy(submittalsTable.createdAt);

    const filteredSubs = filterTrackerSubmittals(req, subs);
    const rows = trackerRows(filteredSubs);
    const summaryRows = trackerSummaryRows(filteredSubs);
    const workbook = XLSX.utils.book_new();
    const projectName = project?.name || `Project ${projectId}`;
    const generatedAt = new Date().toLocaleString("en-US");
    const filterSummary = [
      req.query.floor ? `Level: ${req.query.floor}` : "All building levels",
      req.query.trade ? `Trade: ${req.query.trade}` : "All trades",
      req.query.type ? `Drawing Type: ${req.query.type}` : "All drawing types",
      req.query.date ? `Date: ${req.query.date}` : "All dates",
      req.query.status ? `Status: ${req.query.status}` : "All review statuses",
    ].join(" | ");

    const trackerColumns = [
      "Floor", "Shop", "Sleeve V", "Sleeve H", "Submittal", "Date", "Description", "Status", "Version", "RFI Open", "RFI Close", "RFI Description",
    ];
    const trackerSheet = XLSX.utils.aoa_to_sheet([
      ["BIMLog by IgniteSmart", projectName],
      ["Shop Drawing Control", `Generated ${generatedAt}`],
      ["Filters", filterSummary],
      trackerColumns,
    ]);
    XLSX.utils.sheet_add_json(trackerSheet, rows, { origin: "A5", header: trackerColumns, skipHeader: true });
    trackerSheet["!autofilter"] = {
      ref: XLSX.utils.encode_range({ s: { r: 3, c: 0 }, e: { r: Math.max(3, rows.length + 3), c: trackerColumns.length - 1 } }),
    };
    trackerSheet["!cols"] = trackerColumns.map((key) => ({
      wch: Math.min(52, Math.max(10, key.length + 2, ...rows.map((row) => String((row as Record<string, unknown>)[key] ?? "").length + 2))),
    }));
    XLSX.utils.book_append_sheet(workbook, trackerSheet, "Tracking Table");

    const summaryColumns = ["Building Level", "Shop", "Sleeve V", "Sleeve H", "Other", "Total", "Pending", "Approved", "Overdue"];
    const summarySheet = XLSX.utils.aoa_to_sheet([
      ["BIMLog by IgniteSmart", projectName],
      ["Shop Drawing Control Summary", `Generated ${generatedAt}`],
      ["Filters", filterSummary],
      summaryColumns,
    ]);
    XLSX.utils.sheet_add_json(summarySheet, summaryRows, { origin: "A5", header: summaryColumns, skipHeader: true });
    summarySheet["!autofilter"] = {
      ref: XLSX.utils.encode_range({ s: { r: 3, c: 0 }, e: { r: Math.max(3, summaryRows.length + 3), c: summaryColumns.length - 1 } }),
    };
    summarySheet["!cols"] = summaryColumns.map((key) => ({
      wch: Math.min(24, Math.max(12, key.length + 2, ...summaryRows.map((row) => String((row as Record<string, unknown>)[key] ?? "").length + 2))),
    }));
    XLSX.utils.book_append_sheet(workbook, summarySheet, "Summary by Level");

    const detailColumns = ["Submittal No", "Trade", "Drawing Type", "Responsible Company", "Attachments", "Notes"];
    const detailSheet = XLSX.utils.aoa_to_sheet([
      ["BIMLog by IgniteSmart", projectName],
      ["Shop Drawing Control Details", `Generated ${generatedAt}`],
      ["Filters", filterSummary],
      detailColumns,
    ]);
    XLSX.utils.sheet_add_json(detailSheet, rows, { origin: "A5", header: detailColumns, skipHeader: true });
    detailSheet["!autofilter"] = {
      ref: XLSX.utils.encode_range({ s: { r: 3, c: 0 }, e: { r: Math.max(3, rows.length + 3), c: detailColumns.length - 1 } }),
    };
    detailSheet["!cols"] = detailColumns.map((key) => ({
      wch: Math.min(56, Math.max(12, key.length + 2, ...rows.map((row) => String((row as Record<string, unknown>)[key] ?? "").length + 2))),
    }));
    XLSX.utils.book_append_sheet(workbook, detailSheet, "Details");

    const buffer = XLSX.write(workbook, canonicalSpreadsheetWriteOptions({ type: "buffer", bookType: "xlsx" }));
    const projectCode = (project?.code || project?.name || `Project-${projectId}`).replace(/[^A-Za-z0-9_-]/g, "-");

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${projectCode}-Shop-Drawing-Control.xlsx"`);
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.get("/projects/:projectId/submittals/tracker-pdf", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const subs = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt)))
      .orderBy(submittalsTable.createdAt);

    const filteredSubs = filterTrackerSubmittals(req, subs);
    const rows = trackerRows(filteredSubs);
    const doc = createPdfDocument({ margin: LOG_MARGIN, size: "LETTER", layout: "landscape", autoFirstPage: true, bufferPages: true });
    doc.page.margins.bottom = 0;
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => {
      const buf = Buffer.concat(chunks);
      const projectCode = (project?.code || project?.name || `Project-${projectId}`).replace(/[^A-Za-z0-9_-]/g, "-");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName("Shop Drawing Control Report")}"`);
      res.setHeader("Content-Length", buf.length);
      res.send(buf);
    });

    const filterSummary = [
      req.query.floor ? `Level: ${req.query.floor}` : "All building levels",
      req.query.trade ? `Trade: ${req.query.trade}` : "All trades",
      req.query.type ? `Drawing Type: ${req.query.type}` : "All drawing types",
      req.query.date ? `Date: ${req.query.date}` : "All dates",
      req.query.status ? `Status: ${req.query.status}` : "All review statuses",
    ].join(" | ");

    const generatedAt = new Date();
    const contentHash = computeContentHash({ projectId, filters: req.query, rows });
    const reportNumber = `SHOP-${contentHash.slice(0, 10).toUpperCase()}`;
    const drawChrome = () => drawBrandedHeader(doc, {
      margin: LOG_MARGIN,
      companyName: req.user!.companyName || "Company",
      projectName: project?.name || "Project",
      projectCode: project?.code,
      title: "Shop Drawing Control Report",
      subtitle: filterSummary,
      reportNumber,
      reportDate: generatedAt,
      theme: REPORT_THEMES.submittal.tracker,
    }) + 12;
    let y = drawChrome();

    const stats = [
      ["Total", rows.length],
      ["Missing Due Date", rows.filter((r) => !r["Date"]).length],
      ["Missing Company", rows.filter((r) => !r["Responsible Company"]).length],
      ["RFIs Linked", rows.filter((r) => r["RFI Open"]).length],
    ];
    const statW = LOG_CONTENT_W / stats.length;
    stats.forEach(([label, value], idx) => {
      const x = LOG_MARGIN + idx * statW;
      doc.rect(x, y, statW - 8, 38).stroke("#CBD5E1");
      doc.fillColor("#1E3A5F").fontSize(15).font("Helvetica-Bold")
        .text(String(value), x + 8, y + 8, { width: statW - 24, align: "center", lineBreak: false });
      doc.fillColor("#64748B").fontSize(7).font("Helvetica-Bold")
        .text(String(label).toUpperCase(), x + 8, y + 26, { width: statW - 24, align: "center", lineBreak: false });
    });
    y += 52;

    const cols = [
      { key: "Floor", label: "Floor", w: 42 },
      { key: "Shop", label: "Shop", w: 32 },
      { key: "Sleeve V", label: "Sleeve V", w: 40 },
      { key: "Sleeve H", label: "Sleeve H", w: 40 },
      { key: "Submittal", label: "Submittal", w: 58 },
      { key: "Date", label: "Date", w: 48 },
      { key: "Description", label: "Description", w: 150 },
      { key: "Status", label: "Status", w: 50 },
      { key: "Version", label: "Version", w: 38 },
      { key: "RFI Open", label: "RFI Open", w: 52 },
      { key: "RFI Close", label: "RFI Close", w: 48 },
      { key: "RFI Description", label: "RFI Description", w: LOG_CONTENT_W - (42 + 32 + 40 + 40 + 58 + 48 + 150 + 50 + 38 + 52 + 48) },
    ] as const;

    const drawHeader = () => {
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, 17).fill("#EFF6FF");
      let x = LOG_MARGIN;
      cols.forEach((col) => {
        doc.fillColor("#1E3A5F").fontSize(6.8).font("Helvetica-Bold")
          .text(col.label, x + 3, y + 5, { width: col.w - 6, lineBreak: false });
        x += col.w;
      });
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, 17).stroke("#BFDBFE");
      y += 17;
    };

    drawHeader();
    rows.forEach((row, idx) => {
      const rowH = 18;
      if (y + rowH > LOG_CONTENT_BOT) {
        doc.addPage();
        doc.page.margins.bottom = 0;
        y = drawChrome();
        drawHeader();
      }
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, rowH).fill(idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC");
      let x = LOG_MARGIN;
      cols.forEach((col) => {
        const value = String((row as Record<string, unknown>)[col.key] || "-");
        doc.fillColor("#334155").fontSize(6.1).font(col.key === "Floor" ? "Helvetica-Bold" : "Helvetica")
          .text(value, x + 3, y + 5, { width: col.w - 6, lineBreak: false });
        x += col.w;
      });
      doc.rect(LOG_MARGIN, y, LOG_CONTENT_W, rowH).stroke("#F1F5F9");
      y += rowH;
    });

    addPageNumbers(doc, {
      margin: LOG_MARGIN,
      footerY: LOG_H - 22,
      fingerprintY: LOG_H - 36,
      contentHash,
      companyName: req.user!.companyName || "Company",
      projectName: project?.name || "Project",
      reportNumber,
      timestamp: generatedAt.toISOString(),
    });
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.patch("/projects/:projectId/submittals/:submittalId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const body = req.body as Record<string, unknown>;

    const updated = await db.transaction(async tx => {
      const [existing] = await tx.select().from(submittalsTable)
        .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1).for("update");
      if (!existing) { res.status(404).json({ error: "Submittal not found" }); return; }
      if (rejectStaleSubmittalMutation(res, body.expectedUpdatedAt, existing.updatedAt)) return;

      if (existing.reviewDecision || existing.reviewedAt || existing.deletedAt ||
          ["approved", "approved_as_noted", "closed", "rejected", "revise_resubmit", "not_required"].includes(existing.status)) {
        res.status(409).json({ code: "SUBMITTAL_REVIEW_LOCKED", error: "Create a revision to change a reviewed submittal." }); return;
      }
      const updates: Record<string, unknown> = { updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)) };
      if (body.status !== undefined && body.status !== existing.status) {
        if (!["draft", "pending", "submitted", "under_review"].includes(String(body.status)) || typeof body.status !== "string") {
          res.status(422).json({ code: "INVALID_SUBMITTAL_STATUS", error: "Use the review action for a decision." }); return;
        }
        if (existing.reviewDecision && body.status !== "closed") {
          res.status(409).json({ error: "Create a revision to reopen a reviewed submittal." }); return;
        }
      }
      for (const key of ["reviewDecision", "reviewedAt", "reviewerName", "rejectionReason", "complianceNotes"] as const) {
        if (body[key] !== undefined && String(body[key] ?? "") !== String(existing[key] ?? "")) {
          res.status(422).json({ error: "Use the review action to record a decision." }); return;
        }
      }
      const textFields = [
        "title", "description", "status", "specSection", "drawingNumber", "drawingTitle",
        "submittalCategory", "submittalType", "trade", "floor", "responsibleCompany",
        "submittedByCompany", "submittedByPerson", "submittedByEmail", "submittedByPhone", "submittedByAddress",
        "submittedToCompany", "submittedToPerson", "submittedToEmail",
        "manufacturer", "modelNumber", "procurementStatus", "ballInCourt",
      ];
      textFields.forEach(f => { if (body[f] !== undefined) updates[f] = body[f]; });
      if (body.dueDate !== undefined) updates.dueDate = body.dueDate ? new Date(body.dueDate as string) : null;
      if (body.dateRequired !== undefined) updates.dateRequired = body.dateRequired ? new Date(body.dateRequired as string) : null;
      if (body.dateSubmitted !== undefined) updates.dateSubmitted = body.dateSubmitted ? new Date(body.dateSubmitted as string) : null;
      if (body.linkedRfiId !== undefined) updates.linkedRfiId = body.linkedRfiId || null;
      if (body.submittedToExternal !== undefined) updates.submittedToExternal = body.submittedToExternal;
      if (body.distributionList !== undefined) updates.distributionList = body.distributionList;
      if (body.attachmentsJson !== undefined) updates.attachmentsJson = body.attachmentsJson;
      if (body.ballInCourtHistory !== undefined) updates.ballInCourtHistory = body.ballInCourtHistory;

      const [updated] = await tx.update(submittalsTable).set(updates)
        .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).returning();

      await tx.insert(activityLogTable).values({
        projectId,
        userId: req.user!.userId,
        userFullName: req.user!.fullName,
        userCompanyName: req.user!.companyName,
        actionType: "update",
        entityType: "submittal",
        entityId: submittalId,
        details: `Updated submittal ${updated.number}${body.status ? ` → ${body.status}` : ""}`,
      });

      return updated;
    });
    if (!updated) return;
    const submitter = await db.select().from(usersTable).where(eq(usersTable.id, updated.submittedById)).limit(1);
    res.json({ ...subToJson(updated), submittedByName: submitter[0]?.fullName || "" });

    // ── T7: Procurement Before Approval email ───────────────────────────────
    const procurementAlertStatuses = ["on_order", "delivered", "installed"];
    const notApproved = !["approved", "approved_as_noted"].includes(updated.status);
    if (procurementAlertStatuses.includes(updated.procurementStatus || "") && notApproved) {
      setImmediate(async () => {
        try {
          const project = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
          const projectName = project[0]?.name || "Unknown Project";
          const admins = await db.select().from(projectMembersTable)
            .where(and(eq(projectMembersTable.projectId, projectId), eq(projectMembersTable.status, "active"), inArray(projectMembersTable.role, await getRolesByPermission("admin"))));
          for (const admin of admins) {
            const adminUser = await db.select().from(usersTable).where(eq(usersTable.id, admin.userId)).limit(1);
            if (!adminUser[0]?.email) continue;
            const prefs = adminUser[0].notificationPreferences;
            if (!notifEnabled(prefs, "procurement_alert")) continue;
            const lang = getUserLang(prefs);
            await sendEmail({
              to: adminUser[0].email,
              subject: lang === "es"
                ? `ALERTA: Adquisición Antes de Aprobación — ${updated.number}`
                : `ALERT: Procurement Before Approval — ${updated.number}`,
              html: makeProcurementAlertEmail({
                lang,
                submittalNumber: updated.number,
                title: updated.title,
                procurementStatus: (updated.procurementStatus || "").replace(/_/g, " "),
                projectName,
                projectId,
              }),
            });
          }
        } catch (emailError) {
          console.error("[submittals] Failed to send procurement alert email:", emailError instanceof Error ? emailError.message : emailError);
        }
      });
    }
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Bad request" });
  }
});

// ─── POST /projects/:projectId/submittals/:submittalId/view ───────────────────
router.post("/projects/:projectId/submittals/:submittalId/view", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const [record] = await db.select({id:submittalsTable.id}).from(submittalsTable)
      .where(and(eq(submittalsTable.id,submittalId),eq(submittalsTable.projectId,projectId))).limit(1);
    if (!record) { res.status(404).json({error:"not_found"}); return; }
    await db.insert(submittalViewEventsTable).values({
      submittalId,
      userId: req.user!.userId,
      userFullName: req.user!.fullName,
      userCompanyName: req.user!.companyName,
      eventType: "viewed",
    });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── GET /projects/:projectId/submittals/:submittalId/viewed-by ───────────────
router.get("/projects/:projectId/submittals/:submittalId/viewed-by", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const [record] = await db.select({id:submittalsTable.id}).from(submittalsTable)
      .where(and(eq(submittalsTable.id,submittalId),eq(submittalsTable.projectId,projectId))).limit(1);
    if (!record) { res.status(404).json({error:"not_found"}); return; }
    const owner = await ownsViewerHistory(projectId,req.user!.userId);
    const events = await db.select().from(submittalViewEventsTable)
      .where(and(eq(submittalViewEventsTable.submittalId, submittalId), owner ? undefined : eq(submittalViewEventsTable.userId,req.user!.userId)))
      .orderBy(submittalViewEventsTable.viewedAt);
    res.json(events.map(e => ({ ...e, viewedAt: e.viewedAt.toISOString() })));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── POST /projects/:projectId/submittals/:submittalId/respond ────────────────
router.post("/projects/:projectId/submittals/:submittalId/respond", authMiddleware, requirePermission("admin"), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const body = req.body as {
      reviewDecision: string;
      complianceNotes?: string;
      rejectionReason?: string;
      expectedUpdatedAt?: string;
    };

    const decision = await db.transaction(async tx => {
      const [existing] = await tx.select().from(submittalsTable)
        .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1).for("update");
      if (!existing) { res.status(404).json({ error: "Submittal not found" }); return; }
      if (rejectStaleSubmittalMutation(res, body.expectedUpdatedAt, existing.updatedAt)) return;

      const statusMap: Record<string, string> = {
        approved: "approved",
        approved_as_noted: "approved_as_noted",
        revise_resubmit: "revise_resubmit",
        rejected: "rejected",
        not_required: "not_required",
      };
      if (typeof body.reviewDecision !== "string" || !Object.prototype.hasOwnProperty.call(statusMap, body.reviewDecision)) {
        res.status(422).json({ error: "Unknown review decision." }); return;
      }
      // The row lock above serializes review with the edit and its audit entry.
      const [priorEdit] = await tx.select({ id: activityLogTable.id }).from(activityLogTable)
        .where(and(eq(activityLogTable.projectId, projectId), eq(activityLogTable.entityType, "submittal"),
          eq(activityLogTable.entityId, submittalId), eq(activityLogTable.actionType, "update"),
          eq(activityLogTable.userId, req.user!.userId))).limit(1);
      if (existing.submittedById === req.user!.userId || priorEdit) {
        res.status(403).json({ code: "INDEPENDENT_REVIEW_REQUIRED", error: "A different reviewer is required." }); return;
      }
      if (existing.reviewDecision || existing.reviewedAt || existing.deletedAt || ["approved", "approved_as_noted", "closed", "rejected", "revise_resubmit", "not_required"].includes(existing.status)) {
        res.status(409).json({code: "SUBMITTAL_REVIEW_LOCKED", error: "A new submission is required for another review."}); return;
      }
      const newStatus = statusMap[body.reviewDecision];

      // ── Rapid approval detection ──────────────────────────────────────────────
      let rapidApprovalFlag = existing.rapidApprovalFlag ?? false;
      if (body.reviewDecision === "approved" || body.reviewDecision === "approved_as_noted") {
        const viewEvents = await tx.select().from(submittalViewEventsTable)
          .where(eq(submittalViewEventsTable.submittalId, submittalId))
          .orderBy(submittalViewEventsTable.viewedAt)
          .limit(1);
        if (viewEvents.length > 0) {
          const firstOpenMs = new Date(viewEvents[0].viewedAt).getTime();
          const nowMs = Date.now();
          if (nowMs - firstOpenMs < 60_000) {
            rapidApprovalFlag = true;
            await tx.insert(activityLogTable).values({
              projectId,
              userId: req.user!.userId,
              userFullName: req.user!.fullName,
              userCompanyName: req.user!.companyName,
              actionType: "warning",
              entityType: "submittal",
              entityId: submittalId,
              details: `RAPID APPROVAL WARNING: Submittal ${existing.number} was approved in under 60 seconds of first being opened. Review may be inadequate.`,
            });
          }
        }
      }

      const [updated] = await tx.update(submittalsTable).set({
        status: newStatus,
        reviewDecision: body.reviewDecision,
        complianceNotes: body.complianceNotes || null,
        rejectionReason: body.rejectionReason || null,
        reviewerName: req.user!.fullName,
        reviewedAt: new Date(),
        rapidApprovalFlag,
        updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
      }).where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).returning();

      await tx.insert(activityLogTable).values({
        projectId,
        userId: req.user!.userId,
        userFullName: req.user!.fullName,
        userCompanyName: req.user!.companyName,
        actionType: "review",
        entityType: "submittal",
        entityId: submittalId,
        details: `Review decision on ${existing.number}: ${body.reviewDecision}${body.rejectionReason ? ` — ${body.rejectionReason}` : ""}`,
      });

      if (existing.submittedById && existing.submittedById !== req.user!.userId) {
        const [activeAuthor] = await tx.select({id:projectMembersTable.userId}).from(projectMembersTable)
          .where(and(eq(projectMembersTable.projectId,projectId),eq(projectMembersTable.userId,existing.submittedById),
            eq(projectMembersTable.status,"active"))).limit(1);
        if (activeAuthor) await tx.insert(notificationsTable).values({
          userId:activeAuthor.id,projectId,type:"submittal_decision",title:`Submittal reviewed · ${existing.number}`,
          message:`Decision: ${body.reviewDecision}`,actionUrl:`/projects/${projectId}/submittals?submittal=${submittalId}`,
        });
      }
      return { existing, updated, rapidApprovalFlag };
    });
    if (!decision) return;
    const { existing, updated, rapidApprovalFlag } = decision;
    res.json(subToJson(updated));

    // ── T8: Rapid Approval email ────────────────────────────────────────────
    if (rapidApprovalFlag) {
      setImmediate(async () => {
        try {
          const project = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
          const projectName = project[0]?.name || "Unknown Project";
          const admins = await db.select().from(projectMembersTable)
            .where(and(eq(projectMembersTable.projectId, projectId), eq(projectMembersTable.status, "active"), inArray(projectMembersTable.role, await getRolesByPermission("admin"))));
          for (const admin of admins) {
            const adminUser = await db.select().from(usersTable).where(eq(usersTable.id, admin.userId)).limit(1);
            if (!adminUser[0]?.email) continue;
            const prefs = adminUser[0].notificationPreferences;
            if (!notifEnabled(prefs, "rapid_approval")) continue;
            const lang = getUserLang(prefs);
            await sendEmail({
              to: adminUser[0].email,
              subject: lang === "es"
                ? `ADVERTENCIA: Aprobación Rápida Detectada — ${existing.number}`
                : `WARNING: Rapid Approval Detected — ${existing.number}`,
              html: makeRapidApprovalEmail({
                lang,
                submittalNumber: existing.number,
                title: existing.title,
                reviewerName: req.user!.fullName,
                projectName,
                projectId,
              }),
            });
          }
        } catch (emailError) {
          console.error("[submittals] Failed to send rapid approval email:", emailError instanceof Error ? emailError.message : emailError);
        }
      });
    }
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Bad request" });
  }
});

// ─── POST /projects/:projectId/submittals/:submittalId/ai-check ───────────────
router.post("/projects/:projectId/submittals/:submittalId/ai-check", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });

    const [sub] = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1);
    if (!sub) { res.status(404).json({ error: "Submittal not found" }); return; }

    const anthropic = await getAnthropicClientForUser({
      userId: req.user!.userId,
      projectId,
      feature: "submittals.ai_check",
    });

    const prompt = `You are a BIM/AEC submittal review expert. Analyze this submittal for potential rejection risks based on the 7 most common causes.

Submittal details:
- Title: ${sub.title}
- Spec Section: ${sub.specSection || "Not specified"}
- Category: ${sub.submittalCategory || sub.submittalType}
- Manufacturer: ${sub.manufacturer || "Not specified"}
- Model Number: ${sub.modelNumber || "Not specified"}
- Description: ${sub.description || "Not provided"}

Evaluate against these 7 common rejection causes:
1. Wrong product specs (specs don't match what was specified)
2. Missing data (incomplete product information)
3. Improper substitution (submitting an alternative without justification)
4. Incomplete information (missing required sections)
5. Wrong coatings/finishes (doesn't match spec requirements)
6. Missing certifications (no test reports, listings, or certifications)
7. Overlooked accessories (missing associated components)

Respond ONLY with a JSON object in this exact format:
{
  "overall": "pass" | "possible_issue" | "fail",
  "aspects": [
    { "label": "Wrong product specs", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Missing data", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Improper substitution", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Incomplete information", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Wrong coatings/finishes", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Missing certifications", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" },
    { "label": "Overlooked accessories", "result": "pass" | "possible_issue" | "fail", "note": "brief assessment" }
  ],
  "summary": "one-sentence overall assessment"
}`;

    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 8192,
      messages: [{ role: "user", content: prompt }],
    });

    const raw = message.content[0].type === "text" ? message.content[0].text.trim() : "";
    const aiResult = JSON.parse(raw);

    await db.update(submittalsTable).set({
      aiCheckResult: aiResult,
      aiCheckRan: true,
      updatedAt: new Date(),
    }).where(eq(submittalsTable.id, submittalId));

    await db.insert(activityLogTable).values({
      projectId,
      userId: req.user!.userId,
      userFullName: req.user!.fullName,
      userCompanyName: req.user!.companyName,
      actionType: "ai_check",
      entityType: "submittal",
      entityId: submittalId,
      details: `AI compliance check on ${sub.number}: ${aiResult.overall} — ${aiResult.summary}`,
    });

    res.json(aiResult);
  } catch (error) {
    if (sendAiUsageError(res, error)) return;
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

async function handleAiAssistDescription(req: Request, res: Response) {
  try {
    const body = req.body as {
      userDescription?: string; specSection?: string; submittalCategory?: string; title?: string;
      trade?: string; floor?: string; manufacturer?: string; modelNumber?: string;
    };
    const projectId = Number(req.params.projectId);
    const anthropic = await getAnthropicClientForUser({
      userId: req.user!.userId,
      projectId: Number.isFinite(projectId) ? projectId : null,
      feature: "submittals.ai_assist_description",
    });

    const prompt = body.userDescription && body.userDescription.trim()
      ? `The user has written the following description of a submittal in plain informal language. Rewrite it as a formal, professional AEC/construction submittal description suitable for an architect or engineer's review. Keep it concise, precise, and technical. Do not add generic filler content. Just rewrite what the user wrote in formal professional language appropriate for an AIA transmittal document. Output only the rewritten description with no preamble or explanation.

User's original text:
${body.userDescription}`
      : `You are a BIM/AEC submittal expert. A contractor is preparing a submittal for:
- Title: ${body.title || "Not specified"}
- Spec Section: ${body.specSection || "Not specified"}
- Category: ${body.submittalCategory || "Not specified"}
- Trade: ${body.trade || "Not specified"}
- Floor/Area: ${body.floor || "Not specified"}
- Manufacturer: ${body.manufacturer || "Not specified"}
- Model Number: ${body.modelNumber || "Not specified"}

Write a concise, formal submittal description under 150 words that covers what is being submitted, its intended use, and relevant compliance or certification notes. Use only the text fields above. Do not imply that you reviewed attached files.`;

    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 800,
      messages: [{ role: "user", content: prompt }],
    });

    const suggestion = message.content[0].type === "text" ? message.content[0].text.trim() : "";
    res.json({ suggestion });
  } catch (error) {
    if (sendAiUsageError(res, error)) return;
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
}

// Project-level route is used by unsaved/new submittals. It stays before parameterized submittal routes.
router.post("/projects/:projectId/submittals/ai-assist-description", authMiddleware, requireProjectMember(), handleAiAssistDescription);

// Compatibility alias for older deployed clients that called the legacy /submittals/0 route.
router.post("/projects/:projectId/submittals/:submittalId/ai-assist-description", authMiddleware, requireProjectMember(), handleAiAssistDescription);

// --- POST /projects/:projectId/submittals/:submittalId/ai-email-draft ---
router.post("/projects/:projectId/submittals/:submittalId/ai-email-draft", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const body = req.body as {
      purpose?: string;
      notes?: string;
      draft?: Partial<typeof submittalsTable.$inferSelect>;
    };

    const [sub] = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1);
    if (!sub) { res.status(404).json({ error: "Submittal not found" }); return; }

    const [project] = await db.select({ name: projectsTable.name }).from(projectsTable)
      .where(eq(projectsTable.id, projectId)).limit(1);

    const draft = body.draft || {};
    const merged = { ...sub, ...draft };
    const attachments = Array.isArray(merged.attachmentsJson) ? merged.attachmentsJson : [];

    const anthropic = await getAnthropicClientForUser({
      userId: req.user!.userId,
      projectId,
      feature: "submittals.ai_email_draft",
    });

    const prompt = `You are a senior construction coordinator drafting a concise professional email about a submittal. This is a low-cost text-only assist. Use only the text fields below. Do not read or claim to have reviewed attached file contents.

Project: ${project?.name || "Unknown"}
Submittal Number: ${sub.number}
Title: ${merged.title || "Not specified"}
Status: ${merged.status || "Not specified"}
Spec Section: ${merged.specSection || "Not specified"}
Category: ${merged.submittalCategory || merged.submittalType || "Not specified"}
Trade: ${merged.trade || "Not specified"}
Floor/Area: ${merged.floor || "Not specified"}
Responsible Company: ${merged.responsibleCompany || "Not specified"}
Submitted By: ${merged.submittedByCompany || "Not specified"} / ${merged.submittedByPerson || "Not specified"} / ${merged.submittedByEmail || "Not specified"}
Submitted To: ${merged.submittedToCompany || "Not specified"} / ${merged.submittedToPerson || "Not specified"} / ${merged.submittedToEmail || "Not specified"}
Manufacturer: ${merged.manufacturer || "Not specified"}
Model Number: ${merged.modelNumber || "Not specified"}
Ball in Court: ${merged.ballInCourt || "Not specified"}
Date Submitted: ${merged.dateSubmitted || "Not specified"}
Date Required: ${merged.dateRequired || "Not specified"}
Description: ${merged.description || "Not provided"}
Attachment names only, not contents: ${attachments.length ? attachments.join("; ") : "None listed"}
User notes/instructions: ${body.notes || "None"}

Return only valid JSON with:
{
  "subject": "clear email subject",
  "body": "professional email body with greeting, concise message, clear requested action, and closing"
}`;

    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1200,
      messages: [{ role: "user", content: prompt }],
    });

    const text = message.content[0].type === "text" ? message.content[0].text.trim() : "{}";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    const draftResult = jsonMatch ? JSON.parse(jsonMatch[0]) : { subject: `${sub.number} - ${merged.title || "Submittal"}`, body: text };
    res.json({
      subject: String(draftResult.subject || `${sub.number} - ${merged.title || "Submittal"}`),
      body: String(draftResult.body || ""),
      mode: "text_only",
    });
  } catch (error) {
    if (sendAiUsageError(res, error)) return;
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── GET /projects/:projectId/submittals/:submittalId/export ──────────────────
router.get("/projects/:projectId/submittals/:submittalId/export", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });

    const [sub] = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1);
    if (!sub) { res.status(404).json({ error: "Submittal not found" }); return; }

    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const aiCheck = sub.aiCheckResult as typeof sub.aiCheckResult;
    const bic = (sub.ballInCourtHistory as Array<{ party: string; setAt: string; setBy: string }>) || [];
    const [exportingCompany] = await db
      .select({ name: companiesTable.name })
      .from(usersTable)
      .innerJoin(companiesTable, eq(companiesTable.id, usersTable.companyId))
      .where(eq(usersTable.id, req.user!.userId))
      .limit(1);

    const generatedAt = new Date();
    const companyName = exportingCompany?.name || "Company";
    const contentHash = computeContentHash({
      projectId,
      submittalId,
      submittal: sub,
      ballInCourtHistory: bic,
    });
    const doc = createPdfDocument({ margin: MARGIN, size: "LETTER", autoFirstPage: true, bufferPages: true });
    doc.page.margins.bottom = 0;
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => {
      const buf = Buffer.concat(chunks);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName(`${sub.number} - Submittal`)}"`);
      res.setHeader("Content-Length", buf.length);
      res.send(buf);
    });

    const drawRecordHeader = () => drawBrandedHeader(doc, {
      margin: MARGIN,
      companyName,
      projectName: project?.name || `Project ${projectId}`,
      projectCode: project?.code || undefined,
      title: `${sub.number} - Submittal`,
      subtitle: "Submittal Record",
      reportNumber: sub.number,
      reportDate: generatedAt,
      theme: REPORT_THEMES.submittal.detail,
    }) + 12;
    const addRecordPage = () => {
      doc.addPage();
      doc.page.margins.bottom = 0;
      return drawRecordHeader();
    };
    let y = drawRecordHeader();

    const sectionHeader = (label: string, color = "#1E3A5F") => {
      if (y > CONTENT_BOT - 20) y = addRecordPage();
      doc.rect(MARGIN, y, CONTENT_W, 18).fill(color);
      doc.fillColor("white").fontSize(8.5).font("Helvetica-Bold")
        .text(label, MARGIN + 8, y + 5, { lineBreak: false });
      doc.fillColor("black");
      y += 18;
    };

    const row2 = (l1: string, v1: string, l2?: string, v2?: string) => {
      const lw = 100; const half = CONTENT_W / 2 - 2;
      const valueWidth = half - lw - 6;
      doc.fontSize(7.5).font("Helvetica");
      const rowHeight = Math.max(
        14,
        doc.heightOfString(v1 || "—", { width: valueWidth }) + 8,
        l2 !== undefined ? doc.heightOfString(v2 || "—", { width: valueWidth }) + 8 : 0,
      );
      if (y + rowHeight > CONTENT_BOT) y = addRecordPage();
      doc.rect(MARGIN, y, lw, rowHeight).fill("#F8FAFC");
      doc.fillColor("#64748B").fontSize(6.5).font("Helvetica-Bold").text(l1, MARGIN + 3, y + 4, { width: lw - 4, lineBreak: false });
      doc.fillColor("#1E293B").fontSize(7.5).font("Helvetica").text(v1 || "—", MARGIN + lw + 3, y + 4, { width: valueWidth, height: rowHeight - 8, ellipsis: true });
      if (l2 !== undefined) {
        const col2x = MARGIN + half + 4;
        doc.rect(col2x, y, lw, rowHeight).fill("#F8FAFC");
        doc.fillColor("#64748B").fontSize(6.5).font("Helvetica-Bold").text(l2, col2x + 3, y + 4, { width: lw - 4, lineBreak: false });
        doc.fillColor("#1E293B").fontSize(7.5).font("Helvetica").text(v2 || "—", col2x + lw + 3, y + 4, { width: valueWidth, height: rowHeight - 8, ellipsis: true });
      }
      y += rowHeight;
    };

    const textBlock = (label: string, value: string) => {
      const lw = 100;
      const textH = Math.max(14, doc.heightOfString(value || "—", { width: CONTENT_W - lw - 6 }) + 8);
      if (y + textH > CONTENT_BOT) y = addRecordPage();
      doc.rect(MARGIN, y, lw, 14).fill("#F8FAFC");
      doc.fillColor("#64748B").fontSize(6.5).font("Helvetica-Bold").text(label, MARGIN + 3, y + 4, { width: lw - 4, lineBreak: false });
      if (textH > 14) doc.rect(MARGIN, y + 14, lw, textH - 14).fill("#F8FAFC");
      doc.fillColor("#1E293B").fontSize(8).font("Helvetica").text(value || "—", MARGIN + lw + 3, y + 4, { width: CONTENT_W - lw - 6 });
      y += textH;
    };

    // ── Rapid approval warning ────────────────────────────────────────────────
    if (sub.rapidApprovalFlag) {
      doc.rect(MARGIN, y, CONTENT_W, 22).fill("#FEF3C7");
      doc.rect(MARGIN, y, 4, 22).fill("#D97706");
      doc.fillColor("#B45309").fontSize(8).font("Helvetica-Bold")
        .text("RAPID APPROVAL FLAG: This submittal was approved in under 60 seconds of first being opened.", MARGIN + 10, y + 7, { width: CONTENT_W - 14, lineBreak: false });
      doc.fillColor("black"); y += 28;
    }

    // ── Header section ────────────────────────────────────────────────────────
    sectionHeader("SUBMITTAL HEADER");
    row2("Submittal No.", sub.number, "Project", project?.name || "—");
    row2("Title", sub.title, "Category", (sub.submittalCategory || sub.submittalType || "").replace(/_/g, " ").toUpperCase());
    row2("Spec Section", sub.specSection || "—", "Drawing No.", sub.drawingNumber || "—");
    row2("Drawing Title", sub.drawingTitle || "—", "Status", (sub.status || "—").replace(/_/g, " ").toUpperCase());
    row2("Date Submitted", formatCalendarDate(sub.dateSubmitted), "Date Required", formatCalendarDate(sub.dateRequired || sub.dueDate));
    row2("Review Decision", sub.reviewDecision ? sub.reviewDecision.replace(/_/g, " ").toUpperCase() : "Pending", "Reviewed", fmtD(sub.reviewedAt));
    y += 6;

    // ── Submitted By ──────────────────────────────────────────────────────────
    sectionHeader("SUBMITTED BY");
    row2("Company", sub.submittedByCompany || "—", "Contact", sub.submittedByPerson || "—");
    row2("Email", sub.submittedByEmail || "—", "Phone", sub.submittedByPhone || "—");
    if (sub.submittedByAddress) row2("Address", sub.submittedByAddress);
    y += 6;

    // ── Submitted To ──────────────────────────────────────────────────────────
    sectionHeader("SUBMITTED TO");
    row2("Company", sub.submittedToCompany || "—", "Contact", sub.submittedToPerson || "—");
    row2("Email", sub.submittedToEmail || "—", "External", sub.submittedToExternal ? "Yes" : "No");
    y += 6;

    // ── Product Information ───────────────────────────────────────────────────
    sectionHeader("PRODUCT INFORMATION");
    row2("Manufacturer", sub.manufacturer || "—", "Model No.", sub.modelNumber || "—");
    row2("Procurement", (sub.procurementStatus || "not_ordered").replace(/_/g, " "), "Ball in Court", sub.ballInCourt || "—");
    y += 4;
    const attachments = ((sub.attachmentsJson as string[] | null) || []).filter(Boolean);
    if (attachments.length > 0) {
      sectionHeader("ATTACHMENTS / PRODUCT FILES");
      textBlock("Files", attachments.map(attachmentDisplayName).join("\n"));
      y += 6;
    }
    textBlock("Description", sub.description || "—");
    y += 6;

    // ── Review Response ───────────────────────────────────────────────────────
    if (sub.reviewDecision) {
      sectionHeader("REVIEW RESPONSE", "#0F4C75");
      row2("Decision", sub.reviewDecision.replace(/_/g, " ").toUpperCase(), "Reviewer", sub.reviewerName || "—");
      row2("Date Reviewed", fmtD(sub.reviewedAt));
      if (sub.complianceNotes) textBlock("Compliance Notes", sub.complianceNotes);
      if (sub.rejectionReason) textBlock("Rejection Reason", sub.rejectionReason);
      y += 6;
    }

    // ── AI Compliance Check ───────────────────────────────────────────────────
    if (aiCheck && sub.aiCheckRan) {
      sectionHeader("AI COMPLIANCE CHECK RESULTS", "#4C1D95");
      const overallColor = aiCheck.overall === "pass" ? "#15803D" : aiCheck.overall === "fail" ? "#DC2626" : "#D97706";
      doc.rect(MARGIN, y, CONTENT_W, 16).fill("#F5F3FF");
      doc.fillColor(overallColor).fontSize(9).font("Helvetica-Bold")
        .text(`Overall: ${aiCheck.overall.toUpperCase().replace("_", " ")} — ${aiCheck.summary}`, MARGIN + 8, y + 4, { width: CONTENT_W - 16, lineBreak: false });
      doc.fillColor("black"); y += 18;

      const aspects = aiCheck.aspects || [];
      aspects.forEach((a, idx) => {
        if (y > CONTENT_BOT - 14) y = addRecordPage();
        const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
        doc.rect(MARGIN, y, CONTENT_W, 14).fill(bg);
        const rc = a.result === "pass" ? "#15803D" : a.result === "fail" ? "#DC2626" : "#D97706";
        doc.fillColor(rc).fontSize(7).font("Helvetica-Bold").text(a.result.toUpperCase().replace("_", " "), MARGIN + 3, y + 3.5, { width: 60, lineBreak: false });
        doc.fillColor("#1E3A5F").fontSize(7).font("Helvetica-Bold").text(a.label, MARGIN + 66, y + 3.5, { width: 120, lineBreak: false });
        doc.fillColor("#374151").fontSize(7).font("Helvetica").text(a.note, MARGIN + 190, y + 3.5, { width: CONTENT_W - 194, lineBreak: false });
        y += 14;
      });
      y += 6;
    }

    // ── Ball in Court History ─────────────────────────────────────────────────
    if (bic.length > 0) {
      sectionHeader("BALL IN COURT HISTORY");
      bic.forEach((entry, idx) => {
        if (y > CONTENT_BOT - 14) y = addRecordPage();
        const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
        doc.rect(MARGIN, y, CONTENT_W, 14).fill(bg);
        doc.fillColor("#1E293B").fontSize(8).font("Helvetica")
          .text(`${idx + 1}. ${fmtTs(entry.setAt)}  ·  ${entry.party}  ·  by ${entry.setBy}`, MARGIN + 4, y + 3.5, { width: CONTENT_W - 8, lineBreak: false });
        y += 14;
      });
      y += 6;
    }

    addPageNumbers(doc, {
      margin: MARGIN,
      footerY: 768,
      fingerprintY: 750,
      companyName,
      projectName: project?.name || `Project ${projectId}`,
      reportNumber: sub.number,
      timestamp: `Generated ${generatedAt.toLocaleString()}`,
      contentHash,
    });
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── GET /projects/:projectId/submittals/:submittalId/export-word ─────────────
router.get("/projects/:projectId/submittals/:submittalId/export-word", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });
    const [sub] = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1);
    if (!sub) { res.status(404).json({ error: "Submittal not found" }); return; }
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);

    const bic = (sub.ballInCourtHistory as Array<{ party: string; setAt: string; setBy: string }>) || [];
    const aiCheck = sub.aiCheckResult as { overall: string; aspects: Array<{ label: string; result: string; note: string }>; summary: string } | null;

    const row = (label: string, value: string) =>
      `<tr><td style="font-weight:bold;width:160px;padding:4px 8px;background:#F0F4F8;border:1px solid #CBD5E1">${label}</td>` +
      `<td style="padding:4px 8px;border:1px solid #CBD5E1">${value || "—"}</td></tr>`;

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>body{font-family:Arial,sans-serif;font-size:11pt;margin:40px}
h1{color:#1E3A5F;font-size:18pt;margin-bottom:4px}
h2{color:#1E3A5F;font-size:12pt;margin-top:20px;margin-bottom:6px;border-bottom:2px solid #1E3A5F;padding-bottom:4px}
table{border-collapse:collapse;width:100%;margin-bottom:12px}
.badge{display:inline-block;padding:2px 8px;border-radius:4px;font-weight:bold}</style>
</head><body>
<h1>SUBMITTAL TRANSMITTAL</h1>
<p style="color:#64748B;margin-top:0">${project?.name || ""} · ${sub.number} · Generated ${new Date().toLocaleDateString()}</p>
<h2>Header</h2>
<table>${row("Number", sub.number)}${row("Title", sub.title)}${row("Status", sub.status)}${row("Spec Section", sub.specSection || "")}${row("Category", (sub.submittalCategory || sub.submittalType || "").replace(/_/g, " "))}${row("Date Submitted", formatCalendarDate(sub.dateSubmitted, "en-US", ""))}${row("Date Required", formatCalendarDate(sub.dateRequired, "en-US", ""))}${row("Ball in Court", sub.ballInCourt || "")}</table>
<h2>Submitted By</h2>
<table>${row("Company", sub.submittedByCompany || "")}${row("Contact", sub.submittedByPerson || "")}${row("Email", sub.submittedByEmail || "")}${row("Phone", sub.submittedByPhone || "")}</table>
<h2>Submitted To</h2>
<table>${row("Company", sub.submittedToCompany || "")}${row("Contact", sub.submittedToPerson || "")}${row("Email", sub.submittedToEmail || "")}</table>
<h2>Product Information</h2>
<table>${row("Manufacturer", sub.manufacturer || "")}${row("Model Number", sub.modelNumber || "")}${row("Drawing Number", sub.drawingNumber || "")}${row("Drawing Title", sub.drawingTitle || "")}${row("Procurement Status", (sub.procurementStatus || "").replace(/_/g, " "))}</table>
${sub.description ? `<h2>Description</h2><p>${sub.description.replace(/\n/g, "<br>")}</p>` : ""}
${sub.reviewDecision ? `<h2>Review Decision</h2><table>${row("Decision", sub.reviewDecision.replace(/_/g, " "))}${row("Reviewer", sub.reviewerName || "")}${row("Date", sub.reviewedAt ? new Date(sub.reviewedAt).toLocaleDateString() : "")}${row("Compliance Notes", sub.complianceNotes || "")}${row("Rejection Reason", sub.rejectionReason || "")}</table>` : ""}
${aiCheck ? `<h2>AI Compliance Check</h2><p><strong>Overall: ${aiCheck.overall.replace("_", " ").toUpperCase()}</strong> — ${aiCheck.summary}</p><table><tr><th style="border:1px solid #CBD5E1;padding:4px 8px">Category</th><th style="border:1px solid #CBD5E1;padding:4px 8px">Result</th><th style="border:1px solid #CBD5E1;padding:4px 8px">Notes</th></tr>${aiCheck.aspects.map(a => `<tr><td style="border:1px solid #CBD5E1;padding:4px 8px">${a.label}</td><td style="border:1px solid #CBD5E1;padding:4px 8px">${a.result.replace("_", " ")}</td><td style="border:1px solid #CBD5E1;padding:4px 8px">${a.note}</td></tr>`).join("")}</table>` : ""}
${bic.length > 0 ? `<h2>Ball in Court History</h2><table><tr><th style="border:1px solid #CBD5E1;padding:4px 8px">Date</th><th style="border:1px solid #CBD5E1;padding:4px 8px">Party</th><th style="border:1px solid #CBD5E1;padding:4px 8px">Set By</th></tr>${bic.map(e => `<tr><td style="border:1px solid #CBD5E1;padding:4px 8px">${new Date(e.setAt).toLocaleDateString()}</td><td style="border:1px solid #CBD5E1;padding:4px 8px">${e.party}</td><td style="border:1px solid #CBD5E1;padding:4px 8px">${e.setBy}</td></tr>`).join("")}</table>` : ""}
<p style="color:#94A3B8;font-size:9pt;margin-top:40px">Generated by BIMLog by IgniteSmart · ${new Date().toLocaleString()}</p>
</body></html>`;

    res.setHeader("Content-Type", "application/msword");
    res.setHeader("Content-Disposition", `attachment; filename="${sub.number}-Submittal.doc"`);
    res.send(html);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── GET /projects/:projectId/submittals/:submittalId/audit-certificate ────────
router.get("/projects/:projectId/submittals/:submittalId/audit-certificate", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId, submittalId } = UpdateSubmittalParams.parse({
      projectId: req.params.projectId, submittalId: req.params.submittalId,
    });

    const [sub] = await db.select().from(submittalsTable)
      .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).limit(1);
    if (!sub) { res.status(404).json({ error: "Submittal not found" }); return; }

    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const viewEvents = await db.select().from(submittalViewEventsTable)
      .where(eq(submittalViewEventsTable.submittalId, submittalId))
      .orderBy(submittalViewEventsTable.viewedAt);
    const activityLogs = await db.select().from(activityLogTable)
      .where(and(eq(activityLogTable.entityType, "submittal"), eq(activityLogTable.entityId, submittalId)))
      .orderBy(activityLogTable.createdAt);

    const generatedAt = new Date();
    const companyName = req.user!.companyName || sub.submittedByCompany || "Company";
    const contentHash = computeContentHash({ project, submittal: sub, viewEvents, activityLogs });
    const reportNumber = `SUB-AUD-${contentHash.slice(0, 10).toUpperCase()}`;
    const doc = createPdfDocument({ margin: MARGIN, size: "LETTER", autoFirstPage: true, bufferPages: true });
    doc.page.margins.bottom = 0;
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => {
      const buf = Buffer.concat(chunks);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName(`${sub.number} - Submittal Audit Report`)}"`);
      res.setHeader("Content-Length", buf.length);
      res.send(buf);
    });

    const drawAuditHeader = () => drawBrandedHeader(doc, {
      margin: MARGIN,
      companyName,
      projectName: project?.name || `Project ${projectId}`,
      projectCode: project?.code || undefined,
      title: `${sub.number} - Submittal Audit Report`,
      subtitle: "Immutable Access and Activity Record",
      reportNumber,
      reportDate: generatedAt,
      theme: REPORT_THEMES.submittal.audit,
    }) + 12;
    const addAuditPage = () => {
      doc.addPage();
      doc.page.margins.bottom = 0;
      return drawAuditHeader();
    };
    let y = drawAuditHeader();

    // ── Submittal Info ────────────────────────────────────────────────────────
    doc.rect(MARGIN, y, CONTENT_W, 16).fill("#F1F5F9");
    doc.fillColor("#1E3A5F").fontSize(8).font("Helvetica-Bold").text("SUBMITTAL INFORMATION", MARGIN + 6, y + 4.5);
    doc.fillColor("black"); y += 16;

    const half = CONTENT_W / 2 - 2;
    const drawAuditRow = (l1: string, v1: string, l2?: string, v2?: string) => {
      const lw = 110;
      doc.rect(MARGIN, y, lw, 16).fill("#F8FAFC");
      doc.fillColor("#64748B").fontSize(7).font("Helvetica-Bold").text(l1, MARGIN + 3, y + 4.5, { width: lw - 4, lineBreak: false });
      doc.fillColor("#1E293B").fontSize(8).font("Helvetica").text(v1, MARGIN + lw + 3, y + 4.5, { width: half - lw - 6, lineBreak: false });
      if (l2 !== undefined) {
        const col2x = MARGIN + half + 4;
        doc.rect(col2x, y, lw, 16).fill("#F8FAFC");
        doc.fillColor("#64748B").fontSize(7).font("Helvetica-Bold").text(l2, col2x + 3, y + 4.5, { width: lw - 4, lineBreak: false });
        doc.fillColor("#1E293B").fontSize(8).font("Helvetica").text(v2 || "—", col2x + lw + 3, y + 4.5, { width: half - lw - 6, lineBreak: false });
      }
      y += 16;
    };
    drawAuditRow("Submittal No.", sub.number, "Project", project?.name || "—");
    drawAuditRow("Title", sub.title);
    drawAuditRow("Status", (sub.status || "").replace(/_/g, " "), "Review Decision", sub.reviewDecision || "Pending");
    drawAuditRow("Date Created", fmtD(sub.createdAt), "Date Required", formatCalendarDate(sub.dateRequired || sub.dueDate));
    drawAuditRow("Reviewer", sub.reviewerName || "—", "Date Reviewed", fmtD(sub.reviewedAt));
    if (sub.rapidApprovalFlag) {
      doc.rect(MARGIN, y, CONTENT_W, 16).fill("#FEF3C7");
      doc.fillColor("#B45309").fontSize(7).font("Helvetica-Bold")
        .text("RAPID APPROVAL FLAG: Approved in under 60 seconds of first open.", MARGIN + 4, y + 4.5, { lineBreak: false });
      doc.fillColor("black"); y += 16;
    }
    y += 6;

    // ── View Events ────────────────────────────────────────────────────────────
    doc.rect(MARGIN, y, CONTENT_W, 16).fill("#0F4C75");
    doc.fillColor("white").fontSize(8).font("Helvetica-Bold")
      .text("IMMUTABLE VIEW & ACCESS LOG", MARGIN + 6, y + 4.5);
    doc.fillColor("black"); y += 16;

    if (viewEvents.length === 0) {
      doc.rect(MARGIN, y, CONTENT_W, 24).stroke("#E2E8F0");
      doc.fillColor("#94A3B8").fontSize(9).font("Helvetica").text("No view events recorded.", MARGIN + 6, y + 7.5, { width: CONTENT_W - 12, lineBreak: false });
      y += 28;
    } else {
      const cols = [40, 180, 160, CONTENT_W - 40 - 180 - 160 - 6];
      const colX = [MARGIN, MARGIN + 40, MARGIN + 220, MARGIN + 380];
      doc.rect(MARGIN, y, CONTENT_W, 14).fill("#E2E8F0");
      ["#", "Timestamp", "User", "Company"].forEach((h, i) => {
        doc.fillColor("#475569").fontSize(7).font("Helvetica-Bold").text(h, colX[i] + 3, y + 3.5, { width: cols[i] - 4, lineBreak: false });
      });
      y += 14;
      viewEvents.forEach((evt, idx) => {
        if (y > CONTENT_BOT - 14) y = addAuditPage();
        const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
        doc.rect(MARGIN, y, CONTENT_W, 14).fill(bg);
        [String(idx + 1), fmtTs(evt.viewedAt), evt.userFullName, evt.userCompanyName].forEach((v, i) => {
          doc.fillColor("#1E293B").fontSize(8).font("Helvetica").text(v, colX[i] + 3, y + 3, { width: cols[i] - 4, lineBreak: false });
        });
        y += 14;
      });
    }
    y += 8;

    // ── Activity Log ───────────────────────────────────────────────────────────
    doc.rect(MARGIN, y, CONTENT_W, 16).fill("#1E3A5F");
    doc.fillColor("white").fontSize(8).font("Helvetica-Bold").text("ACTIVITY LOG", MARGIN + 6, y + 4.5);
    doc.fillColor("black"); y += 16;

    activityLogs.forEach((log, idx) => {
      if (y > CONTENT_BOT - 14) y = addAuditPage();
      const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
      const logH = Math.max(14, doc.heightOfString(log.details || "", { width: CONTENT_W - 240 }) + 6);
      doc.rect(MARGIN, y, CONTENT_W, logH).fill(bg);
      doc.fillColor("#64748B").fontSize(7).font("Helvetica").text(fmtTs(log.createdAt), MARGIN + 3, y + 3.5, { width: 120, lineBreak: false });
      doc.fillColor("#1E3A5F").fontSize(7).font("Helvetica-Bold").text(log.userFullName, MARGIN + 125, y + 3.5, { width: 110, lineBreak: false });
      doc.fillColor("#374151").fontSize(7).font("Helvetica").text(log.details || "", MARGIN + 238, y + 3.5, { width: CONTENT_W - 240 });
      y += logH;
    });
    y += 8;

    // ── Certification footer ───────────────────────────────────────────────────
    if (y > CONTENT_BOT - 50) y = addAuditPage();
    doc.rect(MARGIN, y, CONTENT_W, 50).fill("#F8FAFC").stroke("#CBD5E1");
    doc.fillColor("#334155").fontSize(7).font("Helvetica")
      .text(
        `This certificate certifies that the above log is a complete and unaltered record of all access and activity events for submittal ${sub.number} as maintained by BIMLog by IgniteSmart. ` +
        `Total view events: ${viewEvents.length}. Total activity entries: ${activityLogs.length}. ` +
        `Certificate generated: ${generatedAt.toISOString()}.`,
        MARGIN + 8, y + 8, { width: CONTENT_W - 16 }
      );

    addPageNumbers(doc, {
      margin: MARGIN,
      companyName,
      projectName: project?.name || `Project ${projectId}`,
      reportNumber,
      timestamp: generatedAt.toISOString(),
      contentHash,
    });
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// Explicit requirement/package relationships reuse linked_items; names are never identity.
router.get("/projects/:projectId/submittal-register-coverage", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    res.json(await readRegisterCoverage(Number(req.params.projectId)));
  } catch {
    res.status(500).json({ error: "Submittal coverage could not be loaded." });
  }
});

router.put("/projects/:projectId/submittal-register/:itemId/packages/:submittalId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    if (typeof req.body?.linked !== "boolean") { res.status(400).json({ error: "linked must be true or false." }); return; }
    res.json(await changeRegisterPackageLink({ projectId: Number(req.params.projectId),
      requirementId: Number(req.params.itemId), packageId: Number(req.params.submittalId),
      remove: !req.body.linked, actor: req.user! }));
  } catch (error) {
    res.status(error instanceof RegisterCoverageError ? error.status : 500)
      .json({ error: error instanceof RegisterCoverageError ? error.message : "The requirement/package link could not be saved." });
  }
});

// ─── GET /projects/:projectId/submittal-register ──────────────────────────────
router.get("/projects/:projectId/submittal-register", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = ListSubmittalsParams.parse({ projectId: req.params.projectId });
    const items = await db.select().from(submittalRegisterTable)
      .where(eq(submittalRegisterTable.projectId, projectId))
      .orderBy(submittalRegisterTable.specSection, submittalRegisterTable.dateCreated);
    res.json(items.map(i => ({ ...i, dateCreated: i.dateCreated?.toISOString() })));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── POST /projects/:projectId/submittal-register ─────────────────────────────
router.post("/projects/:projectId/submittal-register", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    const { projectId } = ListSubmittalsParams.parse({ projectId: req.params.projectId });
    const body = req.body as {
      specSection: string; description: string; trade?: string; submittalType?: string;
      requiredByDate?: string; leadTimeDays?: number; responsibleCompany?: string; status?: string;
    };
    if (!body.specSection || !body.description) {
      res.status(400).json({ error: "specSection and description are required" });
      return;
    }
    const [item] = await db.insert(submittalRegisterTable).values({
      projectId,
      specSection: body.specSection,
      description: body.description,
      trade: body.trade || null,
      submittalType: body.submittalType || null,
      requiredByDate: body.requiredByDate || null,
      leadTimeDays: body.leadTimeDays || null,
      responsibleCompany: body.responsibleCompany || null,
      status: body.status || "pending",
    }).returning();
    res.status(201).json({ ...item, dateCreated: item.dateCreated?.toISOString() });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Bad request" });
  }
});

// ─── PATCH /projects/:projectId/submittal-register/:itemId ───────────────────
router.patch("/projects/:projectId/submittal-register/:itemId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const itemId = parseInt(String(req.params.itemId));
    const body = req.body as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    ["specSection", "description", "trade", "submittalType", "requiredByDate", "responsibleCompany", "status"]
      .forEach(f => { if (body[f] !== undefined) updates[f] = body[f]; });
    if (body.leadTimeDays !== undefined) updates.leadTimeDays = body.leadTimeDays;
    const [updated] = await db.update(submittalRegisterTable).set(updates)
      .where(and(eq(submittalRegisterTable.id, itemId), eq(submittalRegisterTable.projectId, projectId)))
      .returning();
    res.json({ ...updated, dateCreated: updated.dateCreated?.toISOString() });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Bad request" });
  }
});

// ─── DELETE /projects/:projectId/submittal-register/:itemId ──────────────────
router.delete("/projects/:projectId/submittal-register/:itemId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId));
    const itemId = parseInt(String(req.params.itemId));
    await deleteUnlinkedRegisterRequirement(projectId, itemId);
    res.json({ success: true });
  } catch (error) {
    res.status(error instanceof RegisterCoverageError ? error.status : 500)
      .json({ error: error instanceof RegisterCoverageError ? error.message : "The requirement could not be deleted." });
  }
});

// ─── POST /projects/:projectId/submittals/:submittalId/ai-draft-rejection ─────
router.post("/projects/:projectId/submittals/:submittalId/ai-draft-rejection", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const body = req.body as { existingReason?: string; reviewDecision?: string; complianceNotes?: string; title?: string; specSection?: string };
    if (!body.existingReason?.trim()) {
      res.status(400).json({ error: "Enter a rejection reason first, then click AI Draft Rejection to rewrite it professionally." });
      return;
    }
    const anthropic = await getAnthropicClientForUser({
      userId: req.user!.userId,
      projectId: Number(req.params.projectId),
      feature: "submittals.ai_draft_rejection",
    });
    const prompt = `You are a senior construction project manager or architect. The following is a draft rejection reason for a submittal. Rewrite it as a formal, professional rejection notice specifying exactly what needs to be corrected and why. Be precise, technical, and reference the relevant spec section or standard if mentioned. Output only the rewritten rejection reason with no preamble.

Submittal title: ${body.title || "Not specified"}
Spec section: ${body.specSection || "Not specified"}
Review decision: ${body.reviewDecision || "Not specified"}
Compliance notes: ${body.complianceNotes || "None"}

Original rejection reason:
${body.existingReason}`;
    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
    });
    const suggestion = message.content[0].type === "text" ? message.content[0].text.trim() : "";
    res.json({ suggestion });
  } catch (error) {
    if (sendAiUsageError(res, error)) return;
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

// ─── POST /projects/:projectId/submittals/inline-ai-check ──────────────────────
router.post("/projects/:projectId/submittals/inline-ai-check", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = req.params;
    const body = req.body as {
      title?: string; specSection?: string; submittalCategory?: string; submittedByCompany?: string;
      submittedToCompany?: string; description?: string; manufacturer?: string; modelNumber?: string;
    };
    const anthropic = await getAnthropicClientForUser({
      userId: req.user!.userId,
      projectId: parseInt(projectId as string),
      feature: "submittals.inline_ai_check",
    });

    const [project] = await db.select({ name: projectsTable.name }).from(projectsTable)
      .where(eq(projectsTable.id, parseInt(projectId as string))).limit(1);

    const prompt = `You are a BIM/AEC submittal compliance expert. Analyze this unsaved submittal for compliance risks and completeness BEFORE it is submitted. Return valid JSON only.

Project: ${project?.name || "Unknown"}
Title: ${body.title || "Not provided"}
Spec Section: ${body.specSection || "Not provided"}
Category: ${body.submittalCategory || "Not provided"}
Submitted By: ${body.submittedByCompany || "Not provided"}
Submitted To: ${body.submittedToCompany || "Not provided"}
Manufacturer: ${body.manufacturer || "Not provided"}
Model Number: ${body.modelNumber || "Not provided"}
Description: ${body.description || "Not provided"}

Analyze the above submittal information and return this exact JSON structure:
{
  "overall": "pass" | "warning" | "fail",
  "summary": "One sentence summary of the compliance check result",
  "checks": [
    { "category": "Category name", "status": "pass" | "warning" | "fail", "message": "Specific finding" }
  ]
}

Check for: missing required fields, spec section format (XX XX XX), naming convention adherence, completeness of product info, and any obvious compliance risks.`;

    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
    });

    const text = message.content[0].type === "text" ? message.content[0].text.trim() : "{}";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    const result = jsonMatch ? JSON.parse(jsonMatch[0]) : { overall: "warning", summary: "Could not analyze submittal.", checks: [] };
    res.json(result);
  } catch (error) {
    if (sendAiUsageError(res, error)) return;
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects/:projectId/submittals/attachments/upload",
  authMiddleware,
  requirePermission("admin", "write"),
  singleFileUpload({ fileSize: 50 * 1024 * 1024 }),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    let pendingStoragePath: string | null = null;
    try {
      if (!req.file) { res.status(400).json({ error: "no_file" }); return; }
      const fileName = req.file.originalname || "attachment";
      const ext = (fileName.split(".").pop() || "").toLowerCase();
      const storagePath = await storage.upload(req.file.buffer, projectId, `submittal-attach-${Date.now()}-${fileName}`);
      pendingStoragePath = storagePath;
      const defaultFileStatus = await getDefaultValue("file_status");
      const [row] = await db.insert(filesTable).values({
        projectId,
        fileName,
        fileSize: req.file.size,
        fileType: ext || "bin",
        status: defaultFileStatus,
        uploadedById: req.user!.userId,
        source: "submittal-attachment",
        storagePath,
      }).returning();
      pendingStoragePath = null;
      res.json({ fileId: row.id, fileName, downloadUrl: `/api/v1/projects/${projectId}/files/${row.id}/download?name=${encodeURIComponent(fileName)}` });
    } catch (error) {
      if (pendingStoragePath) {
        await storage.delete(pendingStoragePath).catch(() => {
          console.error("[submittals] failed to compensate an incomplete attachment upload");
        });
      }
      console.error("[submittals] attachment upload failed");
      res.status(500).json({
        code: "SUBMITTAL_ATTACHMENT_UPLOAD_FAILED",
        error: {
          en: "The attachment upload could not be completed.",
          es: "No se pudo completar la carga del archivo adjunto.",
        },
      });
    }
  }
);

router.post("/projects/:projectId/submittals/import",
  authMiddleware,
  requirePermission("admin", "write"),
  singleFileUpload({ fileSize: 50 * 1024 * 1024 }),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      if (!req.file) { res.status(400).json({ error: "no_file" }); return; }
      let records: any[] = extractSpreadsheetSubmittals(req.file.buffer, req.file.originalname);
      let usedDeterministicSpreadsheetImport = records.length > 0;
      if (!usedDeterministicSpreadsheetImport) {
        const anthropicClient = await getAnthropicClientForUser({
          userId: req.user!.userId,
          projectId,
          feature: "submittals.ai_import",
        });
        const { chunks, isPdf, pdfBase64 } = await extractFileText(req.file.buffer, req.file.originalname);
        if (isPdf && pdfBase64) {
        try {
          const extractMsg = await anthropicClient.messages.create({
            model: "claude-sonnet-4-5",
            max_tokens: 4000,
            messages: [{
              role: "user",
              content: [
                { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdfBase64 } },
                { type: "text", text: `Extract all submittal records from this PDF document. Return ONLY a JSON array, no markdown. If none found return []:
[{"number":"SUB-001","title":"submittal title","description":"description or null","status":"pending/under_review/approved/rejected","specSection":"spec section or null","submittalType":"SHOP/SLEEVE/etc or null","submittedByCompany":"company or null","submittedByPerson":"person or null"}]` }
              ] as any
            }]
          });
          const extractText = extractMsg.content[0]?.type === "text" ? extractMsg.content[0].text : "[]";
          records = JSON.parse(extractText.replace(/```json\n?|```/g, "").trim()) as any[];
          console.log("[submittal-import] PDF direct extraction:", records.length, "records");
        } catch (e) {
          console.error("[submittal-import] PDF direct extraction failed:", e);
        }
      } else {
      for (const chunk of chunks) {
        try {
          const extractMsg = await anthropicClient.messages.create({
            model: "claude-sonnet-4-5",
            max_tokens: 4000,
            messages: [{
              role: "user",
              content: `Extract all submittal records from this construction document chunk. Return ONLY a JSON array, no markdown. If none found return []:
[{"number":"SUB-001","title":"submittal title","description":"description or null","status":"pending/under_review/approved/rejected","specSection":"spec section or null","submittalType":"SHOP/SLEEVE/etc or null","submittedByCompany":"company or null","submittedByPerson":"person or null"}]
Document chunk:
${chunk}`
            }]
          });
          const extractText = extractMsg.content[0]?.type === "text" ? extractMsg.content[0].text : "[]";
          const chunkRecords = JSON.parse(extractText.replace(/```json\n?|```/g, "").trim()) as any[];
          records = [...records, ...chunkRecords];
        } catch (e) {
          console.error("[submittal-import] chunk extraction failed:", e);
        }
      }
      } // end else (non-PDF)
      }

      const forceImport = req.body?.forceImport === "true";
      if (!forceImport && records.length > 0 && !usedDeterministicSpreadsheetImport) {
        const { checkImportIntelligence } = await import("../lib/import-intelligence");
        const intelligence = await checkImportIntelligence(req.user!.userId, projectId, records, "submittal");
        if (intelligence.warnings.length > 0) {
          res.json({ requiresConfirmation: true, warnings: intelligence.warnings, crossLinks: intelligence.crossLinks, safeCount: intelligence.safeIndices.length, total: records.length });
          return;
        }
      }

      const importFilename = req.file.originalname;
      const { imported, renamedSub } = await db.transaction(async writer => {
        await lockRegister(writer, projectId, "SUB");
        const existingSub = await writer.select({ number: submittalsTable.number })
          .from(submittalsTable).where(eq(submittalsTable.projectId, projectId));
        const usedSubNums = new Set(existingSub.map(r => r.number));
        const getDrfSub = (num: string): string => {
          if (!usedSubNums.has(num)) return num;
          let i = 1;
          while (usedSubNums.has(`${num}-DRF-${String(i).padStart(3,"0")}`)) i++;
          return `${num}-DRF-${String(i).padStart(3,"0")}`;
        };
        let imported = 0;
        const renamedSub: { original: string; renamed: string }[] = [];
        for (const r of records) {
          if (!r.title && !r.number) continue;
          const proposed = r.number || `SUB-${String(imported + 1).padStart(3, "0")}`;
          const finalNum = getDrfSub(proposed);
          if (finalNum !== proposed) renamedSub.push({ original: proposed, renamed: finalNum });
          usedSubNums.add(finalNum);
          await writer.insert(submittalsTable).values({
            projectId,
            number: finalNum,
            title: r.title || "Imported Submittal",
            // Source decisions are historical context. Only the review route can approve.
            description: [
              r.description,
              typeof r.status === "string" && r.status.trim() ? "Imported status: " + r.status.trim() : null,
              typeof r.reviewDecision === "string" && r.reviewDecision.trim() ? "Imported review decision: " + r.reviewDecision.trim() : null,
            ].filter(Boolean).join("\n") || null,
            status: "pending",
            specSection: r.specSection || null,
            submittalType: r.submittalType || "Shop Drawing",
            trade: r.trade || null,
            floor: r.floor || null,
            responsibleCompany: r.responsibleCompany || null,
            dateRequired: r.dateRequired || null,
            submittedByCompany: r.submittedByCompany || r.responsibleCompany || null,
            submittedByPerson: r.submittedByPerson || null,
            reviewDecision: null,
            submittedById: req.user!.userId,
            assignedToId: null,
          });
          imported++;
        }
        await writer.insert(activityLogTable).values({
          projectId, userId: req.user!.userId,
          userFullName: req.user!.fullName ?? "", userCompanyName: req.user!.companyName ?? "",
          actionType: "import", entityType: "submittal", entityId: projectId,
          details: `Imported ${imported} submittals from ${importFilename}`,
        });
        return { imported, renamedSub };
      });
      res.json({ imported, message: `${imported} submittals imported successfully`, renamed: renamedSub, renameCount: renamedSub.length });
    } catch (err) {
      if (sendAiUsageError(res, err)) return;
      console.error("[submittal-import]", err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

// ── DELETE submittal (soft delete) ────────────────────────────────────────────
router.delete("/projects/:projectId/submittals/:submittalId",
  authMiddleware, requirePermission("admin", "write"), async (req, res) => {
    const projectId = Number(req.params.projectId);
    const submittalId = Number(req.params.submittalId);
    const reason = (req.body?.reason as string | undefined) ?? null;
    try {
      const result = await db.transaction(async tx => {
        const [existing] = await tx.select().from(submittalsTable)
          .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId))).for("update");
        if (!existing || existing.deletedAt) return "missing";
        if (existing.reviewedAt || existing.reviewDecision || !["draft", "pending"].includes(existing.status)) return "locked";

        await tx.update(submittalsTable)
          .set({ deletedAt: new Date(), deleteReason: reason })
          .where(and(eq(submittalsTable.id, submittalId), eq(submittalsTable.projectId, projectId)));

        await tx.delete(linkedItemsTable).where(and(
          eq(linkedItemsTable.projectId, projectId),
          or(
            and(eq(linkedItemsTable.fromType, "submittal"), eq(linkedItemsTable.fromId, submittalId)),
            and(eq(linkedItemsTable.toType, "submittal"), eq(linkedItemsTable.toId, submittalId)),
          ),
        ));

        await tx.insert(activityLogTable).values({
          projectId, userId: req.user!.userId,
          userFullName: req.user!.fullName ?? "",
          userCompanyName: req.user!.companyName ?? "",
          actionType: "delete", entityType: "submittal", entityId: submittalId,
          details: JSON.stringify({ reason, number: existing.number, title: existing.title }),
        });

        await tx.insert(agentInsightsTable).values({
          projectId, agentType: "submittal", entityType: "submittal", entityId: submittalId,
          insightType: "delete_pattern",
          message: `Submittal ${existing.number} deleted: ${reason ?? "no reason"}`,
          recommendation: "Track delete reasons to detect duplicate or premature submittals.",
          severity: "info",
        });

        return "deleted";
      });
      if (result === "missing") { res.status(404).json({ error: "not_found" }); return; }
      if (result === "locked") { res.status(409).json({ code: "SUBMITTAL_REVIEW_LOCKED", error: "Submitted records must be retained." }); return; }
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

export default router;


