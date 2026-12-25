import { Router } from "express";
import { sendLensInventory } from "../lib/lens-inventory-response";
import { db, pool, inventoryDb, inventoryMetadataDb } from "@workspace/db";
import { loadProjectCompanyChoices } from "../lib/project-company-choices";
import type { Request } from "express";
import { clashReportsTable, clashesTable, lensViewpointsTable, lensViewpointReportsTable, lensViewpointEventsTable, lensViewpointSequenceCountersTable, lensIssueViewpointsTable, lensIssueViewpointRevisionsTable, lensIssueResponsesTable, lensNextPublishReceiptsTable, filesTable } from "@workspace/db/schema";
import { getTableColumns, lt, eq, desc, asc, and, isNull, isNotNull, ne, or, sql, inArray } from "drizzle-orm";
import { getCompanyLogo } from "../lib/pdf-logo";
import {
  PALETTE, statusText, priorityText, computeContentHash, createPdfDocument,
  drawBrandedHeader, drawCoverPage, sectionBar, drawTable, addPageNumbers, REPORT_THEMES, reportFileName,
} from "../lib/pdf-kit";
import { projectsTable, usersTable, companiesTable, activityLogTable, linkedItemsTable, agentInsightsTable, projectDirectoryTable, rfisTable, submittalsTable } from "@workspace/db/schema";
import { authMiddleware, requireProjectMember, requirePermission } from "../middlewares/auth";
import { getConfigOptionMeta, getDefaultValue } from "../middlewares/config-validator";
import { singleFileUpload } from "../middlewares/multipart";
import * as XLSX from "xlsx";
import { canonicalSpreadsheetInput, canonicalSpreadsheetWriteOptions } from "@workspace/api-zod";
import { getAnthropicClientForUser, sendAiUsageError } from "../lib/ai-usage";
import { createHash, randomUUID } from "crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { LensImportValidationError, validateAndHashLensImportRequest } from "../lib/lens-import-contract";
import { getAppUrl } from "../lib/email";
import AdmZip from "adm-zip";
import { LensNextPublishError, parseLensNextPublishRequest, publishLensNextAction } from "../lib/lens-next-publishing";
import { LensNextLocalUploadError, lensNextNavigationIdentity, rebindLegacyNavigationServerIdentity, rebindPersistedVisualStateRevision, sameLensNextAuthoritativeLineage, validateAndRebindLocalVisualState, validatePersistedLensNextVisualState } from "../lib/lens-next-local-upload";
import { serializeLensNextCreateFailure } from "../lib/lens-next-create-failure-telemetry";
import { storage } from "../lib/storage-adapter";
import { reportOperationalFailure } from "../lib/operational-failure";
import { LENS_REFERENCE_MAX_BYTES, validateLensReferenceFile } from "../lib/lens-next-reference-attachment";
import { buildRevitNavigationTarget, createRevitNavigationRequest } from "../lib/lens-next-revit-navigation";
import {
  chunkClashSource, clashImportFormat, clashStatusPresentation, deduplicateClashRows,
  emptyClashColumnMapping, mapClashSpreadsheetRows, nextClashReportNumber,
  normalizeAiClashRows, parseAiJsonArray, selectClashSpreadsheetRows,
  type ClashColumnMapping, type ClashImportRow,
} from "../lib/clash-report-contracts";
import { clashReportScopeWhere, clashScopeWhere } from "../lib/clash-report-provenance";
import { classifyVisualPackageTruth, presentLensReferenceAttachment } from "../lib/clash-visual-package-truth";
import { resolveLensCompanyDirectoryReference, type CompanyDirectoryCandidate } from "../lib/company-directory-resolution";
import { lensIssueFieldAuthorities, lensResponsibleCompanyAvailability, lensSameProjectHistoricalCompanyAvailability, uniqueLensResponsibleCompanyOptions, type LensResponsibleCompanyOption } from "../lib/lens-issue-field-authority";
import { assertCatalogLabel, assertLensIssueStatusTransition, normalizeGovernedLabel, LENS_ISSUE_BASE_TRADES, LENS_ISSUE_REPORT_TYPES } from "../lib/lens-issue-edit-policy";
import { prepareLensReportImageForPdf, selectLensReportImage, type PreparedLensReportImageEvidence } from "../lib/lens-report-image";
import { assertLensIssueCanReceiveResponse, lensIssueResponseFingerprint, lensIssueReviewOutcome, LensIssueResponseError, LENS_ISSUE_RESPONSE_NEXT_STATUS, parseLensIssueResponseDraft, parseLensIssueReviewDraft } from "../lib/lens-issue-response";

function logLensImportInternal(scope: string, correlationId: string, err: unknown): void {
  const safe = err as { name?: string; code?: string };
  console.error(`[${scope}]`, { correlationId, errorName: safe?.name ?? "Error", databaseCode: safe?.code ?? null });
}

type LensImportDbClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>; release: () => void };

async function lensReportScope<T extends { responsibleCompany: string | null }>(
  req: Request,
  rows: T[],
): Promise<{ rows: T[]; label: string; fullProject: boolean }> {
  const roleMeta = req.memberRole
    ? await getConfigOptionMeta("member_role", req.memberRole)
    : null;
  if (roleMeta?.permission === "admin") {
    return { rows, label: "Full project (authorized manager)", fullProject: true };
  }
  const normalizedIdentities = new Set(
    [req.user?.companyName, req.user?.fullName]
      .map(value => String(value ?? "").trim().toLocaleLowerCase())
      .filter(Boolean),
  );
  const assigned = rows.filter(row =>
    normalizedIdentities.has(String(row.responsibleCompany ?? "").trim().toLocaleLowerCase())
  );
  return {
    rows: assigned,
    label: `Assigned responsibility only (${req.user?.companyName || req.user?.fullName || "current user"})`,
    fullProject: false,
  };
}

function applyLensWorkbookOoxmlStyles(output: Buffer): Buffer {
  const zip = new AdmZip(output);
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
  <fonts count="4">
    <font><sz val="11"/><name val="Aptos"/><family val="2"/></font>
    <font><b/><color rgb="FFFFFFFF"/><sz val="14"/><name val="Aptos Display"/><family val="2"/></font>
    <font><color rgb="FF475569"/><sz val="9"/><name val="Aptos"/><family val="2"/></font>
    <font><b/><color rgb="FFFFFFFF"/><sz val="9"/><name val="Aptos"/><family val="2"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF17365D"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF244F75"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F6F9"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top/><bottom style="thin"><color rgb="FFD7DEE7"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  <dxfs count="0"/>
  <tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>
</styleSheet>`;
  zip.updateFile("xl/styles.xml", Buffer.from(styles, "utf8"));
  const headerRows = [7, 6, 7, 5, 5, 5, 5, 5];
  headerRows.forEach((headerRow, index) => {
    const entryName = `xl/worksheets/sheet${index + 1}.xml`;
    const entry = zip.getEntry(entryName);
    if (!entry) throw new Error(`Lens workbook sheet missing: ${entryName}`);
    const xml = entry.getData().toString("utf8").replace(
      /<c r="([A-Z]+)(\d+)"([^>]*)>/g,
      (match, column: string, rowText: string, attributes: string) => {
        const row = Number(rowText);
        let style = 0;
        if (row === 1) style = 1;
        else if (index === 7 && row === 3) style = 8;
        else if (row < headerRow) style = 2;
        else if (row === headerRow) style = 3;
        else {
          const shaded = (row - headerRow) % 2 === 0;
          style = index === 0 && column === "A"
            ? (shaded ? 7 : 6)
            : (shaded ? 5 : 4);
        }
        return `<c r="${column}${rowText}"${attributes.replace(/\s+s="\d+"/g, "")} s="${style}">`;
      },
    );
    zip.updateFile(entryName, Buffer.from(xml, "utf8"));
  });
  return zip.toBuffer();
}

// String-aware repair for the Navisworks plugin's malformed JSON. The plugin
// runs under a non-invariant locale (e.g. es-*) so .NET formats decimal numbers
// with a comma separator (0,0000 / 2112,4409) which is invalid JSON. It also
// emits trailing/double commas when it omits null fields. This repair:
//   1) converts a comma between two digits inside an OBJECT into a "." (decimal
//      separator), while leaving commas inside arrays alone so numeric arrays
//      like [1,2,3] are never corrupted;
//   2) drops structural comma noise (a comma immediately followed by } ] or ,).
// It never touches characters inside string literals, so clash data values are
// preserved exactly. Returns the repaired text and the number of fixes applied
// (0 means nothing was changed).
function repairPluginJson(text: string): { repaired: string; fixes: number } {
  let out = "";
  let fixes = 0;
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  const isDigit = (c: string) => c >= "0" && c <= "9";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{" || ch === "[") { stack.push(ch); out += ch; continue; }
    if (ch === "}" || ch === "]") { stack.pop(); out += ch; continue; }
    if (ch === ",") {
      let p = out.length - 1;
      while (p >= 0 && /\s/.test(out[p])) p--;
      const prev = p >= 0 ? out[p] : "";
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      const nxt = j < text.length ? text[j] : "";
      const top = stack[stack.length - 1];
      if (top === "{" && isDigit(prev) && isDigit(nxt)) { out += "."; fixes++; continue; }
      if (nxt === "}" || nxt === "]" || nxt === ",") { fixes++; continue; }
    }
    out += ch;
  }
  return { repaired: out, fixes };
}

// The Navisworks plugin serializes Issue Notes without escaping control
// characters, so a multi-line note injects raw line breaks (and tabs) INSIDE a
// JSON string literal. JSON forbids unescaped control chars (charCode < 0x20)
// inside strings, so JSON.parse throws "Bad control character in string literal"
// and the whole request is rejected. This walks the text string-aware and
// escapes only control chars that fall inside a string literal (whitespace
// between tokens stays untouched). Returns the repaired text and fix count.
function escapeJsonStringControlChars(text: string): { repaired: string; fixes: number } {
  let out = "";
  let fixes = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === "\\") { out += ch; esc = true; continue; }
      if (ch === '"') { out += ch; inStr = false; continue; }
      const code = text.charCodeAt(i);
      if (code < 0x20) {
        if (ch === "\n") out += "\\n";
        else if (ch === "\r") out += "\\r";
        else if (ch === "\t") out += "\\t";
        else if (ch === "\b") out += "\\b";
        else if (ch === "\f") out += "\\f";
        else out += "\\u" + code.toString(16).padStart(4, "0");
        fixes++;
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    out += ch;
  }
  return { repaired: out, fixes };
}

const router: Router = Router();
async function retainLensRevisionVisualPackage(tx:{update:typeof db.update},before:typeof lensViewpointsTable.$inferSelect,after:typeof lensViewpointsTable.$inferSelect){
  if(!before.visualStateJson&&!before.visualStateDigest)return;
  if(!before.visualStateJson||!before.visualStateDigest)throw new LensNextLocalUploadError("visual_state_incomplete","The prior revision has an incomplete visual package; repair it before revising.",409);
  const rebound=rebindPersistedVisualStateRevision(before.visualStateJson,before.visualStateDigest,{projectId:before.projectId,serverId:before.id,viewpointId:before.viewpointId,lifecycleStatus:before.lifecycleStatus??"active",revisionNumber:before.revisionNumber??1},{projectId:after.projectId,serverId:after.id,viewpointId:after.viewpointId,lifecycleStatus:after.lifecycleStatus??"active",revisionNumber:after.revisionNumber??1});
  await tx.update(lensViewpointsTable).set({visualStateJson:rebound.json,visualStateDigest:rebound.digest}).where(eq(lensViewpointsTable.id,after.id));after.visualStateJson=rebound.json;after.visualStateDigest=rebound.digest;
}

const currentViewLabel = (lang: "en" | "es", en: string, es: string) => (lang === "es" ? es : en);

const clashStatusPdfLabel = clashStatusPresentation;

// Thrown inside the reassign transaction when the old row is no longer active by
// the time we go to supersede it (concurrent double-submit). Maps to HTTP 409.
class ReassignConflict extends Error {
  constructor() {
    super("Viewpoint is no longer active");
    this.name = "ReassignConflict";
  }
}

// Atomic Trade+Floor sequence assignment (Part 2). One round-trip: creates the
// counter row on first use and atomically increments it under concurrency - no
// read-then-write race. trade/floor are coalesced to "" so a row with no trade or
// floor still gets a stable, deterministic counter key.
async function assignTradeFloorSeq(
  projectId: number,
  trade: string | null,
  floor: string | null,
  claimedSeq: number | null,
  exec: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> } = db,
): Promise<{ seq: number; correction: number | null }> {
  const tradeKey = trade ?? "";
  const floorKey = floor ?? "";
  const result = await exec.execute(sql`
    INSERT INTO lens_viewpoint_sequence_counters (project_id, trade, floor, current_seq)
    VALUES (${projectId}, ${tradeKey}, ${floorKey}, 1)
    ON CONFLICT (project_id, trade, floor)
    DO UPDATE SET current_seq = lens_viewpoint_sequence_counters.current_seq + 1
    RETURNING current_seq
  `);
  const rows = (result as unknown as { rows: Array<{ current_seq: number }> }).rows;
  const seq = Number(rows?.[0]?.current_seq);
  // Correction ("R" number): only when the plugin optimistically claimed a number
  // that does not match the real assigned one. Absent today (plugin sends none).
  const correction = claimedSeq != null && claimedSeq !== seq ? 1 : null;
  return { seq, correction };
}

async function assignAvailableTradeFloorDisplay(
  projectId: number,
  trade: string,
  floor: string,
  exec: { execute: (q: ReturnType<typeof sql>) => Promise<unknown>; select: typeof db.select },
): Promise<{ seq: number; correction: number | null; displayId: string }> {
  const abbr = (trade.length > 2 ? trade.slice(0, 2) : trade).toUpperCase() || "??";
  await exec.execute(sql`SELECT pg_advisory_xact_lock(${projectId}, hashtext(${abbr}))`);
  for (;;) {
    const sequence = await assignTradeFloorSeq(projectId, trade, floor, null, exec);
    const displayId = `${abbr}-${String(sequence.seq).padStart(3, "0")}`;
    const collision = await exec.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable)
      .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.displayId, displayId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
    if (!collision.length) return { ...sequence, displayId };
  }
}

const upload = singleFileUpload({ fileSize: 50 * 1024 * 1024 });

router.get("/projects/:projectId/clash-reports", authMiddleware, requireProjectMember(), async (req, res) => {
  const projectId = Number(req.params.projectId);
  try {
    const rows = await db.select().from(clashReportsTable)
      .where(eq(clashReportsTable.projectId, projectId))
      .orderBy(desc(clashReportsTable.createdAt));
    res.setHeader("Cache-Control","private, no-store");
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: "list_failed", message: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/projects/:projectId/clash-reports", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const fileName=req.body?.fileName===undefined||req.body.fileName===""?"Manual Report":req.body.fileName;
  const clientRequestId=typeof req.body?.clientRequestId==="string"?req.body.clientRequestId.toLowerCase():req.body?.clientRequestId;
  if(typeof fileName!=="string"||!fileName.trim()||(clientRequestId!==undefined&&(typeof clientRequestId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientRequestId)))){res.status(400).json({error:"invalid_report_request",message:"Use a report name and a valid optional creation request ID."});return;}
  try {
    const report=await db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bimlog-plugin-sync'),${projectId})`);
    if(clientRequestId){
      const prefix=JSON.stringify({contractVersion:"clash-report-create.v1",clientRequestId}).slice(0,-1)+",%";
      const [prior]=await tx.select().from(activityLogTable).where(and(eq(activityLogTable.projectId,projectId),eq(activityLogTable.userId,req.user!.userId),eq(activityLogTable.actionType,"create"),eq(activityLogTable.entityType,"clash_report"),sql`${activityLogTable.details} LIKE ${prefix}`)).limit(1);
      if(prior){const saved=JSON.parse(prior.details!);if(saved.fileName!==fileName.trim())throw new Error("report_create_request_conflict");const [row]=await tx.select().from(clashReportsTable).where(and(eq(clashReportsTable.projectId,projectId),eq(clashReportsTable.id,prior.entityId!))).limit(1);if(!row)throw new Error("report_create_receipt_unavailable");return row;}
    }
    const existingReports2 = await tx.select({ reportNumber: clashReportsTable.reportNumber }).from(clashReportsTable).where(eq(clashReportsTable.projectId, projectId));
    const [project2] = await tx.select({ code: projectsTable.code }).from(projectsTable).where(eq(projectsTable.id, projectId));
    const autoNum2 = nextClashReportNumber(project2?.code, existingReports2.map(r => r.reportNumber));
    const [report] = await tx.insert(clashReportsTable).values({
      projectId,
      uploadedById: req.user!.userId,
      fileName: fileName.trim(),
      format: "manual",
      totalClashes: 0,
      status: "complete",
      reportNumber: autoNum2,
    }).returning();
    await tx.insert(activityLogTable).values({
      projectId,
      userId: req.user!.userId,
      userFullName: req.user!.fullName ?? "",
      userCompanyName: req.user!.companyName ?? "",
      actionType: "create",
      entityType: "clash_report",
      entityId: report.id,
      details: JSON.stringify({contractVersion:"clash-report-create.v1",clientRequestId:clientRequestId??null,fileName:report.fileName,reportNumber:autoNum2,message:`Created manual clash report: ${report.fileName} (${autoNum2})`}),
    });
    return report;
    });
    res.status(201).json(report);
  } catch (err) {
    if(err instanceof Error&&["report_create_request_conflict","report_create_receipt_unavailable"].includes(err.message)){res.status(409).json({error:err.message,message:"This creation request belongs to a different or unavailable saved report. Reopen project records before creating another report."});return;}
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/projects/:projectId/clash-reports/upload",
  authMiddleware,
  requirePermission("admin", "write"),
  upload,
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      if (!req.file) {
        res.status(400).json({ error: "no_file", message: "No file uploaded" });
        return;
      }
      const format = clashImportFormat(req.file.originalname);
      const originalName=req.file.originalname;
      const { extension: ext, spreadsheet: isSpreadsheet, xml: isXml } = format;
      const anthropic = await getAnthropicClientForUser({
        userId: req.user!.userId,
        projectId,
        feature: "clash_report_import",
      });

      let parsed: ClashImportRow[] = [];

      if (isXml) {
        try {
          const xmlContent = req.file.buffer.toString("utf-8");
          console.log("[clash-upload] XML file size:", xmlContent.length, "chars");

          // Split into chunks if large
          const xmlChunks = chunkClashSource(xmlContent);
          console.log("[clash-upload] XML chunks:", xmlChunks.length);

          for (const chunk of xmlChunks) {
            try {
              const extractMsg = await anthropic.messages.create({
                model: "claude-sonnet-4-5",
                max_tokens: 8192,
                system: `You are a Navisworks XML coordination report analyzer. Extract ALL clash viewpoints from Navisworks XML export files. Never skip viewpoints. Always return valid JSON.`,
                messages: [{
                  role: "user",
                  content: `Analyze this Navisworks XML chunk and extract ALL coordination viewpoints found in this chunk.

RULES:
- Extract every <view name="..."> element inside any viewfolder
- Viewpoint ID = prefix before first space (C.123, 12.001, UG.000)
- Description = everything after the ID
- Discipline: FP=fire/sprinkler, PB=plumbing/sanitary/CW, HVAC=duct/mechanical, ELEC=conduit/electrical, STRUCT=structural, COORD=default
- Level from ID: C.=CELLAR, UG.=UNDERGROUND, B.=BASEMENT, G.=GROUND, R.=ROOF, 12.=12TH FLOOR
- Status: open by default, resolved if in COMPLETE folder
- If no viewpoints found in this chunk return []

Return ONLY valid JSON array, no markdown:
[{"viewpoint":"C.123","description":"6 SAN IN CONFLICT WITH DUCT","holdUps":"","discipline":"PB","level":"CELLAR","assignedToName":"","resolutionNotes":null,"status":"open","dueDate":null}]

XML CHUNK:
${chunk}`
                }]
              });

              const extractText = extractMsg.content[0]?.type === "text" ? extractMsg.content[0].text : "[]";
              const mapped = normalizeAiClashRows(parseAiJsonArray(extractText), "xml");
              parsed = [...parsed, ...mapped];
              console.log("[clash-upload] XML chunk extracted:", mapped.length, "viewpoints, total so far:", parsed.length);
            } catch (chunkErr) {
              console.error("[clash-upload] XML chunk failed:", chunkErr);
              throw chunkErr;
            }
          }

          // Deduplicate by viewpoint ID
          parsed = deduplicateClashRows(parsed);

          console.log("[clash-upload] XML total after dedup:", parsed.length, "viewpoints");
        } catch (xmlErr) {
          console.error("[clash-upload] XML failed:", xmlErr);
          throw xmlErr;
        }
      }

      if (!isSpreadsheet && parsed.length === 0) {
        // Non-spreadsheet: use AI to extract directly (XML, HTML, BCF, TXT, etc.)
        try {
          const documentChunks=chunkClashSource(req.file.buffer.toString("utf-8"));
          for(const fileText of documentChunks){
          const extractMsg = await anthropic.messages.create({
            model: "claude-sonnet-4-5",
            max_tokens: 4000,
            messages: [{
              role: "user",
              content: `You are analyzing a construction clash/coordination report from software like Navisworks, Revit, Solibri, BIM 360, or similar tool.
This may be XML, HTML, BCF, plain text, or any other format.

IMPORTANT: Only extract COORDINATION CLASH viewpoints. Ignore documentation views, camera views, saved perspectives.
For Navisworks: look for folders named COORD, coordination, clashes, or dated folders like COORD 05-20-26.

Document:
${fileText}

Return ONLY a JSON array, no markdown:
[{"viewpoint":"C.001","description":"clash description","holdUps":"blocking issue or null","discipline":"PB or FP or ELEC or HVAC","level":"CELLAR or UNDERGROUND or 1ST","assignedTo":"contractor or null","resolutionNotes":"response/direction or null","status":"open or complete","deadline":"date or null"}]`
            }]
          });
          const extractText = extractMsg.content[0]?.type === "text" ? extractMsg.content[0].text : "[]";
          parsed = [...parsed,...normalizeAiClashRows(parseAiJsonArray(extractText), "document")];
          }
          parsed=deduplicateClashRows(parsed);
          console.log("[clash-upload] AI extracted from non-spreadsheet:", parsed.length, "clashes");
        } catch (e) {
          console.error("[clash-upload] AI extraction failed:", e);
          throw e;
        }
      } else if (isSpreadsheet) {
        // Spreadsheet: use column mapping
        const spreadsheet = canonicalSpreadsheetInput(req.file.buffer, req.file.originalname, "buffer", {});
        const workbook = XLSX.read(spreadsheet.data, spreadsheet.options);
        const { headers: hdrs, rows: dataRows } = selectClashSpreadsheetRows(workbook);

        let mapping: ClashColumnMapping = emptyClashColumnMapping();
        try {
          const mapMsg = await anthropic.messages.create({
            model: "claude-sonnet-4-5",
            max_tokens: 400,
            messages: [{
              role: "user",
              content: `Construction clash report headers (0-indexed): ${JSON.stringify(hdrs)}
Sample row: ${JSON.stringify(dataRows[0] ?? [])}
Map to column indices. Return ONLY valid JSON, no markdown:
{"clashId":<idx or -1>,"description":<idx>,"holdUps":<idx or -1>,"discipline":<idx or -1>,"level":<idx or -1>,"assignedTo":<idx or -1>,"status":<idx or -1>,"resolutionNotes":<idx or -1>,"deadline":<idx or -1>,"viewpoint":<idx or -1>}
Rules: viewpoint=viewpoint ID (UG.001 etc), holdUps=blocking issues, resolutionNotes=response/direction, level=floor/level, discipline=trade, assignedTo=responsible, clashId=sequence number`
          }]
        });
          const mt = mapMsg.content[0]?.type === "text" ? mapMsg.content[0].text : "{}";
          mapping = { ...mapping, ...JSON.parse(mt.replace(/```json\n?|```/g, "").trim()) };
          console.log("[clash-upload] AI mapping:", JSON.stringify(mapping));
        } catch (e) {
          console.error("[clash-upload] AI mapping failed:", e);
          throw e;
        }

        parsed = mapClashSpreadsheetRows(dataRows, mapping);
        console.log("[clash-upload] Parsed:", parsed.length, "rows. Sample:", JSON.stringify(parsed[0]));
      }

      if(!parsed.length){res.status(422).json({error:"no_importable_clashes",message:"No valid clashes were extracted. Review the source and mapping before retrying; no report was created."});return;}
      const persisted=await db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bimlog-plugin-sync'),${projectId})`);
      const existingReports = await tx.select({ reportNumber: clashReportsTable.reportNumber }).from(clashReportsTable).where(eq(clashReportsTable.projectId, projectId));
      const [project] = await tx.select({ code: projectsTable.code }).from(projectsTable).where(eq(projectsTable.id, projectId));
      const autoReportNumber = nextClashReportNumber(project?.code, existingReports.map(r => r.reportNumber));
      const [report] = await tx.insert(clashReportsTable).values({
        projectId,
        uploadedById: req.user!.userId,
        fileName: originalName,
        format: format.persistedFormat,
        totalClashes: parsed.length,
        status: "processing",
        reportNumber: autoReportNumber,
      }).returning();

      let clashIds:number[]=[];
      if (parsed.length > 0) {
        const saved=await tx.insert(clashesTable).values(
          parsed.map(p => ({
            clashReportId: report.id,
            projectId,
            clashIdOriginal: p.clashIdOriginal || null,
            description: p.description || null,
            element1: p.holdUps || null,
            discipline1: p.discipline1 || null,
            level: p.level || null,
            assignedToName: p.assignedToName || null,
            resolutionNotes: p.resolutionNotes || null,
            dueDate: p.dueDate || null,
            status: p.status,
          }))
        ).returning({id:clashesTable.id});
        clashIds=saved.map(row=>row.id);
      }

      await tx.insert(activityLogTable).values({
        projectId,
        userId: req.user!.userId,
        userFullName: req.user!.fullName ?? "",
        userCompanyName: req.user!.companyName ?? "",
        actionType: "upload",
        entityType: "clash_report",
        entityId: report.id,
        details: `Uploaded clash report: ${originalName} - ${parsed.length} clashes imported (${autoReportNumber})`,
      });
      return {report,clashIds};
      });
      res.status(201).json({ projectId,clash_report_id: persisted.report.id,clash_ids:persisted.clashIds,total_parsed: parsed.length, status: "processing" });
      rankClashesWithAI(persisted.report.id, projectId, parsed, anthropic).catch(console.error);
    } catch (err) {
      if (sendAiUsageError(res, err)) return;
      console.error("[clash-reports/upload] FAILED:", err);
      res.status(500).json({ error: "upload_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

async function rankClashesWithAI(reportId: number, projectId: number, clashList: any[], anthropicClient: { messages: { create: (input: any) => Promise<any> } }, audit?: typeof activityLogTable.$inferInsert) {
  try {
    console.log("[rankAI] Starting - clashList length:", clashList.length, "reportId:", reportId);
    if (clashList.length === 0) {
      console.log("[rankAI] EARLY EXIT - empty clashList");
      await db.update(clashReportsTable).set({ status: "complete" }).where(clashReportScopeWhere(projectId, reportId));
      return;
    }
    const allClashes = await db.select().from(clashesTable).where(and(clashScopeWhere(projectId, reportId),isNull(clashesTable.deletedAt))).orderBy(asc(clashesTable.id));
    const msg = await anthropicClient.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 2000,
      messages: [{
        role: "user",
        content: `You are a BIM coordination expert. Rank each clash by construction priority.
P1 = life safety or critical path blocker, resolve immediately.
P2 = must resolve this week, affects schedule.
P3 = monitor, resolve within 2 weeks.
P4 = cosmetic or minor, low urgency.
Return a JSON array only. No markdown. No explanation.
Each item: { "index": 0, "priority": "P1", "priority_reason": "one sentence" }

Clashes: ${JSON.stringify(clashList.map((c, i) => ({ index: i, description: c.description, element_1: c.element1, element_2: c.element2, discipline_1: c.discipline1, level: c.level })))}`,
      }],
    });
    const rawText = msg.content[0]?.type === "text" ? msg.content[0].text : "[]";
    console.log("[rankAI] Claude raw response:", rawText.slice(0, 500));
    // Strip markdown, find JSON array
    let jsonStr = rawText.replace(/```json\n?|```/g, "").trim();
    // Find the first [ and last ] to extract just the array
    const firstBracket = jsonStr.indexOf("[");
    const lastBracket = jsonStr.lastIndexOf("]");
    if (firstBracket !== -1 && lastBracket !== -1) {
      jsonStr = jsonStr.slice(firstBracket, lastBracket + 1);
    }
    console.log("[rankAI] Cleaned JSON:", jsonStr.slice(0, 200));
    const ranked = JSON.parse(jsonStr) as { index: number; priority: string; priority_reason: string }[];
    console.log("[rankAI] Ranked count:", ranked.length);
    // Validate priorities
    const validPriorities = ["P1", "P2", "P3", "P4"];
    if(!Array.isArray(ranked)||ranked.length!==clashList.length||new Set(ranked.map(r=>r.index)).size!==clashList.length||!ranked.every(r=>Number.isInteger(r.index)&&r.index>=0&&r.index<clashList.length&&validPriorities.includes(r.priority)&&typeof r.priority_reason==="string"))throw new Error("Ranking returned incomplete or invalid priorities");
    const validRanked = ranked;
    console.log("[rankAI] Valid ranked:", validRanked.length);
    if(allClashes.length!==clashList.length)throw new Error("Clash list changed; reload before reranking");
    console.log("[rankAI] Clashes in DB for report:", allClashes.length);
    await db.transaction(async transaction=>{
    await transaction.select({id:clashReportsTable.id}).from(clashReportsTable).where(clashReportScopeWhere(projectId,reportId)).for("update");
    const currentClashes=await transaction.select().from(clashesTable).where(and(clashScopeWhere(projectId,reportId),isNull(clashesTable.deletedAt))).orderBy(asc(clashesTable.id)).for("update");
    if(JSON.stringify(currentClashes)!==JSON.stringify(allClashes))throw new Error("Clashes changed during ranking; reload before retrying");
    for (const r of validRanked) {
      if (allClashes[r.index]) {
        console.log(`[rankAI] Updating clash ${allClashes[r.index].id} with priority ${r.priority}`);
        await transaction.update(clashesTable)
          .set({ priority: r.priority, priorityReason: r.priority_reason })
          .where(eq(clashesTable.id, allClashes[r.index].id));
      }
    }
    const p1 = validRanked.filter(r => r.priority === "P1").length;
    const p2 = validRanked.filter(r => r.priority === "P2").length;
    const p3 = validRanked.filter(r => r.priority === "P3").length;
    const p4 = validRanked.filter(r => r.priority === "P4").length;
    console.log("[rankAI] Updated clashes. P1:", p1, "P2:", p2, "P3:", p3, "P4:", p4);
    await transaction.update(clashReportsTable).set({
      status: "complete", p1Count: p1, p2Count: p2, p3Count: p3, p4Count: p4,
      aiSummary: `${p1} critical, ${p2} this week, ${p3} monitor, ${p4} low priority.`,
      updatedAt: new Date(),
    }).where(clashReportScopeWhere(projectId, reportId));
    if(audit)await transaction.insert(activityLogTable).values(audit);
    });
    console.log("[rankAI] Report updated to complete.");
  } catch (err) {
    console.error("[rankClashesWithAI] FAILED:", err);
    if(audit)throw err;
    await db.update(clashReportsTable).set({ status: "ranking_failed",aiSummary:"Imported records were saved, but AI ranking failed. Review the records and retry ranking." }).where(clashReportScopeWhere(projectId, reportId));
  }
}

// BIMLog Lens viewpoint sync - receive viewpoints from the Navisworks plugin.
router.post("/projects/:projectId/clash-reports/lens-next/local-viewpoints/upload",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new LensNextLocalUploadError("project_invalid", "Project identity is invalid.", 400);
      const body = req.body ?? {};
      if (body.contractVersion !== "lens-next-local-upload.v1" || body.confirmed !== true || typeof body.confirmationReason !== "string" || body.confirmationReason.trim().length < 3)
        throw new LensNextLocalUploadError("confirmation_required", "A separate explicit local-viewpoint upload confirmation and reason are required.", 422);
      const local = body.localViewpoint;
      if (!local || typeof local !== "object" || local.exactManagedIdentity !== true || local.serverId != null || Number(local.projectId) !== projectId)
        throw new LensNextLocalUploadError("local_identity_unresolved", "Only one exact BIMLog-managed local-only viewpoint can be uploaded.", 409);
      const viewpointId = String(local.viewpointId ?? "").trim();
      const navisworksGuid = String(local.navisworksGuid ?? "").trim().toLowerCase();
      const displayId = String(local.displayId ?? "").trim() || null;
      const modelFingerprint = String(body.modelFingerprint ?? "").trim().toLowerCase();
      if (!viewpointId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(navisworksGuid) || !/^[0-9a-f]{64}$/.test(modelFingerprint))
        throw new LensNextLocalUploadError("local_identity_invalid", "The local viewpoint GUID or model fingerprint is invalid.", 422);
      const result = await db.transaction(async tx => {
        const existing = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.projectId, projectId), or(eq(lensViewpointsTable.navisworksGuid, navisworksGuid), eq(lensViewpointsTable.viewpointId, viewpointId)))).limit(1);
        if (existing.length) throw new LensNextLocalUploadError("platform_identity_exists", "BIMLog already contains this viewpoint identity; upload will not overwrite it.", 409);
        if (displayId) {
          const collision = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.displayId, displayId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
          if (collision.length) throw new LensNextLocalUploadError("display_id_conflict", "An active BIMLog record already owns this display ID.", 409);
        }
        const priority = Number(local.priority);
        const [inserted] = await tx.insert(lensViewpointsTable).values({
          projectId, viewpointId, navisworksGuid, displayId,
          note: String(local.note ?? "").trim() || null, trade: String(local.trade ?? "").trim() || null,
          responsibleCompany: String(local.responsibleCompany ?? "").trim() || null,
          reportType: String(local.reportType ?? "").trim() || null, floor: String(local.floor ?? "").trim() || null,
          priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
          openItems: String(local.openItems ?? "").trim() || null,
          status: ["open","follow_up","waiting_design","under_review","approved","resolved"].includes(String(local.status)) ? String(local.status) : "open",
          lifecycleStatus: "active", revisionNumber: 1, syncedAt: new Date(),
        }).returning();
        if (!inserted) throw new LensNextLocalUploadError("atomic_insert_failed", "BIMLog did not create the local viewpoint record.", 500);
        const rebound = validateAndRebindLocalVisualState(body.visualState, { projectId, serverId: inserted.id, viewpointId, modelFingerprint });
        const sequence = await assignTradeFloorSeq(projectId, inserted.trade, inserted.floor, null, tx);
        await tx.update(lensViewpointsTable).set({ screenshotUrl: rebound.screenshotDataUrl, visualStateJson: rebound.json, visualStateDigest: rebound.digest, tradeFloorSeq: sequence.seq, tradeFloorSeqCorrection: sequence.correction, updatedAt: new Date() }).where(eq(lensViewpointsTable.id, inserted.id));
        await tx.insert(activityLogTable).values({projectId,userId:req.user!.userId,userFullName:req.user!.fullName??"",userCompanyName:req.user!.companyName??"",actionType:"lens_local_viewpoint_uploaded",entityType:"lens_viewpoint",entityId:inserted.id,details:JSON.stringify({viewpointId,navisworksGuid,visualStateDigest:rebound.digest,reason:body.confirmationReason.trim()})});
        return { serverId: inserted.id, viewpointId, navisworksGuid, visualStateDigest: rebound.digest, tradeFloorSeq: sequence.seq };
      });
      res.status(201).json({ success: true, contractVersion: "lens-next-local-upload.v1", created: true, result });
    } catch (error) {
      if (error instanceof LensNextLocalUploadError) { res.status(error.status).json({ error: error.code, message: error.message, digestDiagnostics: error.digestDiagnostics }); return; }
      if ((error as { code?: string })?.code === "23505") { res.status(409).json({ error: "platform_identity_conflict", message: "A concurrent BIMLog record now owns this viewpoint identity; nothing was overwritten." }); return; }
      res.status(500).json({ error: "lens_next_local_upload_failed", message: "The atomic local viewpoint upload failed; no partial record was committed." });
    }
  });

router.post("/projects/:projectId/clash-reports/lens-next/issues/create",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const correlationId = randomUUID();
    const clientRequestId = String(req.get("x-request-id") ?? "").trim() || null;
    let transactionStarted = false;
    let transactionCommitted = false;
    let stage = "request_validation";
    res.setHeader("X-Correlation-Id", correlationId);
    const trace = (outcome: "START" | "PASS" | "FAIL" | "SKIP", details: Record<string, unknown> = {}) => {
      console.log("[lens-next-create]", {
        correlationId,
        clientRequestId,
        projectId: Number.isSafeInteger(projectId) ? projectId : null,
        stage,
        outcome,
        ...details,
      });
    };
    try {
      trace("START", { contentLength: req.get("content-length") ?? null });
      if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new LensNextLocalUploadError("project_invalid", "Project identity is invalid.", 400);
      const body = req.body ?? {};
      if (body.contractVersion !== "lens-next-create.v1" || body.confirmed !== true || typeof body.confirmationReason !== "string" || body.confirmationReason.trim().length < 3)
        throw new LensNextLocalUploadError("confirmation_required", "Explicit viewpoint creation confirmation and reason are required.", 422);
      const viewpointId = String(body.viewpointId ?? "").trim();
      const modelFingerprint = String(body.modelFingerprint ?? "").trim().toLowerCase();
      const issue = body.issue ?? {};
      const note = String(issue.note ?? "").trim();
      const trade = String(issue.trade ?? "").trim();
      const floor = String(issue.floor ?? "").trim();
      const responsibleCompany = String(issue.responsibleCompany ?? "").trim();
      const reportType = String(issue.reportType ?? "").trim();
      const openItems = String(issue.openItems ?? "").trim();
      const status = String(issue.status ?? "open");
      const priority = Number(issue.priority);
      if (!viewpointId || viewpointId.length > 160 || !/^[a-f0-9]{64}$/.test(modelFingerprint) || !note || !trade || !floor || !reportType || !Number.isInteger(priority) || priority < 1 || priority > 5 || !["open","follow_up","waiting_design","approved","resolved"].includes(status))
        throw new LensNextLocalUploadError("create_fields_invalid", "Trade, instruction, report type, floor, priority, status, viewpoint identity, and model identity are required.", 422);
      trace("PASS", {
        contractVersion: body.contractVersion,
        viewpointId,
        modelFingerprint,
        navigationContractVersion: String(body.visualState?.ContractVersion ?? body.visualState?.contractVersion ?? "") || null,
        screenshotPresent: Boolean(body.visualState?.ScreenshotDataUrl ?? body.visualState?.screenshotDataUrl),
        issue: { trade, floor, reportType, priority, status, responsibleCompanyPresent: Boolean(responsibleCompany), openItemsPresent: Boolean(openItems) },
      });
      stage = "transaction_start";
      transactionStarted = true;
      const result = await db.transaction(async tx => {
        stage = "duplicate_identity_query";
        trace("START", { viewpointId });
        const existing = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.viewpointId, viewpointId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
        if (existing.length) throw new LensNextLocalUploadError("platform_identity_exists", "BIMLog already contains this viewpoint identity; creation will not overwrite it.", 409);
        trace("PASS");
        stage = "provisional_viewpoint_insert";
        trace("START");
        const [inserted] = await tx.insert(lensViewpointsTable).values({
          projectId, viewpointId, note, trade, floor, responsibleCompany: responsibleCompany || null,
          reportType, priority, openItems: openItems || null, status,
          lifecycleStatus: "active", revisionNumber: 1, mutationVersion: 1, capturedAt: new Date(), syncedAt: new Date(),
        }).returning();
        if (!inserted) throw new LensNextLocalUploadError("atomic_insert_failed", "BIMLog did not create the viewpoint record.", 500);
        trace("PASS", { provisionalServerId: inserted.id });
        stage = "visual_package_validation_rebinding";
        trace("START", { provisionalServerId: inserted.id });
        const rebound = validateAndRebindLocalVisualState(body.visualState, { projectId, serverId: inserted.id, viewpointId, modelFingerprint });
        trace("PASS", { provisionalServerId: inserted.id, digest: rebound.digest, visualStateBytes: Buffer.byteLength(rebound.json, "utf8"), screenshotAccepted: Boolean(rebound.screenshotDataUrl) });
        stage = "trade_sequence_assignment";
        trace("START", { trade });
        stage = "floor_sequence_assignment";
        trace("START", { floor });
        stage = "trade_floor_sequence_assignment";
        const sequence = await assignAvailableTradeFloorDisplay(projectId, trade, floor, tx as any);
        stage = "trade_sequence_assignment";
        trace("PASS", { sequence: sequence.seq });
        stage = "floor_sequence_assignment";
        trace("PASS", { sequence: sequence.seq });
        stage = "display_id_construction";
        trace("START", { sequence: sequence.seq });
        const displayId = sequence.displayId;
        trace("PASS", { displayId });
        stage = "final_visual_package_update";
        trace("START", { provisionalServerId: inserted.id, displayId });
        await tx.update(lensViewpointsTable).set({ displayId, screenshotUrl: rebound.screenshotDataUrl, visualStateJson: rebound.json, visualStateDigest: rebound.digest, tradeFloorSeq: sequence.seq, tradeFloorSeqCorrection: sequence.correction, updatedAt: new Date() }).where(eq(lensViewpointsTable.id, inserted.id));
        trace("PASS", { provisionalServerId: inserted.id, displayId });
        stage = "audit_relationship_work";
        await tx.insert(activityLogTable).values({projectId,userId:req.user!.userId,userFullName:req.user!.fullName??"",userCompanyName:req.user!.companyName??"",actionType:"lens_issue_created",entityType:"lens_viewpoint",entityId:inserted.id,details:JSON.stringify({viewpointId,displayId,visualStateDigest:rebound.digest,reason:body.confirmationReason.trim()})});
        trace("PASS", {serverId:inserted.id});
        return { serverId: inserted.id, viewpointId, displayId, visualStateDigest: rebound.digest, revisionNumber: 1, lifecycleStatus: "active", displayCode: displayId };
      });
      transactionCommitted = true;
      stage = "transaction_commit";
      trace("PASS", { serverId: result.serverId, displayId: result.displayId });
      res.status(201).json({ success: true, contractVersion: "lens-next-create.v1", created: true, result });
    } catch (error) {
      try { console.error(serializeLensNextCreateFailure({ error, correlationId, projectId, stage })); }
      catch { reportOperationalFailure("LENS_NEXT_CREATE_FAILURE_SERIALIZATION_FAILED"); }
      if (transactionStarted && !transactionCommitted) {
        stage = "transaction_rollback";
        trace("PASS");
      }
      if (error instanceof LensNextLocalUploadError) { res.status(error.status).json({ error: error.code, message: error.message, digestDiagnostics: error.digestDiagnostics }); return; }
      if ((error as { code?: string })?.code === "23505") { res.status(409).json({ error: "platform_identity_conflict", message: "A concurrent BIMLog record now owns this viewpoint identity; nothing was overwritten." }); return; }
      res.status(500).json({ error: "lens_next_create_failed", message: "The atomic viewpoint creation failed; no partial record was committed.", correlationId });
    }
  });

router.post("/projects/:projectId/clash-reports/lens-next/issues/:serverId/local-viewpoint",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId), serverId = Number(req.params.serverId);
    try {
      const body = req.body ?? {}, viewpointId = String(body.viewpointId ?? "").trim();
      const navisworksGuid = String(body.navisworksGuid ?? "").trim().toLowerCase();
      const visualStateDigest = String(body.visualStateDigest ?? "").trim().toLowerCase();
      const confirmationReason = String(body.confirmationReason ?? "").trim();
      if (body.contractVersion !== "lens-next-local-confirm.v1" || !Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(serverId) || serverId <= 0 || !viewpointId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(navisworksGuid) || !/^[a-f0-9]{64}$/.test(visualStateDigest) || confirmationReason.length < 3)
        throw new LensNextLocalUploadError("local_confirmation_invalid", "The local Saved Viewpoint confirmation is invalid.", 422);
      const result = await db.transaction(async tx => {
        const rows = await tx.update(lensViewpointsTable).set({ navisworksGuid, updatedAt: new Date() }).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.viewpointId, viewpointId), eq(lensViewpointsTable.visualStateDigest, visualStateDigest), eq(lensViewpointsTable.lifecycleStatus, "active"), isNull(lensViewpointsTable.navisworksGuid))).returning({ id: lensViewpointsTable.id });
        if (rows.length === 1) {
          await tx.insert(activityLogTable).values({ projectId, userId: req.user!.userId, userFullName: req.user!.fullName, userCompanyName: req.user!.companyName, actionType: "lens_next_local_identity_confirmed", entityType: "lens_viewpoint", entityId: serverId, details: confirmationReason });
          return { replayed: false };
        }
        const [existing] = await tx.select({ navisworksGuid: lensViewpointsTable.navisworksGuid }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.viewpointId, viewpointId), eq(lensViewpointsTable.visualStateDigest, visualStateDigest), eq(lensViewpointsTable.lifecycleStatus, "active")));
        if (existing?.navisworksGuid?.toLowerCase() === navisworksGuid) return { replayed: true };
        throw new LensNextLocalUploadError("local_confirmation_conflict", "The exact BIMLog record could not accept this local Saved Viewpoint identity.", 409);
      });
      res.json({ success: true, contractVersion: "lens-next-local-confirm.v1", serverId, viewpointId, navisworksGuid, replayed: result.replayed });
    } catch (error) {
      if (error instanceof LensNextLocalUploadError) { res.status(error.status).json({ error: error.code, message: error.message }); return; }
      if ((error as { code?: string })?.code === "23505") { res.status(409).json({ error: "navisworks_guid_conflict", message: "This Navisworks Saved Viewpoint is already bound to another active BIMLog identity." }); return; }
      res.status(500).json({ error: "local_confirmation_failed", message: "The local Saved Viewpoint identity was not recorded." });
    }
  });

type LensLinkedItemType = "rfi" | "submittal";
const lensLinkTypes = new Set<LensLinkedItemType>(["rfi", "submittal"]);
const validPositiveId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

router.post("/projects/:projectId/clash-reports/lens-next/issues/:serverId/revit-navigation", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), issueId = validPositiveId(req.params.serverId);
  if (!projectId || !issueId) { res.status(400).json({ error: "invalid_identifier" }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const issueResult = await client.query(`SELECT id,viewpoint_id,visual_state_json,visual_state_digest FROM lens_viewpoints WHERE id=$1 AND project_id=$2 AND lifecycle_status='active' FOR SHARE`, [issueId, projectId]);
    const issue = issueResult.rows[0];
    if (!issue?.visual_state_digest) throw Object.assign(new Error("The exact active Lens visual package is unavailable."), { status: 409, code: "revit_visual_state_unavailable" });
    const validated = buildRevitNavigationTarget({ projectId, issueId, viewpointId:String(issue.viewpoint_id), visualStateDigest:String(issue.visual_state_digest), visualState:typeof issue.visual_state_json==="string"?JSON.parse(issue.visual_state_json):issue.visual_state_json, model:req.body?.model, revitElementIds:req.body?.revitElementIds });
    const created = await createRevitNavigationRequest(client, { projectId, issueId, userId: req.user!.userId, target: validated.target, digest: validated.digest });
    await client.query("COMMIT");
    res.status(201).json({ success: true, contractVersion: validated.target.contractVersion, ...created, targetDigest: validated.digest, target: validated.target });
  } catch (error) {
    await client.query("ROLLBACK");
    const safe = error as { status?: number; code?: string; message?: string };
    res.status(safe.status ?? 500).json({ error: safe.code ?? "revit_navigation_request_failed", message: safe.message ?? "Revit navigation request failed." });
  } finally { client.release(); }
});

router.post("/projects/:projectId/clash-reports/lens-next/issues/:serverId/revit-navigation/:requestId/receipt", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), issueId = validPositiveId(req.params.serverId), requestId = String(req.params.requestId ?? "");
  const receipt = req.body?.receipt;
  if (!projectId || !issueId || !/^[0-9a-f-]{36}$/i.test(requestId) || !receipt || receipt.requestId !== requestId || receipt.projectId !== projectId || receipt.issueId !== issueId || !["opened","already-opened","blocked"].includes(receipt.outcome)) { res.status(422).json({ error: "revit_receipt_invalid" }); return; }
  const updated = await pool.query(`UPDATE lens_next_revit_navigation_events SET outcome=$1,receipt_json=$2::jsonb,completed_at=NOW() WHERE project_id=$3 AND lens_viewpoint_id=$4 AND request_id=$5 AND requested_by_id=$6 AND outcome='requested' AND expires_at>NOW() AND target_digest=$7 RETURNING request_id,outcome,completed_at`, [receipt.outcome,JSON.stringify(receipt),projectId,issueId,requestId,req.user!.userId,String(receipt.targetDigest ?? "")]);
  if (!updated.rowCount) { res.status(409).json({ error: "revit_receipt_conflict", message: "The request is missing, expired, already completed, or belongs to another identity." }); return; }
  res.json({ success: true, contractVersion: "lens-next-revit-navigation.v1", receipt: updated.rows[0] });
});

const lensReferenceUpload = singleFileUpload({ fileSize: LENS_REFERENCE_MAX_BYTES, files: 1, fields: 0, parts: 1 });

async function readLensReferenceAttachments(projectId: number, serverId: number) {
  const links = await db.select({ linkId: linkedItemsTable.id, fileId: filesTable.id, fileName: filesTable.fileName, fileSize: filesTable.fileSizeBytes, mimeType: filesTable.fileType, createdAt: filesTable.createdAt })
    .from(linkedItemsTable).innerJoin(filesTable, and(eq(filesTable.id, linkedItemsTable.toId), eq(filesTable.projectId, projectId), eq(filesTable.source, "lens-viewpoint-reference")))
    .where(and(eq(linkedItemsTable.projectId, projectId), eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.fromId, serverId), eq(linkedItemsTable.toType, "file"), eq(linkedItemsTable.linkType, "reference"))).orderBy(linkedItemsTable.id);
  return links.map(item => presentLensReferenceAttachment(projectId, item));
}

async function readLensLinkedItems(projectId: number, serverId: number) {
  const links = await db.select().from(linkedItemsTable).where(and(
    eq(linkedItemsTable.projectId, projectId),
    or(
      and(eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.fromId, serverId), inArray(linkedItemsTable.toType, ["rfi", "submittal"])),
      and(eq(linkedItemsTable.toType, "lens_viewpoint"), eq(linkedItemsTable.toId, serverId), inArray(linkedItemsTable.fromType, ["rfi", "submittal"])),
    ),
  )).orderBy(linkedItemsTable.id);
  const targetOf = (link: typeof links[number]) => link.fromType === "lens_viewpoint" ? { type: link.toType, id: link.toId } : { type: link.fromType, id: link.fromId };
  const rfiIds = links.map(targetOf).filter(target => target.type === "rfi").map(target => target.id);
  const submittalIds = links.map(targetOf).filter(target => target.type === "submittal").map(target => target.id);
  type LinkTarget = { id: number; number: string; title: string };
  const [rfis, submittals, eligibleRfis, eligibleSubmittals] = await Promise.all([
    rfiIds.length ? db.select({ id: rfisTable.id, number: rfisTable.number, title: rfisTable.subject }).from(rfisTable).where(and(eq(rfisTable.projectId, projectId), inArray(rfisTable.id, rfiIds), isNull(rfisTable.deletedAt))) : Promise.resolve([] as LinkTarget[]),
    submittalIds.length ? db.select({ id: submittalsTable.id, number: submittalsTable.number, title: submittalsTable.title }).from(submittalsTable).where(and(eq(submittalsTable.projectId, projectId), inArray(submittalsTable.id, submittalIds), isNull(submittalsTable.deletedAt))) : Promise.resolve([] as LinkTarget[]),
    db.select({ id: rfisTable.id, number: rfisTable.number, title: rfisTable.subject }).from(rfisTable).where(and(eq(rfisTable.projectId, projectId), isNull(rfisTable.deletedAt))).orderBy(rfisTable.number, rfisTable.id),
    db.select({ id: submittalsTable.id, number: submittalsTable.number, title: submittalsTable.title }).from(submittalsTable).where(and(eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt))).orderBy(submittalsTable.number, submittalsTable.id),
  ]);
  const targets = new Map<string, { id: number; number: string; title: string }>();
  rfis.forEach(item => targets.set(`rfi:${item.id}`, item));
  submittals.forEach(item => targets.set(`submittal:${item.id}`, item));
  return {
    links: links.flatMap(link => {
      const target = targetOf(link), item = targets.get(`${target.type}:${target.id}`);
      return item ? [{ linkId: link.id, type: target.type as LensLinkedItemType, authoritativeId: item.id, displayId: item.number, title: item.title }] : [];
    }),
    eligible: [
      ...eligibleRfis.map(item => ({ type: "rfi" as const, authoritativeId: item.id, displayId: item.number, title: item.title })),
      ...eligibleSubmittals.map(item => ({ type: "submittal" as const, authoritativeId: item.id, displayId: item.number, title: item.title })),
    ],
  };
}

router.get("/projects/:projectId/clash-reports/lens-next/issues/:serverId/links", authMiddleware, requireProjectMember(), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId);
  if (!projectId || !serverId) { res.status(400).json({ error: "invalid_identifier", message: "Project and viewpoint identifiers must be positive integers." }); return; }
  const [viewpoint] = await db.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
  if (!viewpoint) { res.status(404).json({ error: "viewpoint_not_found", message: "Active Lens viewpoint not found in this project." }); return; }
  res.json({ success: true, ...(await readLensLinkedItems(projectId, serverId)) });
});

router.post("/projects/:projectId/clash-reports/lens-next/issues/:serverId/links", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId);
  const targetType = String(req.body?.targetType ?? "") as LensLinkedItemType;
  const targetId = validPositiveId(req.body?.targetId);
  if (!projectId || !serverId || !targetId || !lensLinkTypes.has(targetType)) { res.status(400).json({ error: "invalid_link", message: "A valid authoritative RFI or Submittal identifier is required." }); return; }
  try {
    const created = await db.transaction(async tx => {
      const [viewpoint] = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).for("update").limit(1);
      if (!viewpoint) throw Object.assign(new Error("Active Lens viewpoint not found in this project."), { status: 404, code: "viewpoint_not_found" });
      const [target] = targetType === "rfi"
        ? await tx.select({ id: rfisTable.id }).from(rfisTable).where(and(eq(rfisTable.id, targetId), eq(rfisTable.projectId, projectId), isNull(rfisTable.deletedAt))).limit(1)
        : await tx.select({ id: submittalsTable.id }).from(submittalsTable).where(and(eq(submittalsTable.id, targetId), eq(submittalsTable.projectId, projectId), isNull(submittalsTable.deletedAt))).limit(1);
      if (!target) throw Object.assign(new Error(`${targetType === "rfi" ? "RFI" : "Submittal"} not found or ineligible in this project.`), { status: 404, code: "target_not_found" });
      const [duplicate] = await tx.select({ id: linkedItemsTable.id }).from(linkedItemsTable).where(and(eq(linkedItemsTable.projectId, projectId), or(
        and(eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.fromId, serverId), eq(linkedItemsTable.toType, targetType), eq(linkedItemsTable.toId, targetId)),
        and(eq(linkedItemsTable.toType, "lens_viewpoint"), eq(linkedItemsTable.toId, serverId), eq(linkedItemsTable.fromType, targetType), eq(linkedItemsTable.fromId, targetId)),
      ))).limit(1);
      if (duplicate) throw Object.assign(new Error("This exact BIMLog item is already linked."), { status: 409, code: "duplicate_link" });
      const [link] = await tx.insert(linkedItemsTable).values({ projectId, fromType: "lens_viewpoint", fromId: serverId, toType: targetType, toId: targetId, linkType: "related", createdById: req.user!.userId }).returning({ id: linkedItemsTable.id });
      return link;
    });
    res.status(201).json({ success: true, linkId: created.id, ...(await readLensLinkedItems(projectId, serverId)) });
  } catch (error) {
    const safe = error as { status?: number; code?: string; message?: string };
    res.status(safe.status ?? 500).json({ error: safe.code ?? "lens_link_failed", message: safe.message ?? "The BIMLog item link could not be created." });
  }
});

router.delete("/projects/:projectId/clash-reports/lens-next/issues/:serverId/links/:linkId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId), linkId = validPositiveId(req.params.linkId);
  if (!projectId || !serverId || !linkId) { res.status(400).json({ error: "invalid_identifier", message: "Link identifiers must be positive integers." }); return; }
  const removed = await db.delete(linkedItemsTable).where(and(eq(linkedItemsTable.id, linkId), eq(linkedItemsTable.projectId, projectId), or(
    and(eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.fromId, serverId), inArray(linkedItemsTable.toType, ["rfi", "submittal"])),
    and(eq(linkedItemsTable.toType, "lens_viewpoint"), eq(linkedItemsTable.toId, serverId), inArray(linkedItemsTable.fromType, ["rfi", "submittal"])),
  ))).returning({ id: linkedItemsTable.id });
  if (removed.length !== 1) { res.status(404).json({ error: "link_not_found", message: "Linked BIMLog item not found for this viewpoint and project." }); return; }
  res.json({ success: true, ...(await readLensLinkedItems(projectId, serverId)) });
});

router.get("/projects/:projectId/clash-reports/lens-next/issues/:serverId/attachments", authMiddleware, requireProjectMember(), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId);
  if (!projectId || !serverId) { res.status(400).json({ error: "invalid_identifier", message: "Project and viewpoint identifiers must be positive integers." }); return; }
  const [viewpoint] = await db.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
  if (!viewpoint) { res.status(404).json({ error: "viewpoint_not_found", message: "Active Lens viewpoint not found in this project." }); return; }
  res.json({ success: true, attachments: await readLensReferenceAttachments(projectId, serverId) });
});

router.post("/projects/:projectId/clash-reports/lens-next/issues/:serverId/attachments", authMiddleware, requirePermission("admin", "write"), lensReferenceUpload, async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId);
  if (!projectId || !serverId) { res.status(400).json({ error: "invalid_identifier", message: "Project and viewpoint identifiers must be positive integers." }); return; }
  if (!req.file) { res.status(400).json({ error: "reference_file_required", message: "Select one reference file to upload." }); return; }
  let storagePath: string | null = null;
  try {
    const { fileName, mimeType } = validateLensReferenceFile(req.file);
    const [viewpoint] = await db.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).limit(1);
    if (!viewpoint) throw Object.assign(new Error("Active Lens viewpoint not found in this project."), { status: 404, code: "viewpoint_not_found" });
    storagePath = await storage.upload(req.file.buffer, projectId, `lens-reference-${randomUUID()}-${fileName}`);
    const hash = createHash("sha256").update(req.file.buffer).digest("hex"), status = await getDefaultValue("file_status");
    await db.transaction(async tx => {
      const [lockedViewpoint] = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).for("update").limit(1);
      if (!lockedViewpoint) throw Object.assign(new Error("Active Lens viewpoint not found in this project."), { status: 404, code: "viewpoint_not_found" });
      const [file] = await tx.insert(filesTable).values({ projectId, fileName, fileSize: req.file!.size, fileSizeBytes: req.file!.size, fileType: mimeType, status, uploadedById: req.user!.userId, fileHash: hash, documentRelationship: "reference", documentRelationshipDeclaredAt: new Date(), source: "lens-viewpoint-reference", storagePath, fileMetadata: { lensNextReference: true } }).returning({ id: filesTable.id });
      if (!file) throw new Error("Reference file metadata was not created.");
      await tx.insert(linkedItemsTable).values({ projectId, fromType: "lens_viewpoint", fromId: serverId, toType: "file", toId: file.id, linkType: "reference", createdById: req.user!.userId });
    });
    storagePath = null;
    res.status(201).json({ success: true, attachments: await readLensReferenceAttachments(projectId, serverId) });
  } catch (error) {
    if (storagePath) try { await storage.delete(storagePath); } catch (cleanupError) { console.error("[lens-next-reference-cleanup]", { projectId, serverId, storagePath, error: cleanupError instanceof Error ? cleanupError.message : "cleanup_failed" }); }
    const safe = error as { status?: number; code?: string; message?: string };
    res.status(safe.status ?? 500).json({ error: safe.code ?? "reference_upload_failed", message: safe.message ?? "The reference attachment could not be uploaded." });
  }
});

router.delete("/projects/:projectId/clash-reports/lens-next/issues/:serverId/attachments/:attachmentId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = validPositiveId(req.params.projectId), serverId = validPositiveId(req.params.serverId), attachmentId = validPositiveId(req.params.attachmentId);
  if (!projectId || !serverId || !attachmentId) { res.status(400).json({ error: "invalid_identifier", message: "Attachment identifiers must be positive integers." }); return; }
  try {
    const storagePath = await db.transaction(async tx => {
      const [viewpoint] = await tx.select({ id: lensViewpointsTable.id }).from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active"))).for("update").limit(1);
      if (!viewpoint) throw Object.assign(new Error("Active Lens viewpoint not found in this project."), { status: 404, code: "viewpoint_not_found" });
      const [link] = await tx.select({ id: linkedItemsTable.id, fileId: filesTable.id, storagePath: filesTable.storagePath }).from(linkedItemsTable).innerJoin(filesTable, and(eq(filesTable.id, linkedItemsTable.toId), eq(filesTable.projectId, projectId), eq(filesTable.source, "lens-viewpoint-reference"))).where(and(eq(linkedItemsTable.id, attachmentId), eq(linkedItemsTable.projectId, projectId), eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.fromId, serverId), eq(linkedItemsTable.toType, "file"), eq(linkedItemsTable.linkType, "reference"))).limit(1);
      if (!link) throw Object.assign(new Error("Reference attachment not found for this viewpoint and project."), { status: 404, code: "attachment_not_found" });
      const [file] = await tx.select({ id: filesTable.id }).from(filesTable).where(and(eq(filesTable.id, link.fileId), eq(filesTable.projectId, projectId))).for("update").limit(1);
      if (!file) throw Object.assign(new Error("Reference attachment metadata is unavailable."), { status: 404, code: "attachment_not_found" });
      await tx.delete(linkedItemsTable).where(eq(linkedItemsTable.id, link.id));
      const remaining = await tx.select({ id: linkedItemsTable.id }).from(linkedItemsTable).where(and(eq(linkedItemsTable.projectId, projectId), or(and(eq(linkedItemsTable.fromType, "file"), eq(linkedItemsTable.fromId, file.id)), and(eq(linkedItemsTable.toType, "file"), eq(linkedItemsTable.toId, file.id))))).limit(1);
      if (remaining.length) return null;
      await tx.delete(filesTable).where(and(eq(filesTable.id, file.id), eq(filesTable.projectId, projectId), eq(filesTable.source, "lens-viewpoint-reference")));
      return link.storagePath;
    });
    if (storagePath) await storage.delete(storagePath);
    res.json({ success: true, attachments: await readLensReferenceAttachments(projectId, serverId) });
  } catch (error) {
    const safe = error as { status?: number; code?: string; message?: string };
    res.status(safe.status ?? 500).json({ error: safe.code ?? "reference_remove_failed", message: safe.message ?? "The reference attachment could not be removed." });
  }
});

// Registered BEFORE the "/:reportId" routes so "lens-sync"/"lens-pull" are not
// captured by the :reportId path parameter.
router.post("/projects/:projectId/clash-reports/lens-sync",
  // The raw-body bypass in app.ts buffered the bytes and skipped express.json for
  // this path, so we parse here. Long Issue Notes arrive with raw line breaks /
  // tabs left unescaped inside string literals, which plain JSON.parse rejects;
  // escape those control chars (then fall back to the structural/decimal repair)
  // so a viewpoint with a long multi-line note still syncs.
  (req, _res, next) => {
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
    try {
      const hasViewpoints = req.body && typeof req.body === "object" && Array.isArray((req.body as { viewpoints?: unknown }).viewpoints);
      if (!hasViewpoints && raw && raw.length) {
        const text = raw.toString("utf8").replace(/^\uFEFF/, "").trim();
        if (text.startsWith("{") || text.startsWith("[")) {
          try {
            req.body = JSON.parse(text);
          } catch (parseErr) {
            const { repaired: ctrlFixed, fixes: ctrlFixes } = escapeJsonStringControlChars(text);
            try {
              req.body = JSON.parse(ctrlFixed);
              if (ctrlFixes > 0) console.warn("[lens-sync] escaped", ctrlFixes, "raw control char(s) inside string literal(s) from plugin payload");
            } catch {
              const { repaired, fixes } = repairPluginJson(ctrlFixed);
              if (fixes > 0 || ctrlFixes > 0) {
                req.body = JSON.parse(repaired);
                console.warn("[lens-sync] repaired", fixes, "structural defect(s) +", ctrlFixes, "control char(s) from plugin payload");
              } else {
                throw parseErr;
              }
            }
          }
        }
      }
    } catch (e) {
      console.error("[lens-sync] body recovery failed:", e instanceof Error ? e.message : String(e));
    }
    next();
  },
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const viewpoints: any[] = Array.isArray(req.body?.viewpoints) ? req.body.viewpoints : [];
      if (viewpoints.length === 0) {
        res.status(400).json({ error: "no_viewpoints", message: "Request body must include a non-empty viewpoints array" });
        return;
      }
      const results: Array<{ viewpointId: string; id: number | null; status: string; created: boolean; tradeFloorSeq?: number | null; tradeFloorSeqCorrection?: number | null; skipped?: boolean; reason?: string }> = [];
      const now = new Date();
      const seen = new Set<string>();
      console.log(`[lens-sync] project=${projectId} received ${viewpoints.length} viewpoint(s)`);
      const repairOrphanedSupersededRows = async () => {
        const rows = await db.select({
          id: lensViewpointsTable.id,
          displayId: lensViewpointsTable.displayId,
          lifecycleStatus: lensViewpointsTable.lifecycleStatus,
          supersedesId: lensViewpointsTable.supersedesId,
        }).from(lensViewpointsTable).where(eq(lensViewpointsTable.projectId, projectId));
        const hasChild = new Set(rows.map(r => r.supersedesId).filter((x): x is number => x != null));
        const activeDisplayIds = new Set(
          rows
            .filter(r => (r.lifecycleStatus ?? "active") === "active" && r.displayId)
            .map(r => r.displayId as string)
        );
        const repairIds = rows
          .filter(r => r.lifecycleStatus === "superseded")
          .filter(r => !hasChild.has(r.id))
          .filter(r => !r.displayId || !activeDisplayIds.has(r.displayId))
          .map(r => r.id);
        if (repairIds.length === 0) return 0;
        const repaired = await db.update(lensViewpointsTable)
          .set({ lifecycleStatus: "active", updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.projectId, projectId), inArray(lensViewpointsTable.id, repairIds)))
          .returning({ id: lensViewpointsTable.id });
        console.warn(`[lens-sync] repaired ${repaired.length} orphaned superseded row(s) back to active for project=${projectId}`);
        return repaired.length;
      };
      // Trim to a non-empty string or null so blank GUIDs ("") do not collapse
      // distinct viewpoints into one dedup key or diverge from the conflict target.
      const norm = (x: unknown): string | null => {
        const s = x != null ? String(x).trim() : "";
        return s.length > 0 ? s : null;
      };
      const readSourceProjectId = (payload: any): number | null => {
        const raw = payload?.sourceProjectId ?? payload?.projectId ?? req.body?.sourceProjectId ?? req.body?.projectId;
        if (raw == null || String(raw).trim() === "") return null;
        const parsed = Number(raw);
        return parsed;
      };
      // Validate every supplied row before any reconciliation can persist one.
      for(const row of viewpoints){
        if(!norm(row?.viewpointId))continue;
        const source=readSourceProjectId(row);
        if(source!=null&&(!Number.isFinite(source)||source!==projectId)){res.status(409).json({error:"project_mismatch",message:"This snapshot includes another project; no rows were synchronized.",expectedProjectId:projectId,receivedProjectId:Number.isFinite(source)?source:null});return;}
        const visual=typeof row?.visualStateJson==="string"?row.visualStateJson.trim():"";
        const digest=typeof row?.visualStateDigest==="string"&&/^[a-f0-9]{64}$/i.test(row.visualStateDigest.trim())?row.visualStateDigest.trim():"";
        if(visual&&Buffer.byteLength(visual,"utf8")>4*1024*1024){res.status(413).json({error:"visual_state_too_large",message:"Lens visual state exceeds the 4 MiB native-bridge limit."});return;}
        if(Boolean(visual)!==Boolean(digest)){res.status(422).json({error:"visual_state_incomplete",message:"Visual state JSON and its SHA-256 digest must be supplied together."});return;}
      }
      // The plugin sends an all-zeros GUID as a placeholder for viewpoints saved
      // in earlier sessions. It is not a real key; treating it as one would make
      // every such viewpoint collide on the (project_id, navisworks_guid) unique
      // constraint. Normalize it (and null/empty) to null so these route to the
      // viewpoint_id arbiter instead and never raise a unique-violation.
      const ZERO_GUID = "00000000-0000-0000-0000-000000000000";
      for (const v of viewpoints) {
        const viewpointId = norm(v?.viewpointId);
        if (!viewpointId) continue;
        const sourceProjectId = readSourceProjectId(v);
        if (sourceProjectId != null && (!Number.isFinite(sourceProjectId) || sourceProjectId !== projectId)) {
          res.status(409).json({
            error: "project_mismatch",
            message: "This Navisworks model is locked to a different BIMLog project. Open BIMLog Lens Settings and choose the correct project before syncing.",
            expectedProjectId: projectId,
            receivedProjectId: Number.isFinite(sourceProjectId) ? sourceProjectId : null,
          });
          return;
        }
        const rawGuid = norm(v?.navisworksGuid);
        const navisworksGuid = rawGuid && rawGuid.toLowerCase() !== ZERO_GUID ? rawGuid : null;
        const displayId = norm(v?.displayId);
        console.log(`[lens-sync] viewpoint received: viewpointId="${viewpointId}" guid=${navisworksGuid ?? "(none)"} displayId=${displayId ?? "(none)"}`);
        // Dedup key prefers the Navisworks GUID (stable across re-captures);
        // falls back to the viewpoint name for legacy callers without a GUID.
        const dedupKey = navisworksGuid ?? viewpointId;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        const priorityNum = v?.priority != null && !Number.isNaN(Number(v.priority)) ? Number(v.priority) : 3;
        const capturedAt = v?.capturedAt ? new Date(v.capturedAt) : null;
        const tradeVal = v?.trade != null ? String(v.trade) : null;
        const responsibleCompanyVal = v?.responsibleCompany != null && String(v.responsibleCompany).trim()
          ? String(v.responsibleCompany).trim()
          : null;
        const floorVal = v?.floor != null ? String(v.floor) : null;
        const visualStateJson = typeof v?.visualStateJson === "string" && v.visualStateJson.trim()
          ? v.visualStateJson.trim()
          : null;
        const visualStateDigest = typeof v?.visualStateDigest === "string" && /^[0-9a-f]{64}$/i.test(v.visualStateDigest.trim())
          ? v.visualStateDigest.trim().toLowerCase()
          : null;
        if (visualStateJson && Buffer.byteLength(visualStateJson, "utf8") > 4 * 1024 * 1024) {
          res.status(413).json({ error: "visual_state_too_large", message: "Lens visual state exceeds the 4 MiB native-bridge limit." });
          return;
        }
        if ((visualStateJson && !visualStateDigest) || (!visualStateJson && visualStateDigest)) {
          res.status(422).json({ error: "visual_state_incomplete", message: "Visual state JSON and its SHA-256 digest must be supplied together." });
          return;
        }
        // Part 5: only stored if the plugin sends it; never generated server-side.
        const issueGroupId = norm(v?.issueGroupId);
        // Optional sequence number the plugin optimistically assigned. Used only to
        // decide whether a correction ("R" number) is needed; absent today.
        const claimedSeq = v?.tradeFloorSeq != null && !Number.isNaN(Number(v.tradeFloorSeq)) ? Number(v.tradeFloorSeq) : null;
        // Test-reset rehydration: if the platform was wiped but Navisworks still has
        // BIMLog metadata, replay the local lifecycle/revision facts instead of
        // flattening those rows back to ordinary active R1 viewpoints.
        const localLifecycleRaw = norm(v?.localLifecycle);
        const replayLifecycle = localLifecycleRaw === "superseded" || localLifecycleRaw === "voided" ? localLifecycleRaw : "active";
        // Replay the workflow status the plugin pushed (from the viewpoint's status folder) so a
        // wipe + re-sync restores Follow Up / Waiting Design / Approved / Resolved. Unknown/blank
        // falls back to open - the default for a brand-new viewpoint.
        const incomingStatus = norm(v?.status);
        const LENS_STATUSES = ["open", "follow_up", "waiting_design", "under_review", "approved", "resolved"];
        const replayStatus = incomingStatus && LENS_STATUSES.includes(incomingStatus) ? incomingStatus : "open";
        const replayRevision = v?.revisionNumber != null && !Number.isNaN(Number(v.revisionNumber)) ? Math.max(1, Number(v.revisionNumber)) : 1;
        const localSupersedesDisplayId = norm(v?.localSupersedesId);
        // Atomic dedup: INSERT ... ON CONFLICT DO NOTHING on navisworks_guid when
        // provided (else viewpoint_id). A returned row means we created it; an empty
        // result means it already existed (incl. a concurrent insert), so we fetch
        // it and report created:false.
        const conflictTarget = navisworksGuid
          ? [lensViewpointsTable.projectId, lensViewpointsTable.navisworksGuid]
          : [lensViewpointsTable.projectId, lensViewpointsTable.viewpointId];
        const fetchExisting = async () => {
          const [row] = navisworksGuid
            ? await db.select().from(lensViewpointsTable)
                .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.navisworksGuid, navisworksGuid)))
            : await db.select().from(lensViewpointsTable)
                .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.viewpointId, viewpointId)));
          return row;
        };
        // display_id collision guard: dedup keys on guid/viewpoint_id, so a retried
        // or mis-tagged sync carrying a NEW viewpoint_id but a display_id that already
        // belongs to a DIFFERENT active chain slips past dedup and opens a stray
        // duplicate row (the id=24 pending-action incident). Refuse to create a second
        // active row for an existing display_id; the partial unique index
        // lens_viewpoints_project_display_active_unique is the DB-level backstop.
        // Superseded/voided replay rows are allowed through because the partial
        // uniqueness contract only protects active rows.
        if (displayId && replayLifecycle === "active") {
          const [displayClash] = await db.select().from(lensViewpointsTable)
            .where(and(
              eq(lensViewpointsTable.projectId, projectId),
              eq(lensViewpointsTable.displayId, displayId),
              eq(lensViewpointsTable.lifecycleStatus, "active"),
            ));
          if (displayClash && displayClash.viewpointId !== viewpointId) {
            console.warn(`[lens-sync] SKIPPED display_id collision: displayId="${displayId}" already active on id=${displayClash.id} (viewpointId="${displayClash.viewpointId}"), incoming viewpointId="${viewpointId}"`);
            // id:null deliberately - the colliding row belongs to a DIFFERENT viewpoint
            // (matched by display_id, not the incoming viewpoint_id). Returning its real
            // id in an "already exists"-shaped body would let an unaware plugin mis-bind
            // its sync receipt to a row it never touched. skipped/reason carry the signal.
            results.push({ viewpointId, id: null, status: displayClash.status, created: false, skipped: true, reason: "display_id_collision" });
            continue;
          }
        }
        try {
          // All-or-nothing per viewpoint: the insert, the atomic sequence
          // increment, and the back-fill of the assigned sequence onto the new
          // row must commit together. Otherwise a failure after the insert would
          // leave a persisted row with a null sequence that the retry path (which
          // returns the existing row) could never repair.
          const txResult = await db.transaction(async (tx) => {
            let replaySupersedesId: number | null = null;
            if (localSupersedesDisplayId) {
              const [superseded] = await tx.select({ id: lensViewpointsTable.id })
                .from(lensViewpointsTable)
                .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.displayId, localSupersedesDisplayId)))
                .limit(1);
              replaySupersedesId = superseded?.id ?? null;
            }
            const insertedRows = await tx.insert(lensViewpointsTable).values({
              projectId,
              viewpointId,
              navisworksGuid,
              displayId,
              note: v?.note != null ? String(v.note) : null,
              trade: tradeVal,
              responsibleCompany: responsibleCompanyVal,
              reportType: v?.reportType != null ? String(v.reportType) : null,
              priority: priorityNum,
              floor: floorVal,
              openItems: v?.openItems != null ? String(v.openItems) : null,
              visualStateJson,
              visualStateDigest,
              capturedAt: capturedAt && !Number.isNaN(capturedAt.getTime()) ? capturedAt : null,
              status: replayStatus,
              issueGroupId,
              lifecycleStatus: replayLifecycle,
              supersedesId: replaySupersedesId,
              revisionNumber: replayRevision,
              syncedAt: now,
              // Part 3: the partial unique indexes only cover active rows, so the
              // ON CONFLICT arbiter must carry the matching predicate or Postgres
              // raises 42P10 and the dedup safety net breaks.
            }).onConflictDoNothing({ target: conflictTarget, where: sql`lifecycle_status = 'active'` }).returning();
            if (insertedRows.length === 0) return null;
            const inserted = insertedRows[0];
            // Part 2: real Trade+Floor sequence authority. A single atomic
            // statement creates the counter row on first use and increments it
            // under concurrency - no read-then-write race.
            const r = await assignTradeFloorSeq(projectId, tradeVal, floorVal, claimedSeq, tx);
            await tx.update(lensViewpointsTable)
              .set({ tradeFloorSeq: r.seq, tradeFloorSeqCorrection: r.correction })
              .where(eq(lensViewpointsTable.id, inserted.id));
            await tx.insert(activityLogTable).values({projectId,userId:req.user!.userId,userFullName:req.user!.fullName??"",userCompanyName:req.user!.companyName??"",actionType:"lens_viewpoint_synced",entityType:"lens_viewpoint",entityId:inserted.id,details:JSON.stringify({viewpointId,navisworksGuid,displayId,tradeFloorSeq:r.seq,lifecycleStatus:replayLifecycle})});
            return { inserted, assignedSeq: r.seq, correction: r.correction };
          });
          if (txResult) {
            const { inserted, assignedSeq, correction } = txResult;
            console.log(`[lens-sync] CREATED viewpointId="${viewpointId}" id=${inserted.id} seq=${assignedSeq}${correction != null ? ` R${correction}` : ""}`);
            results.push({ viewpointId, id: inserted.id, status: inserted.status, created: true, tradeFloorSeq: assignedSeq, tradeFloorSeqCorrection: correction });
            continue;
          }
          const existing = await fetchExisting();
          if (existing) {
            console.log(`[lens-sync] ALREADY EXISTS viewpointId="${viewpointId}" id=${existing.id}`);
            // Return the stored seq on the existing-row path too (not just created),
            // so a client that lost its local counter can recover it from a re-sync
            // instead of being forced to lens-pull.
            results.push({ viewpointId, id: existing.id, status: existing.status, created: false, tradeFloorSeq: existing.tradeFloorSeq ?? null, tradeFloorSeqCorrection: existing.tradeFloorSeqCorrection ?? null });
          } else {
            console.log(`[lens-sync] WARNING no row inserted or found for viewpointId="${viewpointId}"`);
          }
        } catch (err) {
          // Only a unique-violation (23505) is an expected transitional collision:
          // a legacy row shares this viewpoint_id but has a null GUID, so the GUID
          // arbiter does not catch it. Treat that as existing; surface anything else.
          if ((err as { code?: string })?.code !== "23505") throw err;
          const [legacy] = await db.select().from(lensViewpointsTable)
            .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.viewpointId, viewpointId)));
          if (legacy) {
            console.log(`[lens-sync] ALREADY EXISTS (legacy viewpoint_id) viewpointId="${viewpointId}" id=${legacy.id}`);
            results.push({ viewpointId, id: legacy.id, status: legacy.status, created: false, tradeFloorSeq: legacy.tradeFloorSeq ?? null, tradeFloorSeqCorrection: legacy.tradeFloorSeqCorrection ?? null });
          } else if (displayId) {
            // Race: another request opened the same display_id between our guard and
            // this insert, so the partial unique index rejected us. Treat as a skip.
            const [displayClash] = await db.select().from(lensViewpointsTable)
              .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.displayId, displayId), eq(lensViewpointsTable.lifecycleStatus, "active")));
            if (displayClash && displayClash.viewpointId !== viewpointId) {
              console.warn(`[lens-sync] SKIPPED display_id collision (race): displayId="${displayId}" active on id=${displayClash.id}, incoming viewpointId="${viewpointId}"`);
              // id:null deliberately - see the pre-insert guard above for the rationale.
              results.push({ viewpointId, id: null, status: displayClash.status, created: false, skipped: true, reason: "display_id_collision" });
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
      }
      res.json({ success: true, results });
    } catch (err) {
      res.status(500).json({ error: "lens_sync_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// Read-only authorization/context check for a copied-model import. The source
// project is never queried here: access is answered from the current user's
// membership/super-admin record only, so an inaccessible source project leaks no
// customer data beyond the numeric ID already embedded in the local NWD.
router.get("/projects/:projectId/clash-reports/lens-import-context",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const targetProjectId = Number(req.params.projectId);
    const sourceProjectId = Number(req.query.sourceProjectId);
    if (!Number.isInteger(sourceProjectId) || sourceProjectId <= 0) {
      res.status(400).json({ error: "invalid_source_project", message: "sourceProjectId must be a positive integer" });
      return;
    }
    try {
      const target = await pool.query<{ id: number; code: string; name: string }>(
        `SELECT id, code, name FROM projects WHERE id = $1 LIMIT 1`, [targetProjectId]);
      if (target.rows.length !== 1 || target.rows[0].id !== targetProjectId) {
        res.status(404).json({ error: "target_project_not_found", message: "The configured destination project does not exist" });
        return;
      }
      const access = await pool.query<{ allowed: boolean }>(`
        SELECT (
          EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_super_admin = true)
          OR EXISTS (SELECT 1 FROM project_members WHERE user_id = $1 AND project_id = $2 AND status = 'active')
        ) AS allowed`, [req.user!.userId, sourceProjectId]);
      res.json({
        success: true,
        target: { ...target.rows[0], writable: true },
        sourceProjectId,
        sourceAccess: access.rows[0]?.allowed === true,
        sourceAccessChecked: true,
        sourceProjectContacted: false,
      });
    } catch (err) {
      const correlationId = randomUUID();
      logLensImportInternal("lens-import-context", correlationId, err);
      res.status(500).json({ error: "LENS_IMPORT_CONTEXT_FAILED", message: "The project import context could not be verified. Try again or contact support with the correlation ID.", correlationId });
    }
  });

// Atomic and idempotent copied-model import. The request contains only metadata
// embedded in the local NWD; this handler never reads or mutates the source
// project. A target-project/import-key lock makes retries, lost responses and
// concurrent confirmations return one stable mapping.
router.post("/projects/:projectId/clash-reports/lens-import",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const targetProjectId = Number(req.params.projectId);
    const authenticatedUserId = req.user!.userId;
    const correlationId = randomUUID();
    let plan;
    try {
      plan = validateAndHashLensImportRequest(req.body, authenticatedUserId, targetProjectId);
    } catch (err) {
      if (err instanceof LensImportValidationError) {
        res.status(err.status).json({ error: err.code, message: err.message, correlationId });
        return;
      }
      logLensImportInternal("lens-import-validation", correlationId, err);
      res.status(400).json({ error: "INVALID_IMPORT_REQUEST", message: "The import request is invalid.", correlationId });
      return;
    }
    const { importKey, modelKey, requestHash, sourceProjectIds, records: normalized } = plan;
    let client: LensImportDbClient | null = null;
    try {
      client = await pool.connect() as unknown as LensImportDbClient;
      if (!client) throw new Error("Database client unavailable");
      await client.query("BEGIN");
      const target = await client.query(`SELECT id, code, name FROM projects WHERE id = $1 LIMIT 1`, [targetProjectId]) as { rows: Array<{ id: number; code: string; name: string }> };
      if (target.rows.length !== 1 || target.rows[0].id !== targetProjectId) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "TARGET_PROJECT_NOT_FOUND", message: "The configured destination project was not found.", correlationId });
        return;
      }
      await client.query(`INSERT INTO lens_import_batches
        (target_project_id, import_key, model_key, request_hash, source_project_ids, status, requested_by_id)
        VALUES ($1,$2,$3,$4,$5,'pending',$6)
        ON CONFLICT (requested_by_id, target_project_id, import_key) DO NOTHING`,
        [targetProjectId, importKey, modelKey, requestHash, sourceProjectIds.join(","), authenticatedUserId]);
      const batchResult = await client.query(
        `SELECT id, status, model_key, request_hash, requested_by_id, target_project_id FROM lens_import_batches
         WHERE requested_by_id = $1 AND target_project_id = $2 AND import_key = $3 FOR UPDATE`,
        [authenticatedUserId, targetProjectId, importKey]) as { rows: Array<{ id: number; status: string; model_key: string; request_hash: string; requested_by_id: number; target_project_id: number }> };
      const batch = batchResult.rows[0];
      if (!batch) throw new Error("Import batch could not be acquired");
      if (batch.requested_by_id !== authenticatedUserId || batch.target_project_id !== targetProjectId || batch.model_key !== modelKey || batch.request_hash !== requestHash) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "IMPORT_IDEMPOTENCY_CONFLICT", message: "This import key was already used with different import content. Create a new import plan instead of reusing the key.", correlationId });
        return;
      }
      if (batch.status === "complete") {
        const existing = await client.query(`SELECT source_identity_key AS "sourceIdentityKey", source_project_id AS "sourceProjectId",
          source_server_id AS "sourceServerId", source_physical_id AS "sourcePhysicalId", target_server_id AS "targetServerId",
          target_physical_id AS "targetPhysicalId", target_viewpoint_id AS "targetViewpointId", lineage_status AS "lineageStatus"
          FROM lens_import_items WHERE batch_id = $1 ORDER BY id`, [batch.id]);
        await client.query("COMMIT");
        res.json({ success: true, reusedBatch: true, importBatchId: batch.id, target: target.rows[0], sourceProjectContacted: false,
          created: 0, reused: existing.rows.length, unresolved: existing.rows.filter((x: any) => x.lineageStatus === "unresolved").length, failed: 0, mappings: existing.rows });
        return;
      }
      const mapping = new Map<string, { targetServerId: number; targetPhysicalId: string; targetViewpointId: string }>();
      const mappingRows: any[] = [];
      for (const row of normalized) {
        const suffix = createHash("sha256").update(requestHash + "|" + row.sourceIdentityKey).digest("hex").slice(0, 24);
        const targetViewpointId = `import-${targetProjectId}-${suffix}`;
        const targetPhysicalId = randomUUID();
        const inserted = await client.query(`INSERT INTO lens_viewpoints
          (project_id, viewpoint_id, note, trade, responsible_company, report_type, priority, floor, open_items,
           status, issue_group_id, lifecycle_status, revision_number, synced_at, import_batch_id, source_project_id,
           source_server_id, source_physical_id, source_display_label, imported_lineage_status, bimlog_physical_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW(),$14,$15,$16,$17,$18,'pending',$19) RETURNING id`,
          [targetProjectId, targetViewpointId, row.note, row.trade, row.responsibleCompany, row.reportType, row.priority,
           row.floor, row.openItems, row.status, row.issueGroupId, row.lifecycle, row.revisionNumber, batch.id,
           row.sourceProjectId, row.sourceServerId, row.sourcePhysicalId, row.sourceDisplayLabel, targetPhysicalId]) as { rows: Array<{ id: number }> };
        const targetServerId = inserted.rows[0].id;
        mapping.set(row.sourceIdentityKey, { targetServerId, targetPhysicalId, targetViewpointId });
        mappingRows.push({ row, targetServerId, targetPhysicalId, targetViewpointId });
      }
      let unresolved = 0;
      for (const item of mappingRows) {
        let lineageStatus = "not_applicable";
        if (item.row.sourceSupersedesIdentityKey) {
          const predecessor = mapping.get(item.row.sourceSupersedesIdentityKey);
          if (predecessor) {
            await client.query(`UPDATE lens_viewpoints SET supersedes_id = $1, imported_lineage_status = 'remapped' WHERE id = $2`, [predecessor.targetServerId, item.targetServerId]);
            lineageStatus = "remapped";
          } else {
            await client.query(`UPDATE lens_viewpoints SET imported_lineage_status = 'unresolved' WHERE id = $1`, [item.targetServerId]);
            lineageStatus = "unresolved";
            unresolved++;
          }
        } else {
          await client.query(`UPDATE lens_viewpoints SET imported_lineage_status = 'not_applicable' WHERE id = $1`, [item.targetServerId]);
        }
        await client.query(`INSERT INTO lens_import_items
          (batch_id, target_project_id, source_identity_key, source_project_id, source_server_id, source_physical_id,
           source_navisworks_guid, source_display_label, target_server_id, target_physical_id, target_viewpoint_id, lineage_status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [batch.id, targetProjectId, item.row.sourceIdentityKey, item.row.sourceProjectId, item.row.sourceServerId,
           item.row.sourcePhysicalId, item.row.sourceNavisworksGuid, item.row.sourceDisplayLabel, item.targetServerId,
           item.targetPhysicalId, item.targetViewpointId, lineageStatus]);
        item.lineageStatus = lineageStatus;
      }
      await client.query(`UPDATE lens_import_batches SET status='complete', created_count=$1, unresolved_count=$2, completed_at=NOW() WHERE id=$3`, [mappingRows.length, unresolved, batch.id]);
      await client.query("COMMIT");
      res.json({ success: true, reusedBatch: false, importBatchId: batch.id, target: target.rows[0], sourceProjectContacted: false,
        created: mappingRows.length, reused: 0, unresolved, failed: 0,
        mappings: mappingRows.map(x => ({ sourceIdentityKey: x.row.sourceIdentityKey, sourceProjectId: x.row.sourceProjectId,
          sourceServerId: x.row.sourceServerId, sourcePhysicalId: x.row.sourcePhysicalId, targetServerId: x.targetServerId,
          targetPhysicalId: x.targetPhysicalId, targetViewpointId: x.targetViewpointId, lineageStatus: x.lineageStatus })) });
    } catch (err) {
      if (client) { try { await client.query("ROLLBACK"); } catch { /* preserve the original internal failure */ } }
      logLensImportInternal("lens-import", correlationId, err);
      res.status(500).json({ error: "LENS_IMPORT_FAILED", message: "The import could not be completed. No local metadata should be changed. Retry with the correlation ID if support is needed.", correlationId });
    } finally {
      if (client) client.release();
    }
  });

// BIMLog Lens viewpoint pull - all viewpoints for a project, newest capture first.
router.get("/projects/:projectId/clash-reports/lens-pull",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const v = lensViewpointsTable;
      const paged = req.query.inventory === "metadata";
      const before = Number(req.query.before ?? 2147483648);
      if (paged && (!Number.isSafeInteger(before) || before < 1 || before > 2147483648))
        { res.status(400).json({ error: "invalid_inventory_cursor" }); return; }
      const [currentUser] = await db.select({ isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
      const activeMembership = currentUser?.isSuperAdmin ? null : await pool.query(`SELECT role FROM project_members WHERE project_id=$1 AND user_id=$2 AND status='active'`, [projectId, req.user!.userId]);
      const activeRole = currentUser?.isSuperAdmin ? "project_admin" : activeMembership?.rows[0]?.role ?? null;
      const roleMeta = activeRole ? await getConfigOptionMeta("member_role", activeRole) : null;
      const publishing = {
        contractVersion: "lens-next-publish.v1",
        allowed: Boolean(currentUser?.isSuperAdmin || ["admin", "write"].includes(roleMeta?.permission ?? "")),
        actions: ["status", "comment", "assignment"],
      };
      // Read heavy columns only for installed clients that need the original contract.
      const batch = async (reader: Pick<typeof db, "select">, ids?: number[]) => {
        const rows = await reader.select({
          ...getTableColumns(v),
          screenshotUrl: paged ? sql<string | null>`case when octet_length(${v.screenshotUrl}) > 0 then 'present' end` : v.screenshotUrl,
          visualStateJson: sql<string | null>`case when octet_length(${v.visualStateJson}) > 0 then 'present' end`,
        }).from(v).where(and(eq(v.projectId, projectId), ids ? inArray(v.id, ids)
          : before <= 2147483647 ? lt(v.id, before) : undefined))
          .orderBy(desc(v.id)).limit(ids ? ids.length : 101);
        const more = !ids && rows.length > 100;
        if (more) rows.pop();
        if (ids) {
          const positions = new Map(ids.map((id,index) => [id,index]));
          if (rows.length !== ids.length) throw new Error("Lens snapshot changed");
          rows.sort((a,b) => positions.get(a.id)! - positions.get(b.id)!);
        }
        const predecessors = rows.flatMap(row => row.supersedesId == null ? [] : [row.supersedesId]);
        // Resolve each row's predecessor (supersedesId) to its short code so the table can
        // show "supersedes FI-001" without a second round-trip.
        const codeOf = (row: { trade: string | null; tradeFloorSeq: number | null }): string | null => {
          if (row.tradeFloorSeq == null) return null;
          const tr = row.trade || "";
          const abbr = (tr.length > 2 ? tr.slice(0, 2) : tr).toUpperCase() || "??";
          return `${abbr}-${String(row.tradeFloorSeq).padStart(3, "0")}`;
        };
        const byId = new Map<number, Pick<typeof rows[number], "trade" | "tradeFloorSeq">>(rows.map(r => [r.id, r]));
        if (predecessors.length) {
          const refs = await reader.select({ id: v.id, trade: v.trade, tradeFloorSeq: v.tradeFloorSeq })
            .from(v).where(and(eq(v.projectId, projectId), inArray(v.id, predecessors)));
          for (const ref of refs) byId.set(ref.id, ref);
        }
        const viewpoints = rows.map(r => {
          const visualPackage = classifyVisualPackageTruth(r);
          return ({
          id: r.id,
          projectId: r.projectId,
          viewpointId: r.viewpointId,
          displayId: r.displayId,
          navisworksGuid: r.navisworksGuid,
          note: r.note,
          trade: r.trade,
          responsibleCompany: r.responsibleCompany,
          reportType: r.reportType,
          priority: r.priority,
          floor: r.floor,
          openItems: r.openItems,
          capturedAt: r.capturedAt,
          status: r.status,
          syncedAt: r.syncedAt,
          tradeFloorSeq: r.tradeFloorSeq,
          tradeFloorSeqCorrection: r.tradeFloorSeqCorrection,
          issueGroupId: r.issueGroupId,
          lifecycleStatus: r.lifecycleStatus,
          supersedesId: r.supersedesId,
          supersedesCode: r.supersedesId != null && byId.has(r.supersedesId) ? codeOf(byId.get(r.supersedesId)!) : null,
          revisionNumber: r.revisionNumber,
          mutationVersion: r.mutationVersion,
          bimlogPhysicalId: r.bimlogPhysicalId,
          importBatchId: r.importBatchId,
          sourceProjectId: r.sourceProjectId,
          sourceServerId: r.sourceServerId,
          sourcePhysicalId: r.sourcePhysicalId,
          importedLineageStatus: r.importedLineageStatus,
          screenshotUrl: paged ? null : r.screenshotUrl,
          ...(paged ? { hasCapture: Boolean(r.screenshotUrl) } : {}),
          visualStateAvailable: visualPackage.available,
          visualStateDigest: visualPackage.digest,
          visualPackageState: visualPackage.state,
        });
        });
        return { viewpoints, nextBefore: more ? rows[rows.length - 1].id : null };
      };
      if (paged && (req.query.stream !== "1" || req.query.before !== undefined)) {
        await sendLensInventory(req, res, { success: true, publishing, ...await batch(db) });
        return;
      }
      // A single consistent snapshot, with bounded DB reads and socket backpressure.
      // The cursor carries only IDs, even when the project has gigabytes of images.
      const snapshotDb = paged ? inventoryMetadataDb : inventoryDb;
      await snapshotDb.transaction(async tx => {
        if (res.destroyed) return;
        async function* readSnapshot() {
          const order = paged ? sql`id DESC` : sql`captured_at DESC, id DESC`;
          await tx.execute(sql`DECLARE lens_rows NO SCROLL CURSOR FOR SELECT id FROM lens_viewpoints
            WHERE project_id=${projectId} ORDER BY ${order}`);
          while (!res.destroyed) {
            const page = await tx.execute(paged ? sql`FETCH FORWARD 100 FROM lens_rows` : sql`FETCH FORWARD 8 FROM lens_rows`);
            if (!page.rows.length) break;
            const ids = page.rows.map(row => Number(row.id));
            const result = await batch(tx, ids);
            yield* result.viewpoints;
          }
        }
        // Bound inactivity, not total time or bytes, for large legacy projects.
        const socket = res.socket;
        const priorTimeout = socket?.timeout ?? 0;
        const stalled = () => res.destroy();
        res.setTimeout(30_000, stalled);
        try {
          await sendLensInventory(req, res, {
            success: true, publishing, viewpoints: readSnapshot(),
            ...(paged ? { streamedMetadata: true, nextBefore: null } : {}),
          });
        } finally {
          res.off("timeout", stalled);
          if (socket && !socket.destroyed) socket.setTimeout(priorTimeout);
        }
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
    } catch (err) {
      if (res.headersSent || res.destroyed) {
        if (!res.destroyed) res.destroy();
        return;
      }
      if (err instanceof Error && /timeout exceeded when trying to connect|connection terminated due to connection timeout/i.test(err.message)) {
        res.set("Retry-After", "3").status(503).json({ error: "lens_inventory_busy", message: "Lens is busy. Retry in a few seconds." });
        return;
      }
      res.status(500).json({ error: "lens_pull_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

router.get("/projects/:projectId/clash-reports/lens-capture/:id",
  authMiddleware, requireProjectMember(), async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    const version = Number(req.query.version);
    res.set("Cache-Control", "private, no-store");
    if (![id, version].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647))
      return res.status(400).json({ error: "invalid_capture_reference" });
    const v = lensViewpointsTable;
    const [row] = await db.select({ screenshotUrl: v.screenshotUrl }).from(v)
      .where(and(eq(v.projectId, projectId), eq(v.id, id), eq(v.mutationVersion, version))).limit(1);
    if (!row?.screenshotUrl) return res.status(404).json({ error: "capture_unavailable" });
    return res.json({ projectId, id, version, screenshotUrl: row.screenshotUrl });
  }
);

router.get("/projects/:projectId/clash-reports/lens-next/issues/:viewpointId/viewpoints",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const issueId = Number(req.params.viewpointId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(issueId) || issueId <= 0) {
      res.status(400).json({ error: "lens_issue_viewpoint_identity_invalid" }); return;
    }
    const issue = await pool.query(`SELECT id FROM lens_viewpoints WHERE id=$1 AND project_id=$2`, [issueId, projectId]);
    if (!issue.rowCount) { res.status(404).json({ error: "lens_issue_not_found" }); return; }
    const viewpoints = await pool.query(`SELECT id,issue_id,project_id,model_fingerprint,name,viewpoint_type,display_order,is_primary,lifecycle_status,navisworks_guid,screenshot_url,visual_state_digest,captured_by_user_id,captured_at,renamed_at,archived_at,created_at,updated_at FROM lens_issue_viewpoints WHERE issue_id=$1 AND project_id=$2 ORDER BY CASE WHEN lifecycle_status='active' THEN 0 ELSE 1 END,display_order,id`, [issueId, projectId]);
    res.json({ success: true, contractVersion: "lens-issue-viewpoints.v1", issueId, viewpoints: viewpoints.rows });
  },
);

router.post("/projects/:projectId/clash-reports/lens-next/issues/:viewpointId/viewpoints",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const issueId = Number(req.params.viewpointId);
    const body = req.body ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const viewpointType = typeof body.viewpointType === "string" ? body.viewpointType.trim() : "";
    const modelFingerprint = typeof body.modelFingerprint === "string" ? body.modelFingerprint.trim().toLowerCase() : "";
    const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const visualStateJson = typeof body.visualStateJson === "string" ? body.visualStateJson.trim() : "";
    const visualStateDigest = typeof body.visualStateDigest === "string" ? body.visualStateDigest.trim().toLowerCase() : "";
    const expectedMutationVersion = Number(body.expectedMutationVersion);
    if (body.contractVersion !== "lens-issue-viewpoints.v1" || !Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(issueId) || issueId <= 0) {
      res.status(400).json({ error: "lens_issue_viewpoint_request_invalid" }); return;
    }
    if (name.length < 1 || name.length > 120 || !["coordination", "detail", "context", "verification"].includes(viewpointType) || modelFingerprint.length < 8 || modelFingerprint.length > 256 || idempotencyKey.length < 8 || idempotencyKey.length > 200 || reason.length < 5 || reason.length > 500) {
      res.status(422).json({ error: "lens_issue_viewpoint_fields_invalid" }); return;
    }
    if (!Number.isSafeInteger(expectedMutationVersion) || expectedMutationVersion < 1 || !visualStateJson || Buffer.byteLength(visualStateJson, "utf8") > 4 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(visualStateDigest)) {
      res.status(422).json({ error: "lens_issue_viewpoint_visual_state_invalid" }); return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const issueResult = await client.query(`SELECT id,viewpoint_id,lifecycle_status,revision_number,mutation_version FROM lens_viewpoints WHERE id=$1 AND project_id=$2 FOR UPDATE`, [issueId, projectId]);
      const issue = issueResult.rows[0];
      if (!issue || issue.lifecycle_status !== "active") { await client.query("ROLLBACK"); res.status(404).json({ error: "lens_issue_not_found" }); return; }
      const replay = await client.query(`SELECT id,name,display_order,is_primary,lifecycle_status,screenshot_url,visual_state_digest FROM lens_issue_viewpoints WHERE issue_id=$1 AND idempotency_key=$2`, [issueId, idempotencyKey]);
      if (replay.rows[0]) { await client.query("COMMIT"); res.status(200).json({ success: true, created: false, replayed: true, viewpoint: replay.rows[0] }); return; }
      if (Number(issue.mutation_version) !== expectedMutationVersion) { await client.query("ROLLBACK"); res.status(409).json({ error: "lens_issue_stale_write", currentMutationVersion: Number(issue.mutation_version) }); return; }
      const verifiedVisualState = validatePersistedLensNextVisualState(visualStateJson, visualStateDigest, { projectId, serverId: issueId, viewpointId: String(issue.viewpoint_id), lifecycleStatus: String(issue.lifecycle_status), revisionNumber: Number(issue.revision_number) });
      const parsedVisualState = verifiedVisualState.state;
      const screenshotUrl = selectLensReportImage(parsedVisualState).dataUrl;
      const capturedFingerprint = String(parsedVisualState.ModelFingerprint ?? parsedVisualState.modelFingerprint ?? "").trim().toLowerCase();
      if (capturedFingerprint !== modelFingerprint) { await client.query("ROLLBACK"); res.status(409).json({ error: "lens_issue_viewpoint_model_mismatch" }); return; }
      const orderResult = await client.query(`SELECT COALESCE(MAX(display_order),-1)+1 AS next_order FROM lens_issue_viewpoints WHERE issue_id=$1 AND lifecycle_status='active'`, [issueId]);
      const id = randomUUID();
      const displayOrder = Number(orderResult.rows[0]?.next_order ?? 0);
      await client.query(`INSERT INTO lens_issue_viewpoints(id,issue_id,idempotency_key,project_id,model_fingerprint,name,viewpoint_type,display_order,is_primary,lifecycle_status,screenshot_url,visual_state_json,visual_state_digest,captured_by_user_id,captured_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false,'active',$9,$10,$11,$12,now())`, [id, issueId, idempotencyKey, projectId, modelFingerprint, name, viewpointType, displayOrder, screenshotUrl, visualStateJson, visualStateDigest, req.user!.userId]);
      await client.query(`INSERT INTO lens_issue_viewpoint_revisions(id,issue_viewpoint_id,revision_number,action,name,display_order,is_primary,lifecycle_status,model_fingerprint,screenshot_url,visual_state_json,visual_state_digest,actor_user_id,reason) VALUES($1,$2,1,'captured',$3,$4,false,'active',$5,$6,$7,$8,$9,$10)`, [`${id}-r1`, id, name, displayOrder, modelFingerprint, screenshotUrl, visualStateJson, visualStateDigest, req.user!.userId, reason]);
      await client.query(`INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,'lens_issue_viewpoint_added','lens_viewpoint',$5,$6)`, [projectId, req.user!.userId, req.user!.fullName, req.user!.companyName, issueId, JSON.stringify({ issueViewpointId: id, name, viewpointType, displayOrder, reason, modelFingerprint, visualStateDigest })]);
      await client.query("COMMIT");
      res.status(201).json({ success: true, created: true, replayed: false, viewpoint: { id, issueId, projectId, modelFingerprint, name, viewpointType, displayOrder, isPrimary: false, lifecycleStatus: "active", screenshotUrl, visualStateDigest } });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      if (error instanceof LensNextLocalUploadError) { res.status(error.status).json({ error: error.code, message: error.message }); return; }
      throw error;
    } finally { client.release(); }
  },
);

router.patch("/projects/:projectId/clash-reports/lens-next/issues/:viewpointId/viewpoints/:issueViewpointId",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const issueId = Number(req.params.viewpointId);
    const issueViewpointId = String(req.params.issueViewpointId ?? "").trim();
    const action = String(req.body?.action ?? "").trim();
    const reason = String(req.body?.reason ?? "").trim();
    const name = String(req.body?.name ?? "").trim();
    const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map((value: unknown) => String(value)) : [];
    if (req.body?.contractVersion !== "lens-issue-viewpoints.v1" || !Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(issueId) || issueId <= 0 || !issueViewpointId || !["rename", "reorder", "make_primary", "archive"].includes(action) || reason.length < 5 || reason.length > 500) {
      res.status(400).json({ error: "lens_issue_viewpoint_update_invalid" }); return;
    }
    if (action === "rename" && (name.length < 1 || name.length > 120)) { res.status(422).json({ error: "lens_issue_viewpoint_name_invalid" }); return; }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const rowsResult = await client.query(`SELECT * FROM lens_issue_viewpoints WHERE issue_id=$1 AND project_id=$2 ORDER BY display_order,id FOR UPDATE`, [issueId, projectId]);
      const rows = rowsResult.rows;
      const target = rows.find(row => row.id === issueViewpointId);
      if (!target) { await client.query("ROLLBACK"); res.status(404).json({ error: "lens_issue_viewpoint_not_found" }); return; }
      if (target.lifecycle_status !== "active" && action !== "rename") { await client.query("ROLLBACK"); res.status(409).json({ error: "lens_issue_viewpoint_not_active" }); return; }
      let affected = [target];
      if (action === "rename") await client.query(`UPDATE lens_issue_viewpoints SET name=$1,renamed_at=now(),updated_at=now() WHERE id=$2`, [name, issueViewpointId]);
      if (action === "make_primary") {
        await client.query(`UPDATE lens_issue_viewpoints SET is_primary=false,updated_at=now() WHERE issue_id=$1 AND is_primary=true`, [issueId]);
        await client.query(`UPDATE lens_issue_viewpoints SET is_primary=true,updated_at=now() WHERE id=$1`, [issueViewpointId]);
      }
      if (action === "archive") {
        const active = rows.filter(row => row.lifecycle_status === "active");
        if (active.length <= 1 || target.is_primary) { await client.query("ROLLBACK"); res.status(409).json({ error: target.is_primary ? "lens_issue_viewpoint_primary_archive_forbidden" : "lens_issue_viewpoint_last_archive_forbidden" }); return; }
        await client.query(`UPDATE lens_issue_viewpoints SET lifecycle_status='archived',archived_at=now(),updated_at=now() WHERE id=$1`, [issueViewpointId]);
      }
      if (action === "reorder") {
        const activeIds = rows.filter(row => row.lifecycle_status === "active").map(row => String(row.id)).sort();
        if (orderedIds.length !== activeIds.length || [...orderedIds].sort().some((id, index) => id !== activeIds[index])) { await client.query("ROLLBACK"); res.status(422).json({ error: "lens_issue_viewpoint_order_invalid" }); return; }
        affected = orderedIds.map((id: string) => rows.find(row => row.id === id)!);
        for (let index = 0; index < orderedIds.length; index += 1) await client.query(`UPDATE lens_issue_viewpoints SET display_order=$1,updated_at=now() WHERE id=$2`, [index, orderedIds[index]]);
      }
      for (const row of affected) {
        const currentResult = await client.query(`SELECT * FROM lens_issue_viewpoints WHERE id=$1`, [row.id]);
        const current = currentResult.rows[0];
        const revisionResult = await client.query(`SELECT COALESCE(MAX(revision_number),0)+1 AS next_revision FROM lens_issue_viewpoint_revisions WHERE issue_viewpoint_id=$1`, [row.id]);
        const revision = Number(revisionResult.rows[0].next_revision);
        await client.query(`INSERT INTO lens_issue_viewpoint_revisions(id,issue_viewpoint_id,revision_number,action,name,display_order,is_primary,lifecycle_status,model_fingerprint,navisworks_guid,screenshot_url,visual_state_json,visual_state_digest,actor_user_id,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [`${row.id}-r${revision}`, row.id, revision, action === "make_primary" ? "made_primary" : action === "archive" ? "archived" : action === "rename" ? "renamed" : "reordered", current.name, current.display_order, current.is_primary, current.lifecycle_status, current.model_fingerprint, current.navisworks_guid, current.screenshot_url, current.visual_state_json, current.visual_state_digest, req.user!.userId, reason]);
      }
      await client.query(`INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,'lens_viewpoint',$6,$7)`, [projectId, req.user!.userId, req.user!.fullName, req.user!.companyName, `lens_issue_viewpoint_${action}`, issueId, JSON.stringify({ issueViewpointId, orderedIds: action === "reorder" ? orderedIds : undefined, name: action === "rename" ? name : undefined, reason })]);
      await client.query("COMMIT");
      res.json({ success: true, contractVersion: "lens-issue-viewpoints.v1", action });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    } finally { client.release(); }
  },
);

router.get("/projects/:projectId/clash-reports/lens-next/issues/:viewpointId/viewpoints/:issueViewpointId/visual-state",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId), issueId = Number(req.params.viewpointId), issueViewpointId = String(req.params.issueViewpointId ?? "");
    const result = await pool.query(`SELECT visual_state_json,visual_state_digest,model_fingerprint FROM lens_issue_viewpoints WHERE id=$1 AND issue_id=$2 AND project_id=$3`, [issueViewpointId, issueId, projectId]);
    const row = result.rows[0];
    if (!row?.visual_state_json || !row?.visual_state_digest) { res.status(404).json({ error: "lens_issue_viewpoint_visual_state_not_found" }); return; }
    res.json({ success: true, visualStateJson: row.visual_state_json, visualStateDigest: row.visual_state_digest, modelFingerprint: row.model_fingerprint });
  },
);

router.get("/projects/:projectId/clash-reports/lens-next/issues/:viewpointId/viewpoints/:issueViewpointId/history",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId), issueId = Number(req.params.viewpointId), issueViewpointId = String(req.params.issueViewpointId ?? "");
    const ownership = await pool.query(`SELECT id FROM lens_issue_viewpoints WHERE id=$1 AND issue_id=$2 AND project_id=$3`, [issueViewpointId, issueId, projectId]);
    if (!ownership.rowCount) { res.status(404).json({ error: "lens_issue_viewpoint_not_found" }); return; }
    const history = await pool.query(`SELECT id,revision_number,action,name,display_order,is_primary,lifecycle_status,actor_user_id,reason,occurred_at FROM lens_issue_viewpoint_revisions WHERE issue_viewpoint_id=$1 ORDER BY revision_number DESC`, [issueViewpointId]);
    res.json({ success: true, contractVersion: "lens-issue-viewpoint-history.v1", issueViewpointId, revisions: history.rows });
  },
);

router.post("/projects/:projectId/clash-reports/lens-viewpoints/:viewpointId/visual-state",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const serverId = Number(req.params.viewpointId);
    const identity = req.body?.identity;
    const visualStateJson = typeof req.body?.visualStateJson === "string" ? req.body.visualStateJson.trim() : "";
    const visualStateDigest = typeof req.body?.visualStateDigest === "string" ? req.body.visualStateDigest.trim().toLowerCase() : "";
    const confirmationReason = typeof req.body?.confirmationReason === "string" ? req.body.confirmationReason.trim() : "";
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(serverId) || serverId <= 0) {
      res.status(400).json({ error: "visual_state_identity_invalid" }); return;
    }
    if (!visualStateJson || Buffer.byteLength(visualStateJson, "utf8") > 4 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(visualStateDigest)) {
      res.status(422).json({ error: "visual_state_invalid", message: "A bounded visual-state package and SHA-256 digest are required." }); return;
    }
    if (confirmationReason.length < 3 || confirmationReason.length > 500) {
      res.status(422).json({ error: "migration_reason_invalid", message: "A bounded historical migration reason is required." }); return;
    }
    const [row] = await db.select().from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId))).limit(1);
    if (!row) { res.status(404).json({ error: "lens_viewpoint_not_found" }); return; }
    if (!identity || Number(identity.serverId) !== row.id || Number(identity.projectId) !== row.projectId || String(identity.viewpointId) !== row.viewpointId || String(identity.lifecycleStatus) !== row.lifecycleStatus || Number(identity.revisionNumber) !== row.revisionNumber) {
      res.status(409).json({ error: "visual_state_identity_mismatch" }); return;
    }
    try {
      validatePersistedLensNextVisualState(visualStateJson, visualStateDigest, {
        projectId: row.projectId, serverId: row.id, viewpointId: row.viewpointId,
        lifecycleStatus: row.lifecycleStatus, revisionNumber: row.revisionNumber,
      });
    } catch (error) {
      if (error instanceof LensNextLocalUploadError) {
        res.status(error.status).json({ error: error.code, message: error.message, digestDiagnostics: error.digestDiagnostics }); return;
      }
      throw error;
    }
    const outcome = await db.transaction(async tx => {
      const [updated] = await tx.update(lensViewpointsTable)
        .set({ visualStateJson, visualStateDigest, updatedAt: new Date() })
        .where(and(
          eq(lensViewpointsTable.id, row.id),
          eq(lensViewpointsTable.projectId, row.projectId),
          isNull(lensViewpointsTable.visualStateJson),
          isNull(lensViewpointsTable.visualStateDigest),
        ))
        .returning({ id: lensViewpointsTable.id });
      if (updated) {
        await tx.insert(lensViewpointEventsTable).values({
          projectId: row.projectId,
          viewpointId: row.id,
          eventType: "legacy_visual_state_migrated",
          changedById: req.user?.userId ?? null,
        });
        return { migrated: true, replayed: false };
      }
      const [current] = await tx.select({ visualStateJson: lensViewpointsTable.visualStateJson, visualStateDigest: lensViewpointsTable.visualStateDigest })
        .from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, row.id), eq(lensViewpointsTable.projectId, row.projectId)))
        .limit(1);
      if (current?.visualStateDigest === visualStateDigest && current.visualStateJson === visualStateJson)
        return { migrated: false, replayed: true };
      return { migrated: false, replayed: false };
    });
    if (!outcome.migrated && !outcome.replayed) {
      res.status(409).json({ error: "visual_state_already_present", message: "This BIMLog record already has a different visual package; historical migration was refused." }); return;
    }
    res.status(outcome.migrated ? 201 : 200).json({ success: true, serverId: row.id, visualStateDigest, replayed: outcome.replayed });
  }
);

router.get("/projects/:projectId/clash-reports/lens-viewpoints/:viewpointId/visual-state",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const serverId = Number(req.params.viewpointId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(serverId) || serverId <= 0) {
      res.status(400).json({ error: "visual_state_identity_invalid" }); return;
    }
    const [row] = await db.select().from(lensViewpointsTable).where(and(eq(lensViewpointsTable.id, serverId), eq(lensViewpointsTable.projectId, projectId))).limit(1);
    if (!row) { res.status(404).json({ error: "lens_viewpoint_not_found" }); return; }
    if (!row.visualStateJson || !row.visualStateDigest) { res.status(404).json({ error: "visual_state_not_available" }); return; }
    const activeModelFingerprint = String(req.query.modelFingerprint ?? "").trim().toLowerCase();
    let identityReboundFromCapturePlaceholder = false;
    let previousVisualStateDigest: string | null = null;
    try {
      validatePersistedLensNextVisualState(row.visualStateJson, row.visualStateDigest, {
        projectId: row.projectId, serverId: row.id, viewpointId: row.viewpointId,
        lifecycleStatus: row.lifecycleStatus, revisionNumber: row.revisionNumber,
      });
    } catch (error) {
      if (error instanceof LensNextLocalUploadError) {
        if (error.code === "navigation_identity_mismatch") {
          try {
            const captured = lensNextNavigationIdentity(row.visualStateJson);
            let sameAuthoritativeLineage = captured.serverId === row.id;
            if (!sameAuthoritativeLineage && Number.isSafeInteger(captured.serverId) && captured.serverId > 0) {
              const lineageRows = await db.select({ id: lensViewpointsTable.id, supersedesId: lensViewpointsTable.supersedesId })
                .from(lensViewpointsTable).where(eq(lensViewpointsTable.projectId, projectId));
              sameAuthoritativeLineage = sameLensNextAuthoritativeLineage(lineageRows, captured.serverId, row.id);
            }
            const rebound = rebindLegacyNavigationServerIdentity(row.visualStateJson, row.visualStateDigest, {
              projectId: row.projectId, serverId: row.id, viewpointId: row.viewpointId,
              lifecycleStatus: row.lifecycleStatus, revisionNumber: row.revisionNumber,
            }, { modelFingerprint: activeModelFingerprint, sameAuthoritativeLineage });
            previousVisualStateDigest = row.visualStateDigest;
            row.visualStateJson = rebound.json;
            row.visualStateDigest = rebound.digest;
            identityReboundFromCapturePlaceholder = true;
          } catch (rebindError) {
            if (rebindError instanceof LensNextLocalUploadError) { res.status(rebindError.status).json({ error: rebindError.code, message: rebindError.message, digestDiagnostics: rebindError.digestDiagnostics }); return; }
            throw rebindError;
          }
        } else {
        res.status(error.status).json({ error: error.code, message: error.message, digestDiagnostics: error.digestDiagnostics }); return;
        }
      }
      else throw error;
    }
    res.json({
      success: true,
      identity: { projectId: row.projectId, serverId: row.id, viewpointId: row.viewpointId, lifecycleStatus: row.lifecycleStatus, revisionNumber: row.revisionNumber },
      visualStateJson: row.visualStateJson,
      visualStateDigest: row.visualStateDigest,
      identityReboundFromCapturePlaceholder,
      previousVisualStateDigest,
    });
  }
);

router.get("/projects/:projectId/clash-reports/lens-viewpoints/export-excel",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const trade = String(req.query.trade ?? "all");
    const floor = String(req.query.floor ?? "all");
    const reportType = String(req.query.reportType ?? "all");
    const status = String(req.query.status ?? "open");
    const lifecycleScope = String(req.query.lifecycleScope ?? "active");
    try {
      const [project] = await db.select({ name: projectsTable.name, code: projectsTable.code })
        .from(projectsTable)
        .where(eq(projectsTable.id, projectId));
      const projectRows = await db.select().from(lensViewpointsTable)
        .where(eq(lensViewpointsTable.projectId, projectId))
        .orderBy(desc(lensViewpointsTable.capturedAt));
      const scope = await lensReportScope(req, projectRows);
      const rows = scope.rows;
      const codeOf = (row: { trade: string | null; tradeFloorSeq: number | null; displayId: string | null; viewpointId: string }): string => {
        if (row.displayId) return row.displayId;
        if (row.tradeFloorSeq != null) {
          const abbr = ((row.trade || "").length > 2 ? (row.trade || "").slice(0, 2) : (row.trade || "")).toUpperCase() || "??";
          return `${abbr}-${String(row.tradeFloorSeq).padStart(3, "0")}`;
        }
        return row.displayId || row.viewpointId || "";
      };
      const stateLabel = (value: string | null): string => {
        const state = value || "active";
        if (state === "active") return "Current";
        if (state === "superseded") return "Superseded";
        if (state === "voided") return "Voided";
        return state;
      };
      const statusLabel = (value: string | null): string => {
        if (value === "follow_up") return "Follow Up";
        if (value === "waiting_design") return "Waiting Design";
        if (value === "approved") return "Approved";
        if (value === "resolved") return "Resolved";
        return "Open";
      };
      const filtered = rows
        .filter(v => trade === "all" || v.trade === trade)
        .filter(v => floor === "all" || v.floor === floor)
        .filter(v => reportType === "all" || v.reportType === reportType)
        .filter(v => status === "all" || v.status === status)
        .filter(v => lifecycleScope === "all" || (v.lifecycleStatus ?? "active") === "active");
      const issueViewpointRows = filtered.length ? await pool.query(`SELECT issue_id,name,is_primary,lifecycle_status,display_order FROM lens_issue_viewpoints WHERE issue_id = ANY($1::int[]) ORDER BY issue_id,display_order,id`, [filtered.map(row => row.id)]) : { rows: [] as any[] };
      const issueViewpointsByIssue = new Map<number, string[]>();
      for (const row of issueViewpointRows.rows) {
        const list = issueViewpointsByIssue.get(Number(row.issue_id)) ?? [];
        list.push(`${row.name}${row.is_primary ? " [Primary]" : ""}${row.lifecycle_status === "archived" ? " [Archived]" : ""}`);
        issueViewpointsByIssue.set(Number(row.issue_id), list);
      }
      const header = ["Date", "Code", "Viewpoint ID", "Floor", "Trade", "Responsible Company", "Report Type", "Priority", "State", "Revision", "Note", "Open Items", "Status", "Issue Viewpoints"];
      const appBaseUrl = getAppUrl().replace(/\/+$/, "");
      const exportRows = filtered.map(v => ({
        date: v.capturedAt ? new Date(v.capturedAt) : null,
        code: codeOf(v),
        viewpointId: v.viewpointId,
        viewpointLink: `${appBaseUrl}/projects/${projectId}/clash-reports?view=lens&viewpoint=${v.id}`,
        floor: v.floor || "",
        trade: v.trade || "",
        responsibleCompany: v.responsibleCompany || "",
        reportType: v.reportType || "",
        priority: v.priority ? `P${v.priority}` : "",
        state: stateLabel(v.lifecycleStatus),
        revision: (v.revisionNumber ?? 1) > 1 ? `Rev ${v.revisionNumber}` : "",
        note: v.note || "",
        openItems: v.openItems || "",
        status: statusLabel(v.status),
        issueViewpoints: (issueViewpointsByIssue.get(v.id) ?? []).join(" | "),
      }));
      const worksheet = XLSX.utils.aoa_to_sheet([
        ["BIMLog by IgniteSmart"],
        [`Project: ${project?.name ?? `Project ${projectId}`} (${project?.code ?? projectId})`],
        [`Exported: ${new Date().toISOString()}`],
        [`Rows: ${filtered.length}`],
        [`Access scope: ${scope.label}`],
        [],
        header,
        ...exportRows.map(v => [
          v.date,
          v.code,
          v.viewpointId,
          v.floor,
          v.trade,
          v.responsibleCompany,
          v.reportType,
          v.priority,
          v.state,
          v.revision,
          v.note,
          v.openItems,
          v.status,
          v.issueViewpoints,
        ]),
      ]);
      worksheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: header.length - 1 } }];
      worksheet["!cols"] = header.map((_, i) => ({ wch: i === 10 || i === 13 ? 44 : i === 2 || i === 5 ? 26 : 16 }));
      worksheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 6, c: 0 }, e: { r: Math.max(6, filtered.length + 6), c: header.length - 1 } }) };
      worksheet["!freeze"] = { xSplit: 0, ySplit: 7 };
      exportRows.forEach((row, index) => {
        const dateCell = worksheet[XLSX.utils.encode_cell({ r: index + 7, c: 0 })];
        if (dateCell) dateCell.z = "yyyy-mm-dd";
        const viewpointCell = worksheet[XLSX.utils.encode_cell({ r: index + 7, c: 2 })];
        if (viewpointCell) viewpointCell.l = { Target: row.viewpointLink, Tooltip: "Open this source viewpoint in BIMLog" };
      });

      const dataStartRow = 8;
      const dataEndRow = Math.max(dataStartRow, dataStartRow + exportRows.length - 1);
      const summary = XLSX.utils.aoa_to_sheet([
        ["BIMLog Lens Export Summary"],
        [`Project`, `${project?.name ?? `Project ${projectId}`} (${project?.code ?? projectId})`],
        [`Generated`, new Date().toISOString()],
        ["Access scope", scope.label],
        ["Default/report filters", `Trade=${trade}; Floor=${floor}; Report Type=${reportType}; Status=${status}; State=${lifecycleScope}`],
        [],
        ["Metric", "Value"],
        ["Total rows", { f: `COUNTA('Lens Viewpoints'!B${dataStartRow}:B${dataEndRow})` }],
        ["Current rows", { f: `COUNTIF('Lens Viewpoints'!I${dataStartRow}:I${dataEndRow},"Current")` }],
        ["Superseded rows", { f: `COUNTIF('Lens Viewpoints'!I${dataStartRow}:I${dataEndRow},"Superseded")` }],
        ["Voided rows", { f: `COUNTIF('Lens Viewpoints'!I${dataStartRow}:I${dataEndRow},"Voided")` }],
        ["Open status", { f: `COUNTIF('Lens Viewpoints'!M${dataStartRow}:M${dataEndRow},"Open")` }],
        ["Resolved status", { f: `COUNTIF('Lens Viewpoints'!M${dataStartRow}:M${dataEndRow},"Resolved")` }],
        ["P1 Critical", { f: `COUNTIF('Lens Viewpoints'!H${dataStartRow}:H${dataEndRow},"P1")` }],
        ["P2 High", { f: `COUNTIF('Lens Viewpoints'!H${dataStartRow}:H${dataEndRow},"P2")` }],
        ["P3 Medium", { f: `COUNTIF('Lens Viewpoints'!H${dataStartRow}:H${dataEndRow},"P3")` }],
      ]);
      summary["!cols"] = [{ wch: 28 }, { wch: 32 }];
      const summaryValues = [exportRows.length,
        ...["Current", "Superseded", "Voided"].map(state => exportRows.filter(row => row.state === state).length),
        ...["Open", "Resolved"].map(status => exportRows.filter(row => row.status === status).length),
        ...["P1", "P2", "P3"].map(priority => exportRows.filter(row => row.priority === priority).length)];
      summaryValues.forEach((value, index) => {
        const cell = summary[`B${index + 8}`];
        if (cell) { cell.t = "n"; cell.v = value; }
      });

      const rubenRows: Array<Array<string | Date | null>> = [];
      const rubenSheetRows: Array<{ level?: number }> = [];
      const pushRubenRow = (row: Array<string | Date | null>, level?: number) => {
        rubenRows.push(row);
        rubenSheetRows.push(level == null ? {} : { level });
      };
      pushRubenRow(["BIMLog Lens Open-Item Report"]);
      pushRubenRow(["Project", `${project?.name ?? `Project ${projectId}`} (${project?.code ?? projectId})`]);
      pushRubenRow(["Access Scope", scope.label]);
      pushRubenRow(["Status", status === "all" ? "All statuses" : statusLabel(status)]);
      pushRubenRow([]);
      pushRubenRow(["Responsible Company / Person", "Report Type", "Floor", "Code", "Revision", "Open Item", "Note", "Viewpoint ID"]);
      const normalized = (value: string, fallback: string) => (value && value.trim()) || fallback;
      const rubenSorted = [...exportRows].sort((a, b) => [
        normalized(a.responsibleCompany, "Unassigned").localeCompare(normalized(b.responsibleCompany, "Unassigned")),
        normalized(a.reportType, "Unassigned").localeCompare(normalized(b.reportType, "Unassigned")),
        normalized(a.floor, "Unassigned").localeCompare(normalized(b.floor, "Unassigned")),
        normalized(a.code, "").localeCompare(normalized(b.code, "")),
        normalized(a.revision, "Rev 1").localeCompare(normalized(b.revision, "Rev 1")),
        normalized(a.openItems, "").localeCompare(normalized(b.openItems, "")),
      ].find(n => n !== 0) ?? 0);
      let lastResponsibleCompany = "";
      let lastReportType = "";
      let lastFloor = "";
      let lastCode = "";
      let lastRevision = "";
      for (const row of rubenSorted) {
        const rowResponsibleCompany = normalized(row.responsibleCompany, "Unassigned");
        const rowReportType = normalized(row.reportType, "Unassigned");
        const rowFloor = normalized(row.floor, "Unassigned");
        if (rowResponsibleCompany !== lastResponsibleCompany) {
          pushRubenRow([rowResponsibleCompany, "", "", "", "", "", "", ""], 0);
          lastResponsibleCompany = rowResponsibleCompany;
          lastReportType = "";
          lastFloor = "";
          lastCode = "";
          lastRevision = "";
        }
        if (rowReportType !== lastReportType) {
          pushRubenRow(["", rowReportType, "", "", "", "", "", ""], 1);
          lastReportType = rowReportType;
          lastFloor = "";
          lastCode = "";
          lastRevision = "";
        }
        if (rowFloor !== lastFloor) {
          pushRubenRow(["", "", rowFloor, "", "", "", "", ""], 2);
          lastFloor = rowFloor;
          lastCode = "";
          lastRevision = "";
        }
        if (row.code !== lastCode) {
          pushRubenRow(["", "", "", row.code, "", "", "", ""], 3);
          lastCode = row.code;
          lastRevision = "";
        }
        const revision = row.revision || "Rev 1";
        if (revision !== lastRevision) {
          pushRubenRow(["", "", "", "", revision, "", "", ""], 4);
          lastRevision = revision;
        }
        pushRubenRow(["", "", "", "", "", row.openItems || "No open-item text recorded", row.note, row.viewpointId], 5);
      }
      const rubenReport = XLSX.utils.aoa_to_sheet(rubenRows);
      rubenReport["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }];
      rubenReport["!cols"] = [{ wch: 32 }, { wch: 24 }, { wch: 18 }, { wch: 16 }, { wch: 12 }, { wch: 42 }, { wch: 52 }, { wch: 26 }];
      rubenReport["!rows"] = rubenSheetRows;
      rubenReport["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 5, c: 0 }, e: { r: Math.max(5, rubenRows.length - 1), c: 7 } }) };
      rubenReport["!freeze"] = { xSplit: 0, ySplit: 6 };

      const cleanGroup = (value: string, fallback: string) => (value && value.trim()) || fallback;
      const buildSummarySheet = (title: string, groupLabel: string, groupOf: (row: typeof exportRows[number]) => string) => {
        const grouped = new Map<string, typeof exportRows>();
        for (const row of exportRows) {
          const key = cleanGroup(groupOf(row), "Unassigned");
          const list = grouped.get(key) ?? [];
          list.push(row);
          grouped.set(key, list);
        }
        const table = Array.from(grouped.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([key, list]) => [
            key,
            list.length,
            list.filter(r => r.state === "Current").length,
            list.filter(r => r.state === "Superseded").length,
            list.filter(r => r.state === "Voided").length,
            list.filter(r => r.status === "Open").length,
            list.filter(r => r.status === "Follow Up").length,
            list.filter(r => r.status === "Waiting Design").length,
            list.filter(r => r.status === "Approved").length,
            list.filter(r => r.status === "Resolved").length,
            list.filter(r => r.priority === "P1").length,
            list.filter(r => r.priority === "P2").length,
            list.filter(r => r.priority === "P3").length,
            list.filter(r => r.priority === "P4").length,
            list.filter(r => r.priority === "P5").length,
          ]);
        const sheet = XLSX.utils.aoa_to_sheet([
          [title],
          [`Project: ${project?.name ?? `Project ${projectId}`} (${project?.code ?? projectId})`],
          [`Filters: Trade=${trade}; Floor=${floor}; Report Type=${reportType}; Status=${status}; State=${lifecycleScope}; Access=${scope.label}`],
          [],
          [groupLabel, "Total", "Current", "Superseded", "Voided", "Open", "Follow Up", "Waiting Design", "Approved", "Resolved", "P1", "P2", "P3", "P4", "P5"],
          ...table,
        ]);
        sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 14 } }];
        sheet["!cols"] = [{ wch: 28 }, ...Array(14).fill({ wch: 13 })];
        sheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 4, c: 0 }, e: { r: Math.max(4, table.length + 4), c: 14 } }) };
        sheet["!freeze"] = { xSplit: 0, ySplit: 5 };
        return sheet;
      };

      const floorTradeKeys = Array.from(new Set(exportRows.map(r => cleanGroup(r.trade, "Unassigned")))).sort();
      const floorRows = Array.from(new Set(exportRows.map(r => cleanGroup(r.floor, "Unassigned"))))
        .sort()
        .map(floorName => [
          floorName,
          ...floorTradeKeys.map(tradeName => exportRows.filter(r => cleanGroup(r.floor, "Unassigned") === floorName && cleanGroup(r.trade, "Unassigned") === tradeName).length),
          exportRows.filter(r => cleanGroup(r.floor, "Unassigned") === floorName).length,
        ]);
      const matrixSheet = XLSX.utils.aoa_to_sheet([
        ["Open Items Matrix"],
        [`Project: ${project?.name ?? `Project ${projectId}`} (${project?.code ?? projectId})`],
        [`Filters: Trade=${trade}; Floor=${floor}; Report Type=${reportType}; Status=${status}; State=${lifecycleScope}; Access=${scope.label}`],
        [],
        ["Floor", ...floorTradeKeys, "Total"],
        ...floorRows,
      ]);
      const matrixEndColumn = Math.max(1, floorTradeKeys.length + 1);
      matrixSheet["!merges"] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: matrixEndColumn } },
        { s: { r: 2, c: 0 }, e: { r: 2, c: matrixEndColumn } },
      ];
      matrixSheet["!cols"] = [{ wch: 22 }, ...floorTradeKeys.map(() => ({ wch: 16 })), { wch: 12 }];
      matrixSheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 4, c: 0 }, e: { r: Math.max(4, floorRows.length + 4), c: floorTradeKeys.length + 1 } }) };
      matrixSheet["!freeze"] = { xSplit: 1, ySplit: 5 };

      const levelSummary = buildSummarySheet("Summary by Building Level", "Building Level", row => row.floor);
      const tradeSummary = buildSummarySheet("Summary by Trade", "Trade", row => row.trade);
      const companySummary = buildSummarySheet("Summary by Responsible Company", "Responsible Company", row => row.responsibleCompany);
      const statusSummary = buildSummarySheet("Summary by Review Status", "Review Status", row => row.status);
      const applyReportPresentation = (
        sheet: XLSX.WorkSheet,
        headerRow: number,
        titleEndColumn: number,
      ) => {
        const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
        sheet["!views"] = [{ showGridLines: false }];
        sheet["!merges"] = [
          ...(sheet["!merges"] ?? []),
          ...((sheet["!merges"] ?? []).some(merge => merge.s.r === 0)
            ? []
            : [{ s: { r: 0, c: 0 }, e: { r: 0, c: titleEndColumn } }]),
        ];
        sheet["!rows"] = sheet["!rows"] ?? [];
        sheet["!rows"]![0] = { ...(sheet["!rows"]![0] ?? {}), hpt: 26 };
        sheet["!rows"]![headerRow] = { ...(sheet["!rows"]![headerRow] ?? {}), hpt: 24 };
        for (let row = range.s.r; row <= range.e.r; row += 1) {
          for (let col = range.s.c; col <= range.e.c; col += 1) {
            const address = XLSX.utils.encode_cell({ r: row, c: col });
            const cell = sheet[address] ?? (sheet[address] = { t: "s", v: "" });
            const baseAlignment = {
              vertical: "center",
              wrapText: row >= headerRow,
            };
            if (row === 0) {
              cell.s = {
                font: { name: "Aptos Display", sz: 14, bold: true, color: { rgb: "FFFFFF" } },
                fill: { patternType: "solid", fgColor: { rgb: "17365D" } },
                alignment: { ...baseAlignment, horizontal: "left" },
              };
            } else if (row === headerRow) {
              cell.s = {
                font: { name: "Aptos", sz: 9, bold: true, color: { rgb: "FFFFFF" } },
                fill: { patternType: "solid", fgColor: { rgb: "244F75" } },
                alignment: { ...baseAlignment, horizontal: col === 0 ? "left" : "center" },
                border: {
                  bottom: { style: "thin", color: { rgb: "17365D" } },
                },
              };
            } else if (row > headerRow) {
              cell.s = {
                font: { name: "Aptos", sz: 9, color: { rgb: "1F2937" } },
                fill: {
                  patternType: "solid",
                  fgColor: { rgb: row % 2 === 0 ? "F3F6F9" : "FFFFFF" },
                },
                alignment: { ...baseAlignment, horizontal: col === 0 ? "left" : "center" },
                border: {
                  bottom: { style: "hair", color: { rgb: "D7DEE7" } },
                },
              };
            } else {
              cell.s = {
                font: {
                  name: "Aptos",
                  sz: row === 1 ? 10 : 9,
                  bold: row === 1,
                  color: { rgb: row === 1 ? "17365D" : "475569" },
                },
                alignment: { ...baseAlignment, horizontal: "left" },
              };
            }
          }
        }
      };
      applyReportPresentation(worksheet, 6, 12);
      applyReportPresentation(rubenReport, 5, 7);
      applyReportPresentation(summary, 6, 1);
      applyReportPresentation(levelSummary, 4, 14);
      applyReportPresentation(tradeSummary, 4, 14);
      applyReportPresentation(companySummary, 4, 14);
      applyReportPresentation(statusSummary, 4, 14);
      applyReportPresentation(matrixSheet, 4, matrixEndColumn);
      matrixSheet["!rows"]![2] = { ...(matrixSheet["!rows"]![2] ?? {}), hpt: 30 };

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Lens Viewpoints");
      XLSX.utils.book_append_sheet(workbook, rubenReport, "Custom Report");
      XLSX.utils.book_append_sheet(workbook, summary, "Report Summary");
      XLSX.utils.book_append_sheet(workbook, levelSummary, "Summary by Level");
      XLSX.utils.book_append_sheet(workbook, tradeSummary, "Summary by Trade");
      XLSX.utils.book_append_sheet(workbook, companySummary, "Summary by Company");
      XLSX.utils.book_append_sheet(workbook, statusSummary, "Summary by Status");
      XLSX.utils.book_append_sheet(workbook, matrixSheet, "Floor Trade Matrix");
      const buffer = applyLensWorkbookOoxmlStyles(
        XLSX.write(workbook, canonicalSpreadsheetWriteOptions({ type: "buffer", bookType: "xlsx" })),
      );
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="Lens-Viewpoints-Project${projectId}.xlsx"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: "lens_excel_export_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// REPAIR LENS LIFECYCLE CHAINS - if a row says superseded but no newer row
// actually points back to it, it is an orphaned historical marker and should be
// active again. This protects test-reset/re-push workflows from stale local
// Navisworks metadata incorrectly hiding current rows.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/repair-lifecycle",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const result = await db.transaction(async tx => {
        const rows = await tx.select().from(lensViewpointsTable)
          .where(eq(lensViewpointsTable.projectId, projectId)).for("update");
        const hasChild = new Set(rows.map(row => row.supersedesId).filter((id): id is number => id != null));
        const activeDisplayIds = new Set(rows.filter(row => (row.lifecycleStatus ?? "active") === "active" && row.displayId).map(row => row.displayId!));
        const candidates = rows.filter(row => row.lifecycleStatus === "superseded" && !hasChild.has(row.id));
        const candidatesByDisplay = new Map<string, number>();
        for (const row of candidates) if (row.displayId) candidatesByDisplay.set(row.displayId, (candidatesByDisplay.get(row.displayId) ?? 0) + 1);
        const repairable = candidates.filter(row => !row.displayId || (!activeDisplayIds.has(row.displayId) && candidatesByDisplay.get(row.displayId) === 1));
        if (!repairable.length) return { repaired: 0, checked: rows.length, skipped: candidates.length };
        const repaired = await tx.update(lensViewpointsTable)
          .set({ lifecycleStatus: "active", updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "superseded"), inArray(lensViewpointsTable.id, repairable.map(row => row.id))))
          .returning({ id: lensViewpointsTable.id });
        await tx.insert(activityLogTable).values(repaired.map(row => ({
          projectId, userId: req.user!.userId, userFullName: req.user!.fullName, userCompanyName: req.user!.companyName,
          actionType: "lens_lifecycle_repaired", entityType: "lens_viewpoint", entityId: row.id,
          fileNameBefore: "superseded", fileNameAfter: "active",
          details: "Restored orphaned revision marker: no successor and no competing active display identity.",
        })));
        return { repaired: repaired.length, checked: rows.length, skipped: candidates.length - repairable.length };
      });
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: "lens_lifecycle_repair_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// RESPONSIBLE COMPANY SUGGESTIONS - reusable names from the project directory
// plus prior Lens viewpoint entries. No fake contacts are created.
router.get("/projects/:projectId/clash-reports/lens-viewpoints/responsible-companies",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const [directoryRows, lensRows] = await Promise.all([
        db.select({ companyName: projectDirectoryTable.companyName, companyId: projectDirectoryTable.companyId }).from(projectDirectoryTable)
          .where(eq(projectDirectoryTable.projectId, projectId)),
        db.select({ responsibleCompany: lensViewpointsTable.responsibleCompany }).from(lensViewpointsTable)
          .where(eq(lensViewpointsTable.projectId, projectId)),
      ]);
      const ids = [...new Set(directoryRows.map((row) => row.companyId).filter((id): id is number => Number.isInteger(id)))];
      const companyRows = ids.length ? await db.select({ id: companiesTable.id, name: companiesTable.name,
        retiredIntoCompanyId: companiesTable.retiredIntoCompanyId, retiredAt: companiesTable.retiredAt }).from(companiesTable)
        .where(inArray(companiesTable.id, ids)) : [];
      const byId = new Map(companyRows.map((row) => [row.id, row]));
      const canonicalIds = [...new Set(companyRows.map((row) => row.retiredIntoCompanyId).filter((id): id is number => Number.isInteger(id)))];
      const canonicalRows = canonicalIds.length ? await db.select({ id: companiesTable.id, name: companiesTable.name,
        retiredIntoCompanyId: companiesTable.retiredIntoCompanyId, retiredAt: companiesTable.retiredAt }).from(companiesTable)
        .where(inArray(companiesTable.id, canonicalIds)) : [];
      const canonicalById = new Map(canonicalRows.map((row) => [row.id, row]));
      const candidates: CompanyDirectoryCandidate[] = companyRows.map((row) => ({
        companyId: row.id,
        canonicalCompanyId: row.retiredIntoCompanyId ?? row.id,
        companyName: row.name,
        source: row.retiredIntoCompanyId == null ? "company" : "directory_alias",
      }));
      const projectChoices = await loadProjectCompanyChoices(projectId);
      const names = new Set<string>(projectChoices.companies);
      const references: ReturnType<typeof resolveLensCompanyDirectoryReference>[] = [];
      const options: LensResponsibleCompanyOption[] = [];
      for (const row of directoryRows) {
        const v = row.companyName?.trim();
        if (!v) continue;
        const company = row.companyId == null ? null : byId.get(row.companyId);
        const canonicalId = company?.retiredIntoCompanyId ?? company?.id ?? null;
        if (canonicalId != null && !candidates.some((candidate) => candidate.companyId === canonicalId)) {
          const canonical = await db.select({ id: companiesTable.id, name: companiesTable.name,
            retiredIntoCompanyId: companiesTable.retiredIntoCompanyId }).from(companiesTable)
            .where(eq(companiesTable.id, canonicalId)).limit(1);
          if (canonical[0]) candidates.push({ companyId: canonical[0].id, canonicalCompanyId: canonical[0].id,
            companyName: canonical[0].name, source: "company" });
        }
        const resolved = resolveLensCompanyDirectoryReference({ companyId: row.companyId, companyName: v, candidates });
        const canonicalCompany = resolved.canonicalCompanyId == null ? null : canonicalById.get(resolved.canonicalCompanyId) ?? byId.get(resolved.canonicalCompanyId);
        const availability = lensResponsibleCompanyAvailability({
          directoryCompanyRetiredAt: company?.retiredAt,
          canonicalCompanyRetiredAt: canonicalCompany?.retiredAt,
          resolvesToCanonicalCompany: company?.retiredIntoCompanyId != null && canonicalCompany != null,
        });
        names.add(resolved.displayName);
        references.push(resolved);
        options.push({
          id: resolved.canonicalCompanyId,
          label: resolved.displayName,
          historicalLabel: resolved.historicalValue,
          active: availability.active,
          projectAuthorized: true,
          assignable: availability.assignable,
          source: "project_directory",
          unavailabilityReason: availability.unavailabilityReason,
        });
      }
      for (const row of lensRows) {
        const v = row.responsibleCompany?.trim();
        if (!v) continue;
        names.add(v);
        if (!options.some(option => option.label.toLocaleLowerCase("en-US") === v.toLocaleLowerCase("en-US"))) {
          options.push({ id: null, label: v, historicalLabel: v,
            ...lensSameProjectHistoricalCompanyAvailability(), source: "historical_issue" });
        }
      }
      const customTradeRows = await pool.query(
        `SELECT name FROM lens_project_trades WHERE project_id=$1 ORDER BY lower(name), id`,
        [projectId],
      );
      for (const name of projectChoices.companies) {
        if (!options.some(option => option.label.toLocaleLowerCase("en-US") === name.toLocaleLowerCase("en-US"))) {
          options.push({ id: null, label: name, historicalLabel: name, active: true, projectAuthorized: true,
            assignable: true, source: projectChoices.conventionCodes.includes(name) ? "naming_convention" : "project_member", unavailabilityReason: null });
        }
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ success: true, contractVersion: "lens-issue-catalog.v1", projectId,
        authority: lensIssueFieldAuthorities, generatedAt: new Date().toISOString(),
        companies: Array.from(names).sort((a, b) => a.localeCompare(b)),
        companyOptions: uniqueLensResponsibleCompanyOptions(options), references,
        missingValueGuidance: "A company must exist in the active BIMLog authority and be authorized for this project before it can be assigned.",
        trades: customTradeRows.rows.map((row) => String(row.name)) });
    } catch (err) {
      res.status(500).json({ error: "responsible_companies_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// Project-scoped reusable Lens trades. Creating a trade changes only the
// catalog; it never creates or edits a viewpoint. Project write authority is
// required and duplicate spelling/case variants resolve idempotently.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/trades",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    if(typeof req.body?.name!=="string"){res.status(400).json({error:"invalid_trade",message:"Trade name must be text."});return;}
    const name = String(req.body?.name ?? "").trim().replace(/\s+/g, " ");
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "invalid_trade", message: "Trade must contain 2 to 80 characters." });
      return;
    }
    if (!/^[\p{L}\p{N}][\p{L}\p{N} &/()+.,'-]*$/u.test(name)) {
      res.status(400).json({ error: "invalid_trade", message: "Trade contains unsupported characters." });
      return;
    }
    const normalized = name.toLocaleLowerCase("en-US");
    try {
      const result = await db.transaction(async tx => {
        const inserted = await tx.execute(sql`INSERT INTO lens_project_trades(project_id,name,normalized_name,created_by_id)
          VALUES(${projectId},${name},${normalized},${req.user!.userId}) ON CONFLICT(project_id,normalized_name) DO NOTHING RETURNING id,name,created_at`);
        const row = inserted.rows[0] ?? (await tx.execute(sql`SELECT id,name,created_at FROM lens_project_trades WHERE project_id=${projectId} AND normalized_name=${normalized}`)).rows[0];
        if (!row) throw new Error("Saved trade could not be reopened");
        if (inserted.rows.length) await tx.insert(activityLogTable).values({ projectId, userId: req.user!.userId,
          userFullName: req.user!.fullName, userCompanyName: req.user!.companyName,
          actionType: "lens_trade_added", entityType: "lens_trade", entityId: Number(row.id),
          details: `Reusable Lens trade added: ${row.name}` });
        return { trade: {id:Number(row.id),name:String(row.name),created_at:row.created_at},created:inserted.rows.length>0 };
      });
      res.status(201).json({ success: true, projectId, ...result });
    } catch (err) {
      res.status(500).json({ error: "lens_trade_create_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// BATCH FLOOR CORRECTION - fix selected Lens viewpoint floor values without
// changing lifecycle state, revision, trade, or sequence numbers. Literal route
// must be registered before /lens-viewpoints/:id.
router.patch("/projects/:projectId/clash-reports/lens-viewpoints/batch-floor",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    if (!Array.isArray(req.body?.ids) || req.body.ids.some((id: unknown) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
      res.status(400).json({ error: "invalid_ids", message: "Every selected viewpoint must have a valid numeric ID." });
      return;
    }
    const ids: number[] = Array.isArray(req.body?.ids)
      ? Array.from(new Set(req.body.ids.map((x: unknown) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0)))
      : [];
    const floor = req.body?.floor != null ? String(req.body.floor).trim() : "";
    const reason = req.body?.reason != null ? String(req.body.reason).trim() : "";
    if (ids.length === 0) {
      res.status(400).json({ error: "invalid_ids", message: "Select at least one Lens viewpoint to correct." });
      return;
    }
    if (!floor) {
      res.status(400).json({ error: "invalid_floor", message: "New floor is required." });
      return;
    }
    if (!reason) {
      res.status(400).json({ error: "reason_required", message: "A reason is required for batch floor corrections." });
      return;
    }
    try {
      const result = await db.transaction(async (tx) => {
        const allProjectRows = await tx.select().from(lensViewpointsTable)
          .where(eq(lensViewpointsTable.projectId, projectId));
        const byId = new Map(allProjectRows.map(v => [v.id, v]));
        const childrenByParent = new Map<number, number[]>();
        const idsByGroup = new Map<string, number[]>();
        for (const row of allProjectRows) {
          if (row.supersedesId == null) continue;
          const list = childrenByParent.get(row.supersedesId) ?? [];
          list.push(row.id);
          childrenByParent.set(row.supersedesId, list);
        }
        for (const row of allProjectRows) {
          if (!row.issueGroupId) continue;
          const list = idsByGroup.get(row.issueGroupId) ?? [];
          list.push(row.id);
          idsByGroup.set(row.issueGroupId, list);
        }

        if (ids.some(id => !byId.has(id))) throw new Error("selection_not_in_project");
        const selectedExisting = ids.filter(id => byId.has(id));
        const expandedIds = new Set<number>();
        const addChain = (startId: number) => {
          let rootId = startId;
          const seenBack = new Set<number>();
          for (let guard = 0; guard < 200; guard++) {
            const row = byId.get(rootId);
            if (!row || row.supersedesId == null || seenBack.has(rootId)) break;
            seenBack.add(rootId);
            rootId = row.supersedesId;
          }

          const stack = [rootId];
          const seenForward = new Set<number>();
          while (stack.length > 0) {
            const id = stack.pop()!;
            if (seenForward.has(id)) continue;
            seenForward.add(id);
            if (!byId.has(id)) continue;
            expandedIds.add(id);
            for (const childId of childrenByParent.get(id) ?? []) stack.push(childId);
          }
        };
        for (const id of selectedExisting) {
          const selectedRow = byId.get(id);
          if (selectedRow?.issueGroupId) {
            for (const groupId of idsByGroup.get(selectedRow.issueGroupId) ?? []) addChain(groupId);
          } else {
            addChain(id);
          }
        }

        const existing = Array.from(expandedIds).map(id => byId.get(id)!).filter(Boolean);
        const changed = existing.filter(v => (v.floor ?? "") !== floor);
        if (changed.length === 0) return { selected: selectedExisting.length, matched: existing.length, expanded: existing.length, updated: 0 };
        const changedIds = changed.map(v => v.id);
        const updated = await tx.update(lensViewpointsTable)
          .set({ floor, updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.projectId, projectId), inArray(lensViewpointsTable.id, changedIds)))
          .returning({ id: lensViewpointsTable.id });
        await tx.insert(activityLogTable).values(changed.map(v => ({
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName,
          userCompanyName: req.user!.companyName,
          actionType: "floor_corrected",
          entityType: "lens_viewpoint",
          entityId: v.id,
          fileNameBefore: v.floor ?? null,
          fileNameAfter: floor,
          details: reason,
        })));
        return { selected: selectedExisting.length, matched: existing.length, expanded: existing.length, updated: updated.length };
      });
      if (result.matched === 0) {
        res.status(404).json({ error: "not_found", message: "No selected Lens viewpoints were found in this project." });
        return;
      }
      res.json({ success: true, ...result, floor });
    } catch (err) {
      if (err instanceof Error && err.message === "selection_not_in_project") {
        res.status(404).json({ error: "selection_not_in_project", message: "One or more selected viewpoints are unavailable in this project. Reload the selection; no floors were changed." });
        return;
      }
      res.status(500).json({ error: "lens_batch_floor_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// BATCH RESPONSIBLE COMPANY - stores the company responsible for the selected
// Lens viewpoint chains and groups. This affects platform tables/reports and is
// pulled into Navisworks metadata through Pull from Platform.
router.patch("/projects/:projectId/clash-reports/lens-viewpoints/batch-responsible-company",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    if (!Array.isArray(req.body?.ids) || req.body.ids.some((id: unknown) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
      res.status(400).json({ error: "invalid_ids", message: "Every selected viewpoint must have a valid numeric ID." });
      return;
    }
    const ids: number[] = Array.isArray(req.body?.ids)
      ? Array.from(new Set(req.body.ids.map((x: unknown) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0)))
      : [];
    const responsibleCompany = req.body?.responsibleCompany != null ? String(req.body.responsibleCompany).trim() : "";
    const reason = req.body?.reason != null ? String(req.body.reason).trim() : "";
    if (ids.length === 0) {
      res.status(400).json({ error: "invalid_ids", message: "Select at least one Lens viewpoint to update." });
      return;
    }
    if (!responsibleCompany) {
      res.status(400).json({ error: "invalid_responsible_company", message: "Responsible Company is required." });
      return;
    }
    if (!reason) {
      res.status(400).json({ error: "reason_required", message: "A reason is required for responsible company changes." });
      return;
    }
    try {
      const result = await db.transaction(async (tx) => {
        const allProjectRows = await tx.select().from(lensViewpointsTable)
          .where(eq(lensViewpointsTable.projectId, projectId));
        const byId = new Map(allProjectRows.map(v => [v.id, v]));
        const childrenByParent = new Map<number, number[]>();
        const idsByGroup = new Map<string, number[]>();
        for (const row of allProjectRows) {
          if (row.supersedesId == null) continue;
          const list = childrenByParent.get(row.supersedesId) ?? [];
          list.push(row.id);
          childrenByParent.set(row.supersedesId, list);
        }
        for (const row of allProjectRows) {
          if (!row.issueGroupId) continue;
          const list = idsByGroup.get(row.issueGroupId) ?? [];
          list.push(row.id);
          idsByGroup.set(row.issueGroupId, list);
        }

        if (ids.some(id => !byId.has(id))) throw new Error("selection_not_in_project");
        const selectedExisting = ids.filter(id => byId.has(id));
        const expandedIds = new Set<number>();
        const addChain = (startId: number) => {
          let rootId = startId;
          const seenBack = new Set<number>();
          for (let guard = 0; guard < 200; guard++) {
            const row = byId.get(rootId);
            if (!row || row.supersedesId == null || seenBack.has(rootId)) break;
            seenBack.add(rootId);
            rootId = row.supersedesId;
          }

          const stack = [rootId];
          const seenForward = new Set<number>();
          while (stack.length > 0) {
            const id = stack.pop()!;
            if (seenForward.has(id)) continue;
            seenForward.add(id);
            if (!byId.has(id)) continue;
            expandedIds.add(id);
            for (const childId of childrenByParent.get(id) ?? []) stack.push(childId);
          }
        };
        for (const id of selectedExisting) {
          const selectedRow = byId.get(id);
          if (selectedRow?.issueGroupId) {
            for (const groupId of idsByGroup.get(selectedRow.issueGroupId) ?? []) addChain(groupId);
          } else {
            addChain(id);
          }
        }

        const existing = Array.from(expandedIds).map(id => byId.get(id)!).filter(Boolean);
        const changed = existing.filter(v => (v.responsibleCompany ?? "") !== responsibleCompany);
        if (changed.length === 0) return { selected: selectedExisting.length, matched: existing.length, expanded: existing.length, updated: 0 };
        const changedIds = changed.map(v => v.id);
        const updated = await tx.update(lensViewpointsTable)
          .set({ responsibleCompany, updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.projectId, projectId), inArray(lensViewpointsTable.id, changedIds)))
          .returning({ id: lensViewpointsTable.id });
        await tx.insert(activityLogTable).values(changed.map(v => ({
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName,
          userCompanyName: req.user!.companyName,
          actionType: "responsible_company_corrected",
          entityType: "lens_viewpoint",
          entityId: v.id,
          fileNameBefore: v.responsibleCompany ?? null,
          fileNameAfter: responsibleCompany,
          details: reason,
        })));
        return { selected: selectedExisting.length, matched: existing.length, expanded: existing.length, updated: updated.length };
      });
      if (result.matched === 0) {
        res.status(404).json({ error: "not_found", message: "No selected Lens viewpoints were found in this project." });
        return;
      }
      res.json({ success: true, ...result, responsibleCompany });
    } catch (err) {
      if (err instanceof Error && err.message === "selection_not_in_project") {
        res.status(404).json({ error: "selection_not_in_project", message: "One or more selected viewpoints are unavailable in this project. Reload the selection; no companies were changed." });
        return;
      }
      res.status(500).json({ error: "lens_batch_responsible_company_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// PATCH lens viewpoint status. Registered BEFORE the "/:reportId" routes so the
// literal "lens-viewpoints" segment is not captured by the :reportId param.
router.post("/projects/:projectId/clash-reports/lens-next/issues/:id/publish",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    try {
      const request = parseLensNextPublishRequest(req.body, projectId, id);
      if (request.action.type === "assignment" && request.action.responsibleCompany) {
        const choices = await loadProjectCompanyChoices(projectId);
        try {
          request.action.responsibleCompany = assertCatalogLabel(request.action.responsibleCompany, choices.companies, "responsibleCompany");
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("LENS_ISSUE_CATALOG_VALUE_FORBIDDEN")) {
            throw new LensNextPublishError(422, "LENS_NEXT_ASSIGNMENT_FORBIDDEN", "That responsible company is not authorized for this project. Refresh the governed catalog and try again.");
          }
          throw error;
        }
      }
      const [currentUser] = await db.select({ isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
      const roleMeta = req.memberRole ? await getConfigOptionMeta("member_role", req.memberRole) : null;
      const response = await publishLensNextAction(pool, {
        userId: req.user!.userId,
        fullName: req.user!.fullName,
        companyName: req.user!.companyName,
        isSuperAdmin: Boolean(currentUser?.isSuperAdmin),
        role: req.memberRole ?? null,
        permission: currentUser?.isSuperAdmin ? "admin" : roleMeta?.permission ?? null,
      }, request);
      res.status(response.replayed ? 200 : 201).json(response);
    } catch (error) {
      if (error instanceof LensNextPublishError) {
        res.status(error.status).json({ error: error.code, message: error.message, current: error.current ?? null });
        return;
      }
      const correlationId = randomUUID();
      logLensImportInternal("lens-next-publish", correlationId, error);
      res.status(500).json({ error: "LENS_NEXT_PUBLISH_FAILED", message: "The issue publication could not be committed.", correlationId });
    }
  },
);

// A contractor response is evidence, not closure. It atomically advances the
// active Issue to under_review and leaves the coordinator as the only actor who
// can decide the next workflow state or reassignment.
router.post("/projects/:projectId/clash-reports/lens-next/issues/:id/responses",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId), issueId = Number(req.params.id);
    let draft;
    try {
      if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(issueId) || issueId <= 0)
        throw new LensIssueResponseError("LENS_ISSUE_RESPONSE_INVALID", "The project and issue identity are invalid.", 400);
      draft = parseLensIssueResponseDraft(req.body);
      if (draft.recommendedCompany) {
        const choices = await loadProjectCompanyChoices(projectId);
        try {
          draft = Object.freeze({ ...draft, recommendedCompany: assertCatalogLabel(draft.recommendedCompany, choices.companies, "recommendedCompany") });
        } catch {
          throw new LensIssueResponseError("LENS_ISSUE_RESPONSE_COMPANY_FORBIDDEN", "The recommended company is not authorized for this project.", 422);
        }
      }
      const fingerprint = createHash("sha256").update(lensIssueResponseFingerprint(draft)).digest("hex");
      const [currentUser] = await db.select({ isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
      const roleMeta = req.memberRole ? await getConfigOptionMeta("member_role", req.memberRole) : null;
      const elevated = Boolean(currentUser?.isSuperAdmin) || roleMeta?.permission === "admin";
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const replay = (await client.query(`SELECT * FROM lens_issue_responses WHERE project_id=$1 AND issue_id=$2 AND client_request_id=$3 FOR UPDATE`, [projectId, issueId, draft.clientRequestId])).rows[0];
        if (replay) {
          if (replay.request_fingerprint !== fingerprint) {
            await client.query("ROLLBACK");
            res.status(409).json({ error: "LENS_ISSUE_RESPONSE_RETRY_CONFLICT", message: "That request ID was already used for a different response." }); return;
          }
          await client.query("COMMIT");
          res.json({ success: true, replayed: true, response: { id: replay.id, issueId, outcome: replay.outcome, response: replay.response, recommendedCompany: replay.recommended_company, reviewStatus: replay.review_status, resultingMutationVersion: replay.resulting_mutation_version, createdAt: replay.created_at }, issue: { serverId: issueId, status: LENS_ISSUE_RESPONSE_NEXT_STATUS, mutationVersion: replay.resulting_mutation_version } });
          return;
        }
        const before = (await client.query(`SELECT * FROM lens_viewpoints WHERE id=$1 AND project_id=$2 FOR UPDATE`, [issueId, projectId])).rows[0];
        if (!before) throw new LensIssueResponseError("LENS_ISSUE_NOT_FOUND", "The Lens issue was not found in this project.", 404);
        assertLensIssueCanReceiveResponse({ lifecycleStatus: before.lifecycle_status, status: before.status, responsibleCompany: before.responsible_company, actorCompany: req.user!.companyName, elevated });
        if (Number(before.mutation_version) !== draft.mutationVersion)
          throw new LensIssueResponseError("LENS_ISSUE_VERSION_CONFLICT", "The issue changed after the response began. Reload and review the current issue.", 409);
        const resultingMutationVersion = draft.mutationVersion + 1;
        const updated = (await client.query(`UPDATE lens_viewpoints SET status=$1,mutation_version=$2,updated_at=now() WHERE id=$3 AND project_id=$4 AND mutation_version=$5 AND lifecycle_status='active' RETURNING id`, [LENS_ISSUE_RESPONSE_NEXT_STATUS, resultingMutationVersion, issueId, projectId, draft.mutationVersion])).rows[0];
        if (!updated) throw new LensIssueResponseError("LENS_ISSUE_VERSION_CONFLICT", "The issue changed while the response was being saved.", 409);
        const saved = (await client.query(`INSERT INTO lens_issue_responses(project_id,issue_id,client_request_id,request_fingerprint,issue_mutation_version,resulting_mutation_version,outcome,response,recommended_company,review_status,actor_user_id,actor_company_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_review',$10,$11) RETURNING *`, [projectId, issueId, draft.clientRequestId, fingerprint, draft.mutationVersion, resultingMutationVersion, draft.outcome, draft.response, draft.recommendedCompany, req.user!.userId, req.user!.companyName])).rows[0];
        await client.query(`INSERT INTO lens_viewpoint_events(project_id,viewpoint_id,event_type,from_status,to_status,changed_by_id) VALUES($1,$2,'contractor_response_submitted',$3,$4,$5)`, [projectId, issueId, before.status, LENS_ISSUE_RESPONSE_NEXT_STATUS, req.user!.userId]);
        await client.query(`INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,file_name_before,file_name_after,details) VALUES($1,$2,$3,$4,'lens_issue_response_submitted','lens_issue',$5,$6,$7,$8)`, [projectId, req.user!.userId, req.user!.fullName, req.user!.companyName, issueId, String(before.status), LENS_ISSUE_RESPONSE_NEXT_STATUS, JSON.stringify({ responseId: saved.id, outcome: draft.outcome, recommendedCompany: draft.recommendedCompany, reviewStatus: "pending_review", sourceApplication: "Lens Next" })]);
        await client.query("COMMIT");
        res.status(201).json({ success: true, replayed: false, response: { id: saved.id, issueId, outcome: saved.outcome, response: saved.response, recommendedCompany: saved.recommended_company, reviewStatus: saved.review_status, resultingMutationVersion, createdAt: saved.created_at }, issue: { serverId: issueId, status: LENS_ISSUE_RESPONSE_NEXT_STATUS, mutationVersion: resultingMutationVersion } });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    } catch (error) {
      if (error instanceof LensIssueResponseError) {
        res.status(error.status).json({ error: error.code, message: error.message }); return;
      }
      const correlationId = randomUUID();
      logLensImportInternal("lens-issue-response", correlationId, error);
      res.status(500).json({ error: "LENS_ISSUE_RESPONSE_FAILED", message: "The response could not be committed.", correlationId });
    }
  },
);

router.post("/projects/:projectId/clash-reports/lens-next/issues/:id/responses/review",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId), issueId = Number(req.params.id);
    try {
      if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(issueId) || issueId <= 0)
        throw new LensIssueResponseError("LENS_ISSUE_REVIEW_INVALID", "The project and issue identity are invalid.", 400);
      let draft = parseLensIssueReviewDraft(req.body);
      const [currentUser] = await db.select({ isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
      const roleMeta = req.memberRole ? await getConfigOptionMeta("member_role", req.memberRole) : null;
      if (!currentUser?.isSuperAdmin && roleMeta?.permission !== "admin")
        throw new LensIssueResponseError("LENS_ISSUE_REVIEW_FORBIDDEN", "Only a project coordinator or administrator may decide a contractor response.", 403);
      if (draft.responsibleCompany) {
        const choices = await loadProjectCompanyChoices(projectId);
        try { draft = Object.freeze({ ...draft, responsibleCompany: assertCatalogLabel(draft.responsibleCompany, choices.companies, "responsibleCompany") }); }
        catch { throw new LensIssueResponseError("LENS_ISSUE_REVIEW_COMPANY_FORBIDDEN", "The selected company is not authorized for this project.", 422); }
      }
      const outcome = lensIssueReviewOutcome(draft.decision);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const responseRow = (await client.query(`SELECT * FROM lens_issue_responses WHERE id=$1 AND project_id=$2 AND issue_id=$3 FOR UPDATE`, [draft.responseId, projectId, issueId])).rows[0];
        if (!responseRow) throw new LensIssueResponseError("LENS_ISSUE_RESPONSE_NOT_FOUND", "The response was not found in this project.", 404);
        if (responseRow.review_status !== "pending_review") throw new LensIssueResponseError("LENS_ISSUE_RESPONSE_ALREADY_REVIEWED", "This response already has a coordinator decision.", 409);
        const issue = (await client.query(`SELECT * FROM lens_viewpoints WHERE id=$1 AND project_id=$2 FOR UPDATE`, [issueId, projectId])).rows[0];
        if (!issue) throw new LensIssueResponseError("LENS_ISSUE_NOT_FOUND", "The Lens issue was not found in this project.", 404);
        if (issue.lifecycle_status !== "active" || issue.status !== LENS_ISSUE_RESPONSE_NEXT_STATUS)
          throw new LensIssueResponseError("LENS_ISSUE_REVIEW_STATE_CONFLICT", "The issue is no longer awaiting coordinator review.", 409);
        if (Number(issue.mutation_version) !== draft.mutationVersion)
          throw new LensIssueResponseError("LENS_ISSUE_VERSION_CONFLICT", "The issue changed after review began. Reload the current issue.", 409);
        const resultingMutationVersion = draft.mutationVersion + 1;
        const responsibleCompany = draft.decision === "reassign" ? draft.responsibleCompany : issue.responsible_company;
        const updated = (await client.query(`UPDATE lens_viewpoints SET status=$1,responsible_company=$2,mutation_version=$3,updated_at=now() WHERE id=$4 AND project_id=$5 AND mutation_version=$6 AND status='under_review' AND lifecycle_status='active' RETURNING *`, [outcome.issueStatus, responsibleCompany, resultingMutationVersion, issueId, projectId, draft.mutationVersion])).rows[0];
        if (!updated) throw new LensIssueResponseError("LENS_ISSUE_VERSION_CONFLICT", "The issue changed while the decision was being saved.", 409);
        await client.query(`UPDATE lens_issue_responses SET review_status=$1,reviewer_user_id=$2,review_decision=$3,review_reason=$4,reviewed_at=now() WHERE id=$5 AND project_id=$6 AND issue_id=$7 AND review_status='pending_review'`, [outcome.reviewStatus, req.user!.userId, draft.decision, draft.reason, draft.responseId, projectId, issueId]);
        await client.query(`INSERT INTO lens_viewpoint_events(project_id,viewpoint_id,event_type,from_status,to_status,changed_by_id) VALUES($1,$2,'coordinator_response_reviewed',$3,$4,$5)`, [projectId, issueId, issue.status, outcome.issueStatus, req.user!.userId]);
        await client.query(`INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,file_name_before,file_name_after,details) VALUES($1,$2,$3,$4,'lens_issue_response_reviewed','lens_issue',$5,$6,$7,$8)`, [projectId, req.user!.userId, req.user!.fullName, req.user!.companyName, issueId, issue.status, outcome.issueStatus, JSON.stringify({ responseId: draft.responseId, decision: draft.decision, reason: draft.reason, responsibleCompanyBefore: issue.responsible_company, responsibleCompanyAfter: responsibleCompany, sourceApplication: "Lens Next" })]);
        await client.query("COMMIT");
        res.json({ success: true, response: { id: draft.responseId, reviewStatus: outcome.reviewStatus, decision: draft.decision, reviewedAt: new Date().toISOString() }, issue: { serverId: issueId, status: outcome.issueStatus, responsibleCompany, mutationVersion: resultingMutationVersion } });
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    } catch (error) {
      if (error instanceof LensIssueResponseError) { res.status(error.status).json({ error: error.code, message: error.message }); return; }
      const correlationId = randomUUID(); logLensImportInternal("lens-issue-response-review", correlationId, error);
      res.status(500).json({ error: "LENS_ISSUE_REVIEW_FAILED", message: "The coordinator decision could not be committed.", correlationId });
    }
  },
);

router.patch("/projects/:projectId/clash-reports/lens-viewpoints/:id",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    const { status } = req.body ?? {};
    const VALID = ["open", "follow_up", "waiting_design", "approved", "resolved"];
    if (!status || !VALID.includes(status)) {
      res.status(400).json({ error: "invalid_status", message: `status must be one of: ${VALID.join(", ")}` });
      return;
    }
    try {
      const [existing] = await db.select({ status: lensViewpointsTable.status })
        .from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      const [updated] = await db.update(lensViewpointsTable)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      // Log a status_changed event whenever the status actually changes, so
      // Round 2/3 (health score, timeline, velocity) have real history.
      if (existing && existing.status !== updated.status) {
        try {
          await db.insert(lensViewpointEventsTable).values({
            projectId,
            viewpointId: id,
            eventType: "status_changed",
            fromStatus: existing.status,
            toStatus: updated.status,
            changedById: req.user?.userId ?? null,
          });
        } catch (evErr) {
          console.error("[lens-event] failed to log status change:", evErr);
        }
      }
      res.json({ success: true, viewpoint: { id: updated.id, status: updated.status, updatedAt: updated.updatedAt } });
    } catch (err) {
      res.status(500).json({ error: "lens_update_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// Governed Issue edit. This updates the current Issue state in place while the
// immutable activity ledger records the complete before/after change. Camera
// evidence and viewpoint revision/history are intentionally untouched.
router.patch("/projects/:projectId/clash-reports/lens-next/issues/:id/fields",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId), id = Number(req.params.id);
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const allowedKeys = new Set(["contractVersion", "mutationVersion", "reason", "fields"]);
    if (body.contractVersion !== "lens-issue-edit.v1" || Object.keys(body).some(key => !allowedKeys.has(key))) {
      res.status(400).json({ error: "lens_issue_edit_invalid", message: "The governed Issue edit contract is invalid." }); return;
    }
    const fields = body.fields && typeof body.fields === "object" && !Array.isArray(body.fields) ? body.fields as Record<string, unknown> : null;
    const fieldKeys = new Set(["trade", "floor", "responsibleCompany", "reportType", "priority", "status", "instruction", "openItems"]);
    if (!fields || Object.keys(fields).some(key => !fieldKeys.has(key))) {
      res.status(400).json({ error: "lens_issue_fields_invalid", message: "Issue fields contain an unsupported value." }); return;
    }
    const mutationVersion = Number(body.mutationVersion), priority = Number(fields.priority);
    const reason = String(body.reason ?? "").trim();
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(id) || id <= 0
      || !Number.isSafeInteger(mutationVersion) || mutationVersion <= 0 || reason.length < 5 || reason.length > 1000
      || !Number.isInteger(priority) || priority < 1 || priority > 5) {
      res.status(400).json({ error: "lens_issue_edit_invalid", message: "Version, priority, and an audit reason of at least 5 characters are required." }); return;
    }
    try {
      const trade = normalizeGovernedLabel(fields.trade, "trade", 80);
      const floor = normalizeGovernedLabel(fields.floor, "floor", 120);
      const reportType = assertCatalogLabel(normalizeGovernedLabel(fields.reportType, "reportType", 40), LENS_ISSUE_REPORT_TYPES, "reportType");
      const status = normalizeGovernedLabel(fields.status, "status", 32);
      const instruction = normalizeGovernedLabel(fields.instruction, "instruction", 4000);
      const openItems = String(fields.openItems ?? "").trim().slice(0, 4000);
      const responsibleRequested = String(fields.responsibleCompany ?? "").trim();
      const [companyChoices, tradeRows, levelRows] = await Promise.all([
        loadProjectCompanyChoices(projectId),
        pool.query(`SELECT name FROM lens_project_trades WHERE project_id=$1`, [projectId]),
        pool.query(`SELECT nf.allowed_values FROM naming_conventions nc JOIN naming_fields nf ON nf.convention_id=nc.id WHERE nc.project_id=$1 AND lower(nf.label)='level' LIMIT 1`, [projectId]),
      ]);
      const tradeChoices = [...LENS_ISSUE_BASE_TRADES, ...tradeRows.rows.map(row => String(row.name))];
      const floorChoices = Array.isArray(levelRows.rows[0]?.allowed_values) ? levelRows.rows[0].allowed_values.map(String) : [];
      const governedTrade = assertCatalogLabel(trade, tradeChoices, "trade");
      const governedFloor = assertCatalogLabel(floor, floorChoices, "floor");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query(`SELECT * FROM lens_viewpoints WHERE id=$1 AND project_id=$2 FOR UPDATE`, [id, projectId]);
        const before = found.rows[0];
        if (!before) { await client.query("ROLLBACK"); res.status(404).json({ error: "not_found", message: "Lens Issue not found." }); return; }
        if (before.lifecycle_status !== "active") { await client.query("ROLLBACK"); res.status(409).json({ error: "not_active", message: "Only the active Issue revision can be edited." }); return; }
        if (Number(before.mutation_version) !== mutationVersion) { await client.query("ROLLBACK"); res.status(409).json({ error: "lens_issue_version_conflict", message: "The Issue changed after editing began.", currentMutationVersion: Number(before.mutation_version) }); return; }
        assertLensIssueStatusTransition(String(before.status), status);
        const unchangedHistoricalCompany = responsibleRequested && String(before.responsible_company ?? "").localeCompare(responsibleRequested, "en-US", { sensitivity: "base" }) === 0;
        const responsibleCompany = responsibleRequested ? (unchangedHistoricalCompany ? String(before.responsible_company) : assertCatalogLabel(responsibleRequested, companyChoices.companies, "responsibleCompany")) : null;
        const updated = (await client.query(`UPDATE lens_viewpoints SET trade=$1,floor=$2,responsible_company=$3,report_type=$4,priority=$5,status=$6,note=$7,open_items=$8,mutation_version=mutation_version+1,updated_at=now() WHERE id=$9 AND project_id=$10 AND mutation_version=$11 RETURNING *`,
          [governedTrade, governedFloor, responsibleCompany, reportType, priority, status, instruction, openItems || null, id, projectId, mutationVersion])).rows[0];
        if (!updated) throw new Error("LENS_ISSUE_VERSION_CONFLICT");
        const beforeFields = { trade: before.trade, floor: before.floor, responsibleCompany: before.responsible_company, reportType: before.report_type, priority: before.priority, status: before.status, instruction: before.note, openItems: before.open_items };
        const afterFields = { trade: updated.trade, floor: updated.floor, responsibleCompany: updated.responsible_company, reportType: updated.report_type, priority: updated.priority, status: updated.status, instruction: updated.note, openItems: updated.open_items };
        await client.query(`INSERT INTO activity_log(project_id,user_id,user_full_name,user_company_name,action_type,entity_type,entity_id,file_name_before,file_name_after,details) VALUES($1,$2,$3,$4,'lens_issue_fields_updated','lens_issue',$5,$6,$7,$8)`,
          [projectId, req.user!.userId, req.user!.fullName, req.user!.companyName, id, JSON.stringify(beforeFields), JSON.stringify(afterFields), JSON.stringify({ reason, sourceApplication: "Lens Next", issueId: id, projectId })]);
        if (before.status !== updated.status) await client.query(`INSERT INTO lens_viewpoint_events(project_id,viewpoint_id,event_type,from_status,to_status,changed_by_id) VALUES($1,$2,'status_changed',$3,$4,$5)`, [projectId, id, before.status, updated.status, req.user!.userId]);
        await client.query("COMMIT");
        res.json({ success: true, contractVersion: "lens-issue-edit.v1", issue: { serverId: id, mutationVersion: Number(updated.mutation_version), fields: afterFields }, audit: { reason, sourceApplication: "Lens Next" } });
      } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("LENS_ISSUE_STATUS_TRANSITION_INVALID")) { res.status(409).json({ error: "invalid_status_transition", message: "That status transition is not permitted." }); return; }
      if (message.startsWith("LENS_ISSUE_CATALOG_VALUE_FORBIDDEN")) { res.status(422).json({ error: "catalog_value_forbidden", message: "A governed field value is not authorized for this project. Refresh catalogs and try again." }); return; }
      if (message.startsWith("LENS_ISSUE_FIELD_INVALID")) { res.status(400).json({ error: "lens_issue_field_invalid", message: "A required Issue field is invalid." }); return; }
      if (message === "LENS_ISSUE_VERSION_CONFLICT") { res.status(409).json({ error: "lens_issue_version_conflict", message: "The Issue changed after editing began." }); return; }
      res.status(500).json({ error: "lens_issue_edit_failed", message: "The governed Issue edit did not commit." });
    }
  }
);

// -- Lifecycle actions (Part 6): Edit / Reassign / Void ----------------------
// All mutate viewpoint state, so they require write permission (authMiddleware +
// requirePermission("admin","write")) like the other write routes - membership
// alone is not enough. Registered BEFORE the "/:reportId" routes so the literal
// "lens-viewpoints" segment is not captured by the :reportId param.

// EDIT - supersede the OLD row and create a NEW active revision with the updated
// note. Every other field (trade, floor, reportType, priority, openItems,
// displayId, viewpointId, navisworksGuid, issueGroupId, and the Trade+Floor
// sequence) is copied unchanged, so the display code stays identical and only the
// revision_number advances. Mirrors the Reassign transactional pattern.
router.patch("/projects/:projectId/clash-reports/lens-viewpoints/:id/edit",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    const { note, reason } = req.body ?? {};
    if (note == null || String(note).trim() === "") {
      res.status(400).json({ error: "invalid_note", message: "note is required" });
      return;
    }
    const newNote = String(note);
    try {
      const [old] = await db.select().from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      if (!old) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      if (old.lifecycleStatus !== "active") {
        res.status(409).json({ error: "not_active", message: `Cannot edit a ${old.lifecycleStatus} viewpoint` });
        return;
      }
      // All-or-nothing: superseding the old row, inserting the new revision, and
      // logging the change must commit together. Supersede FIRST so the partial
      // unique index frees the (project, viewpoint_id) / (project, guid) slot for
      // the new active row. Guard on lifecycle_status='active' so a concurrent
      // double-submit cannot supersede the same row twice (rowCount 0 -> abort).
      const result = await db.transaction(async (tx) => {
        const sup = await tx.update(lensViewpointsTable)
          .set({ lifecycleStatus: "superseded", updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.id, old.id), eq(lensViewpointsTable.lifecycleStatus, "active")))
          .returning({ id: lensViewpointsTable.id });
        if (sup.length === 0) {
          throw new ReassignConflict();
        }
        const [created] = await tx.insert(lensViewpointsTable).values({
          projectId,
          viewpointId: old.viewpointId,
          navisworksGuid: old.navisworksGuid,
          displayId: old.displayId,
          note: newNote,
          trade: old.trade,
          responsibleCompany: old.responsibleCompany,
          reportType: old.reportType,
          priority: old.priority,
          floor: old.floor,
          openItems: old.openItems,
          capturedAt: old.capturedAt,
          status: old.status,
          screenshotUrl: old.screenshotUrl,
          issueGroupId: old.issueGroupId,
          tradeFloorSeq: old.tradeFloorSeq,
          tradeFloorSeqCorrection: old.tradeFloorSeqCorrection,
          lifecycleStatus: "active",
          supersedesId: old.id,
          revisionNumber: old.revisionNumber + 1,
          syncedAt: new Date(),
        }).returning();
        await retainLensRevisionVisualPackage(tx,old,created);
        await tx.insert(activityLogTable).values({
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName,
          userCompanyName: req.user!.companyName,
          actionType: "edit",
          entityType: "lens_viewpoint",
          entityId: old.id,
          fileNameBefore: old.note ?? null,
          fileNameAfter: newNote,
          details: reason != null && String(reason).trim() !== "" ? String(reason) : null,
        });
        return created;
      });
      res.json({ success: true, supersededId: old.id, viewpoint: result });
    } catch (err) {
      if (err instanceof ReassignConflict) {
        res.status(409).json({ error: "not_active", message: err.message });
        return;
      }
      res.status(500).json({ error: "lens_edit_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// REASSIGN - supersede the OLD row and create a NEW active row under a new trade,
// with a real atomic Trade+Floor sequence and inherited issue_group_id.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/:id/reassign",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    const { trade, reason } = req.body ?? {};
    if (trade == null || String(trade).trim() === "") {
      res.status(400).json({ error: "invalid_trade", message: "target trade is required" });
      return;
    }
    const newTrade = String(trade);
    try {
      const [old] = await db.select().from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      if (!old) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      if (old.lifecycleStatus !== "active") {
        res.status(409).json({ error: "not_active", message: `Cannot reassign a ${old.lifecycleStatus} viewpoint` });
        return;
      }
      // All-or-nothing: counter increment, supersede of the old row, creation of
      // the new active row, and the activity log entry must commit together or not
      // at all - otherwise a mid-sequence failure could leave the old row
      // superseded with no replacement, or burn a sequence number.
      const result = await db.transaction(async (tx) => {
        // The atomic counter for (project, NEW trade, floor) is the real authority.
        const { seq, correction } = await assignTradeFloorSeq(projectId, newTrade, old.floor, null, tx);
        // Supersede the old row FIRST so the partial unique index frees the
        // (project, viewpoint_id) / (project, guid) slot for the new active row.
        // Guard on lifecycle_status='active' so a concurrent double-submit cannot
        // supersede the same row twice (rowCount 0 -> abort).
        const sup = await tx.update(lensViewpointsTable)
          .set({ lifecycleStatus: "superseded", updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.id, old.id), eq(lensViewpointsTable.lifecycleStatus, "active")))
          .returning({ id: lensViewpointsTable.id });
        if (sup.length === 0) {
          throw new ReassignConflict();
        }
        const [created] = await tx.insert(lensViewpointsTable).values({
          projectId,
          viewpointId: old.viewpointId,
          navisworksGuid: old.navisworksGuid,
          displayId: old.displayId,
          note: old.note,
          trade: newTrade,
          responsibleCompany: old.responsibleCompany,
          reportType: old.reportType,
          priority: old.priority,
          floor: old.floor,
          openItems: old.openItems,
          capturedAt: old.capturedAt,
          status: old.status,
          screenshotUrl: old.screenshotUrl,
          issueGroupId: old.issueGroupId,
          tradeFloorSeq: seq,
          tradeFloorSeqCorrection: correction,
          lifecycleStatus: "active",
          supersedesId: old.id,
          revisionNumber: old.revisionNumber + 1,
          syncedAt: new Date(),
        }).returning();
        await retainLensRevisionVisualPackage(tx,old,created);
        await tx.insert(activityLogTable).values({
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName,
          userCompanyName: req.user!.companyName,
          actionType: "reassign",
          entityType: "lens_viewpoint",
          entityId: old.id,
          fileNameBefore: old.trade ?? null,
          fileNameAfter: newTrade,
          details: reason != null && String(reason).trim() !== "" ? String(reason) : null,
        });
        return created;
      });
      res.json({ success: true, supersededId: old.id, viewpoint: result });
    } catch (err) {
      if (err instanceof ReassignConflict) {
        res.status(409).json({ error: "not_active", message: err.message });
        return;
      }
      res.status(500).json({ error: "lens_reassign_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// VOID - mark the row voided. No new row created; it stays visible everywhere.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/:id/void",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    const { reason } = req.body ?? {};
    try {
      const [existing] = await db.select().from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      if (!existing) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      // Active-only guard, mirroring Edit/Reassign. Voiding a superseded row would
      // silently leave the real active head of the chain untouched (e.g. a queued
      // plugin void firing on an id the platform already reassigned); voiding an
      // already-voided row would duplicate the activity_log entry. Reject both.
      if (existing.lifecycleStatus !== "active") {
        res.status(409).json({ error: "not_active", message: `Cannot void a ${existing.lifecycleStatus} viewpoint` });
        return;
      }
      const updated = await db.transaction(async (tx) => {
        // Guard the UPDATE on active too, so a concurrent supersede/void that lands
        // between the SELECT above and here cannot double-void (rowCount 0 -> abort).
        const [row] = await tx.update(lensViewpointsTable)
          .set({ lifecycleStatus: "voided", updatedAt: new Date() })
          .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.lifecycleStatus, "active")))
          .returning();
        if (!row) {
          throw new ReassignConflict();
        }
        await tx.insert(activityLogTable).values({
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName,
          userCompanyName: req.user!.companyName,
          actionType: "voided",
          entityType: "lens_viewpoint",
          entityId: id,
          details: reason != null && String(reason).trim() !== "" ? String(reason) : null,
        });
        return row;
      });
      res.json({ success: true, viewpoint: updated });
    } catch (err) {
      if (err instanceof ReassignConflict) {
        res.status(409).json({ error: "not_active", message: "Cannot void a viewpoint that is no longer active" });
        return;
      }
      res.status(500).json({ error: "lens_void_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// HISTORY - full revision chain for a viewpoint. Walks supersedes_id backward from
// the given row to the original, then attaches the activity_log events (edit /
// reassign / voided) keyed by each row id in the chain. Read-only; any project
// member may view. Registered BEFORE the "/:reportId" routes.
router.get("/projects/:projectId/clash-reports/lens-viewpoints/:id/history",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    try {
      const [start] = await db.select().from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      if (!start) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      // Walk backward through supersedes_id. Cap the loop to defend against any
      // accidental cycle in the self-reference chain.
      const chain: typeof start[] = [start];
      let cursor = start;
      for (let guard = 0; guard < 200 && cursor.supersedesId != null; guard++) {
        const [prev] = await db.select().from(lensViewpointsTable)
          .where(and(eq(lensViewpointsTable.id, cursor.supersedesId), eq(lensViewpointsTable.projectId, projectId)));
        if (!prev) break;
        chain.push(prev);
        cursor = prev;
      }
      const chainIds = chain.map(c => c.id);
      const events = await db.select().from(activityLogTable)
        .where(and(
          eq(activityLogTable.projectId, projectId),
          eq(activityLogTable.entityType, "lens_viewpoint"),
          inArray(activityLogTable.entityId, chainIds),
        ))
        .orderBy(desc(activityLogTable.createdAt));
      const publishEvents = await pool.query(`SELECT r.id,r.action_type,r.viewpoint_id,r.before_snapshot,r.after_snapshot,r.reason,r.comment,r.created_at,r.actor_user_id,u.full_name,c.name company_name FROM lens_next_publish_receipts r JOIN users u ON u.id=r.actor_user_id JOIN companies c ON c.id=u.company_id WHERE r.project_id=$1 AND r.viewpoint_id = ANY($2::int[]) ORDER BY r.created_at DESC,r.id DESC`, [projectId, chainIds]);
      const responses = await pool.query(`SELECT r.id,r.issue_id,r.outcome,r.response,r.recommended_company,r.review_status,r.actor_user_id,r.actor_company_name,r.reviewer_user_id,r.review_decision,r.review_reason,r.reviewed_at,r.created_at,u.full_name actor_full_name FROM lens_issue_responses r JOIN users u ON u.id=r.actor_user_id WHERE r.project_id=$1 AND r.issue_id = ANY($2::int[]) ORDER BY r.created_at DESC,r.id DESC`, [projectId, chainIds]);
      res.json({
        success: true,
        // Newest revision first.
        chain: chain.map(c => ({
          id: c.id,
          revisionNumber: c.revisionNumber,
          note: c.note,
          trade: c.trade,
          floor: c.floor,
          lifecycleStatus: c.lifecycleStatus,
          supersedesId: c.supersedesId,
          updatedAt: c.updatedAt,
          createdAt: c.createdAt,
        })),
        responses: responses.rows.map(row => ({
          id: Number(row.id), issueId: Number(row.issue_id), outcome: row.outcome, response: row.response,
          recommendedCompany: row.recommended_company, reviewStatus: row.review_status,
          actorUserId: Number(row.actor_user_id), actorFullName: row.actor_full_name, actorCompanyName: row.actor_company_name,
          reviewerUserId: row.reviewer_user_id == null ? null : Number(row.reviewer_user_id), reviewDecision: row.review_decision,
          reviewReason: row.review_reason, reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at,
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        })),
        events: [...publishEvents.rows.map(e => ({
          id: Number(e.id),
          actionType: `lens_next_${e.action_type}_published`,
          entityId: e.viewpoint_id,
          fileNameBefore: JSON.stringify(e.before_snapshot),
          fileNameAfter: JSON.stringify(e.after_snapshot),
          details: e.comment ? `${e.reason}\n${e.comment}` : e.reason,
          userFullName: e.full_name,
          userCompanyName: e.company_name,
          createdAt: e.created_at instanceof Date ? e.created_at.toISOString() : e.created_at,
        })), ...events.map(e => ({
          id: e.id,
          actionType: e.actionType,
          entityId: e.entityId,
          fileNameBefore: e.fileNameBefore,
          fileNameAfter: e.fileNameAfter,
          details: e.details,
          userFullName: e.userFullName,
          userCompanyName: e.userCompanyName,
          createdAt: e.createdAt instanceof Date ? e.createdAt.toISOString() : e.createdAt,
        }))].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))),
      });
    } catch (err) {
      res.status(500).json({ error: "lens_history_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// RESOLVE ACTIVE HEAD - given any row id in a supersede chain (typically an old,
// now-superseded id an external client still holds), walk supersedes_id FORWARD to
// the current tip of the same physical viewpoint. Lets a plugin re-target a queued
// action that would otherwise retry forever against a superseded id. Registered
// BEFORE the "/:reportId" routes so "lens-viewpoints" is not captured by :reportId.
router.get("/projects/:projectId/clash-reports/lens-viewpoints/:id/active",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const id = Number(req.params.id);
    try {
      const [start] = await db.select().from(lensViewpointsTable)
        .where(and(eq(lensViewpointsTable.id, id), eq(lensViewpointsTable.projectId, projectId)));
      if (!start) {
        res.status(404).json({ error: "not_found", message: "Lens viewpoint not found" });
        return;
      }
      // Each supersede creates exactly one child whose supersedes_id points back to
      // its parent, so the forward walk is deterministic. Cap against cycles.
      let cursor = start;
      for (let guard = 0; guard < 200; guard++) {
        const [child] = await db.select().from(lensViewpointsTable)
          .where(and(eq(lensViewpointsTable.projectId, projectId), eq(lensViewpointsTable.supersedesId, cursor.id)));
        if (!child) break;
        cursor = child;
      }
      // cursor is the chain tip - the active head unless the whole chain was
      // voided/deleted. Report lifecycleStatus so the client decides what to do.
      res.json({
        success: true,
        requestedId: id,
        activeId: cursor.id,
        superseded: cursor.id !== id,
        lifecycleStatus: cursor.lifecycleStatus,
        viewpoint: {
          id: cursor.id,
          viewpointId: cursor.viewpointId,
          displayId: cursor.displayId,
          trade: cursor.trade,
          floor: cursor.floor,
          revisionNumber: cursor.revisionNumber,
          lifecycleStatus: cursor.lifecycleStatus,
          tradeFloorSeq: cursor.tradeFloorSeq,
          tradeFloorSeqCorrection: cursor.tradeFloorSeqCorrection,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "lens_active_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// DELETE a lens viewpoint (hard delete - row disappears from lens-pull).
// Registered BEFORE the "/:reportId" routes so the literal "lens-viewpoints"
// segment is not captured by the :reportId path parameter.
router.delete("/projects/:projectId/clash-reports/lens-viewpoints/:id",
  authMiddleware, requirePermission("admin", "write"), (_req, res) => {
    res.status(409).json({ code: "LENS_VOID_REQUIRED", error: "Use Void to retain the issue and its history." });
  }
);

// Current Lens display-ID sequence for this project. The plugin now generates
// IDs locally (GUID-based naming); this endpoint is only used to initialize a
// new install's local counter from the count of viewpoints that already have a
// display_id. Registered BEFORE "/:reportId" so "lens-next-id" is not captured.
router.get("/projects/:projectId/clash-reports/lens-next-id",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const [project] = await db.select({ code: projectsTable.code }).from(projectsTable)
        .where(eq(projectsTable.id, projectId));
      if (!project) {
        res.status(404).json({ error: "not_found", message: "Project not found" });
        return;
      }
      const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(lensViewpointsTable)
        .where(and(
          eq(lensViewpointsTable.projectId, projectId),
          isNotNull(lensViewpointsTable.displayId),
          ne(lensViewpointsTable.displayId, ""),
        ));
      res.setHeader("Cache-Control","private, no-store");
      res.json({ success: true, currentSequence: total ?? 0, projectCode: project.code });
    } catch (err) {
      res.status(500).json({ error: "lens_next_id_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// -- LENS VIEWPOINTS - report history list -------------------------------------
// Registered BEFORE "/:reportId" so the literal "lens-viewpoints" segment is not
// captured by the :reportId path parameter.
router.get("/projects/:projectId/clash-reports/lens-viewpoints/reports",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const rows = await db.select({
        id: lensViewpointReportsTable.id,
        reportNumber: lensViewpointReportsTable.reportNumber,
        generatedByName: lensViewpointReportsTable.generatedByName,
        generatedAt: lensViewpointReportsTable.generatedAt,
        reportDate: lensViewpointReportsTable.reportDate,
        viewpointCount: lensViewpointReportsTable.viewpointCount,
        healthScore: lensViewpointReportsTable.healthScore,
        watermarkType: lensViewpointReportsTable.watermarkType,
        isExecutiveOnePager: lensViewpointReportsTable.isExecutiveOnePager,
        contentHash: lensViewpointReportsTable.contentHash,
      }).from(lensViewpointReportsTable)
        .where(eq(lensViewpointReportsTable.projectId, projectId))
        .orderBy(desc(lensViewpointReportsTable.generatedAt));
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ projectId, reports: rows });
    } catch (err) {
      res.status(500).json({ error: "lens_reports_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// Delete a single Lens report-history record (admin-write). Literal sub-path; the extra
// "/reports/" segment keeps it clear of the "lens-viewpoints/:id" delete route.
router.delete("/projects/:projectId/clash-reports/lens-viewpoints/reports/:reportRecordId",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const reportRecordId = Number(req.params.reportRecordId);
    if (!Number.isSafeInteger(reportRecordId) || reportRecordId <= 0) { res.status(400).json({ error: "invalid_report_id" }); return; }
    try {
      const deleted = await db.transaction(async tx => {
      const [row] = await tx.delete(lensViewpointReportsTable)
        .where(and(eq(lensViewpointReportsTable.id, reportRecordId), eq(lensViewpointReportsTable.projectId, projectId)))
        .returning();
      if (!row) return null;
      await tx.insert(activityLogTable).values({ projectId, userId: req.user!.userId, userFullName: req.user!.fullName,
        userCompanyName: req.user!.companyName, actionType: "lens_report_deleted", entityType: "lens_report", entityId: row.id,
        fileNameBefore: row.reportNumber, details: JSON.stringify({ reportNumber: row.reportNumber, contentHash: row.contentHash, viewpointCount: row.viewpointCount }) });
      return row;
      });
      if (!deleted) { res.status(404).json({ error: "not_found", message: "Report not found" }); return; }
      res.json({ success: true, id: deleted.id });
    } catch (err) {
      res.status(500).json({ error: "lens_report_delete_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// TESTING/ADMIN - DESTRUCTIVE: wipe ALL Lens data for a project (viewpoints, sequence
// counters, report history, status events, and lens activity-log) for a true clean baseline.
// Literal sub-path; registered before the report route and before the /:reportId catch-all.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/reset-test-data",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    if (process.env.NODE_ENV !== "test") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (req.body?.confirm !== "RESET") {
      res.status(400).json({ error: "confirmation_required", message: "Type RESET to confirm Lens test data reset." });
      return;
    }
    try {
      const result = await db.transaction(async (tx) => {
        const selected = await tx.select({id:lensViewpointsTable.id}).from(lensViewpointsTable).where(eq(lensViewpointsTable.projectId, projectId)).for("update");
        const issueIds=selected.map(row=>row.id);
        if(issueIds.length){
          const captures=await tx.select({id:lensIssueViewpointsTable.id}).from(lensIssueViewpointsTable).where(and(eq(lensIssueViewpointsTable.projectId,projectId),inArray(lensIssueViewpointsTable.issueId,issueIds)));
          if(captures.length)await tx.delete(lensIssueViewpointRevisionsTable).where(inArray(lensIssueViewpointRevisionsTable.issueViewpointId,captures.map(row=>row.id)));
          await tx.delete(lensIssueViewpointsTable).where(and(eq(lensIssueViewpointsTable.projectId,projectId),inArray(lensIssueViewpointsTable.issueId,issueIds)));
          const receipts=await tx.select({id:lensNextPublishReceiptsTable.id}).from(lensNextPublishReceiptsTable).where(and(eq(lensNextPublishReceiptsTable.projectId,projectId),inArray(lensNextPublishReceiptsTable.viewpointId,issueIds))).limit(1);
          if(receipts.length)throw new Error("lens_reset_immutable_history");
          await tx.delete(linkedItemsTable).where(and(eq(linkedItemsTable.projectId,projectId),or(and(eq(linkedItemsTable.fromType,"lens_viewpoint"),inArray(linkedItemsTable.fromId,issueIds)),and(eq(linkedItemsTable.toType,"lens_viewpoint"),inArray(linkedItemsTable.toId,issueIds)))));
        }
        const vpDel = await tx.delete(lensViewpointsTable)
          .where(eq(lensViewpointsTable.projectId, projectId))
          .returning({ id: lensViewpointsTable.id });
        await tx.delete(lensViewpointSequenceCountersTable).where(eq(lensViewpointSequenceCountersTable.projectId, projectId));
        await tx.delete(lensViewpointReportsTable).where(eq(lensViewpointReportsTable.projectId, projectId));
        await tx.delete(lensViewpointEventsTable).where(eq(lensViewpointEventsTable.projectId, projectId));
        await tx.delete(activityLogTable).where(and(
          eq(activityLogTable.projectId, projectId),
          eq(activityLogTable.entityType, "lens_viewpoint"),
        ));
        await tx.insert(activityLogTable).values({projectId,userId:req.user!.userId,userFullName:req.user!.fullName,userCompanyName:req.user!.companyName,actionType:"lens_test_data_reset",entityType:"lens_reset",entityId:projectId,details:JSON.stringify({confirmation:"RESET",viewpointIds:issueIds,viewpointsDeleted:vpDel.length})});
        return { viewpointsDeleted: vpDel.length };
      });
      console.log(`[lens-reset] project=${projectId} wiped ${result.viewpointsDeleted} viewpoint(s) + counters + reports + events + lens activity`);
      res.json({ success: true, ...result });
    } catch (err) {
      if(err instanceof Error&&err.message==="lens_reset_immutable_history"){res.status(409).json({error:"lens_reset_immutable_history",message:"This project has immutable publication history. No data was reset. Use a separate test project to preserve the published evidence."});return;}
      const code=(err as {code?:string;cause?:{code?:string}})?.code??(err as {cause?:{code?:string}})?.cause?.code;
      if(code==="23503"){res.status(409).json({error:"lens_reset_connected_records",message:"These viewpoints are used by connected workflows. No data was reset; preserve those records and review their dependencies."});return;}
      res.status(500).json({ error: "lens_reset_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

// -- LENS VIEWPOINTS - generate professional PDF report -------------------------
// Registered BEFORE "/:reportId" so the literal "lens-viewpoints" segment is not
// captured by the :reportId path parameter. Accepts modal data as JSON, writes a
// history row with a snapshot, then streams the PDF back as an attachment.
router.post("/projects/:projectId/clash-reports/lens-viewpoints/report",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const userId = req.user!.userId;
    let temporaryPdfPath: string | null = null;
    try {
      const rendered = await db.transaction(async tx => {
      const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      if (!project) { res.status(404).json({ error: "not_found", message: "Project not found" }); return; }

      const [user] = await db.select({
        fullName: usersTable.fullName,
        email: usersTable.email,
        companyName: companiesTable.name,
      }).from(usersTable)
        .leftJoin(companiesTable, eq(companiesTable.id, usersTable.companyId))
        .where(eq(usersTable.id, userId));

      const body = req.body ?? {};
      const filters = {
        priority: typeof body.filters?.priority === "string" ? body.filters.priority : "all",
        status: typeof body.filters?.status === "string" ? body.filters.status : "open",
        floor: typeof body.filters?.floor === "string" ? body.filters.floor : "all",
        trade: typeof body.filters?.trade === "string" ? body.filters.trade : "all",
        reportType: typeof body.filters?.reportType === "string" ? body.filters.reportType : "all",
      };
      const watermarkType: string = ["draft", "issued", "superseded"].includes(body.watermarkType) ? body.watermarkType : "draft";
      const isOnePager = body.isExecutiveOnePager === true;
      const includeCaptureAppendix = body.includeCaptureAppendix !== false && !isOnePager;
      const showHealthScore = body.showHealthScore !== false;
      // ID rendering on the register: "displayId" (raw plugin id, default) or
      // "code" (Trade-Floor-Seq, matching the on-screen viewpoint code).
      const idFormat: "displayId" | "code" = body.idFormat === "code" ? "code" : "displayId";
      // By default the register shows only ACTIVE revisions; this opt-in includes
      // superseded and voided rows for a full audit trail.
      const includeNonActive = body.includeNonActive === true;
      const includeResolved = body.includeResolved !== false;
      const showGroupIds = body.showGroupIds !== false;
      const showLifecycleState = body.showLifecycleState !== false;
      const showRevisionColumn = body.showRevisionColumn !== false;
      const includeAuditRecords = body.includeAuditRecords === true;
      const includeReportHistory = body.includeReportHistory === true;
      // The Revision History appendix can be omitted entirely (default: included).
      const includeRevisionHistory = body.includeRevisionHistory !== false;
      const companyName: string = (body.companyName?.trim?.() || user?.companyName || "Company");
      const preparedByName: string = (body.preparedByName?.trim?.() || user?.fullName || "");
      const preparedByTitle: string = (body.preparedByTitle?.trim?.() || "");
      const submittedTo: string = (body.submittedTo?.trim?.() || "");
      let reportDate = body.reportDate ? new Date(body.reportDate) : new Date();
      if (isNaN(reportDate.getTime())) reportDate = new Date();

      // Logo: prefer a per-report upload (data URL), else the saved company logo.
      let logoBase64: Buffer | null = null;
      let logoType: "png" | "jpeg" | null = null;
      if (typeof body.logoDataUrl === "string") {
        const m = body.logoDataUrl.match(/^data:image\/(png|jpe?g);base64,(.+)$/);
        if (m) { logoBase64 = Buffer.from(m[2], "base64"); logoType = m[1] === "png" ? "png" : "jpeg"; }
      }
      if (!logoBase64) { const cl = await getCompanyLogo(userId); logoBase64 = cl.logoBase64; logoType = cl.logoType; }

      // Pull all viewpoints, then apply the modal filters. Keep an all-row map so
      // successor rows can state which prior viewpoint they supersede, even when
      // the prior row is hidden by active-only filters.
      const projectLensRows = await db.select().from(lensViewpointsTable)
        .where(eq(lensViewpointsTable.projectId, projectId));
      const scope = await lensReportScope(req, projectLensRows);
      const allLensRows = scope.rows;
      const allLensById = new Map(allLensRows.map(v => [v.id, v]));
      let vps = allLensRows;
      // Void-records are plugin-side audit artifacts; the void itself is already
      // represented by the original viewpoint's "voided" lifecycle. Keep them out
      // of the main register by default, but allow an explicit audit toggle.
      if (!includeAuditRecords) vps = vps.filter(v => v.reportType !== "VOID-RECORD");
      if (filters.trade !== "all") vps = vps.filter(v => v.trade === filters.trade);
      if (filters.floor !== "all") vps = vps.filter(v => v.floor === filters.floor);
      if (filters.status !== "all") vps = vps.filter(v => v.status === filters.status);
      if (!includeResolved) vps = vps.filter(v => v.status !== "resolved");
      if (filters.reportType !== "all") vps = vps.filter(v => v.reportType === filters.reportType);
      if (filters.priority !== "all") vps = vps.filter(v => String(v.priority ?? "") === String(filters.priority));
      // Lifecycle scope: active-only unless the user opted to include the full
      // superseded/voided history.
      if (!includeNonActive) vps = vps.filter(v => (v.lifecycleStatus ?? "active") === "active" || (includeAuditRecords && v.reportType === "VOID-RECORD"));

      const normalizedSort = (value: unknown, fallback = "Unassigned") =>
        String(value ?? "").trim() || fallback;
      const codeForSort = (v: typeof vps[number]) => {
        if (v.tradeFloorSeq == null) return v.displayId || v.viewpointId || "";
        const tradeCode = (v.trade || "").slice(0, 2).toUpperCase() || "??";
        return `${tradeCode}-${String(v.tradeFloorSeq).padStart(3, "0")}`;
      };
      vps.sort((a, b) => [
        normalizedSort(a.responsibleCompany).localeCompare(normalizedSort(b.responsibleCompany)),
        normalizedSort(a.reportType).localeCompare(normalizedSort(b.reportType)),
        normalizedSort(a.floor).localeCompare(normalizedSort(b.floor)),
        codeForSort(a).localeCompare(codeForSort(b)),
        (a.revisionNumber ?? 1) - (b.revisionNumber ?? 1),
        normalizedSort(a.openItems, "").localeCompare(normalizedSort(b.openItems, "")),
      ].find(result => result !== 0) ?? 0);
      const pOrder = (priority: number | null | undefined) => priority ?? 99;

      const reportImageEvidence = new Map<number, PreparedLensReportImageEvidence>();
      for (const viewpoint of vps) {
        let selected;
        if (!viewpoint.visualStateJson || !viewpoint.visualStateDigest) {
          selected = selectLensReportImage(null);
          reportImageEvidence.set(viewpoint.id, await prepareLensReportImageForPdf(selected));
          continue;
        }
        try {
          const verified = validatePersistedLensNextVisualState(
            viewpoint.visualStateJson,
            viewpoint.visualStateDigest,
            {
              projectId,
              serverId: viewpoint.id,
              viewpointId: viewpoint.viewpointId,
              lifecycleStatus: viewpoint.lifecycleStatus ?? "active",
              revisionNumber: viewpoint.revisionNumber ?? 1,
            },
          );
          selected = selectLensReportImage(verified.state);
          reportImageEvidence.set(viewpoint.id, await prepareLensReportImageForPdf(selected));
        } catch {
          reportImageEvidence.set(viewpoint.id, {
            kind: "unavailable",
            dataUrl: null,
            renderBuffer: null,
            hasRedlines: false,
            message: "Verified Lens capture unavailable; the stored visual package did not pass integrity validation.",
          });
        }
        // Do not keep the original multi-megabyte JSON/base64 package alive
        // while PDFKit buffers the complete set of report pages.
        (viewpoint as typeof viewpoint & { visualStateJson: unknown }).visualStateJson = null;
      }

      if (vps.length === 0) {
        res.status(400).json({ error: "no_viewpoints", message: "No viewpoints match the selected filters." });
        return;
      }

      // -- Coordination Health Score (Round 1 - three simplified metrics) --
      const ids = vps.map(v => v.id);
      const linkedRfiVpIds = new Set<number>();
      if (ids.length) {
        const links = await db.select().from(linkedItemsTable)
          .where(and(
            eq(linkedItemsTable.projectId, projectId),
            or(
              and(eq(linkedItemsTable.fromType, "lens_viewpoint"), eq(linkedItemsTable.toType, "rfi")),
              and(eq(linkedItemsTable.toType, "lens_viewpoint"), eq(linkedItemsTable.fromType, "rfi")),
            ),
          ));
        for (const l of links) {
          if (l.fromType === "lens_viewpoint" && ids.includes(l.fromId)) linkedRfiVpIds.add(l.fromId);
          if (l.toType === "lens_viewpoint" && ids.includes(l.toId)) linkedRfiVpIds.add(l.toId);
        }
      }
      const total = vps.length;
      const p1Total = vps.filter(v => v.priority === 1).length;
      const p1Resolved = vps.filter(v => v.priority === 1 && v.status === "resolved").length;
      const allResolved = vps.filter(v => v.status === "resolved").length;
      const withLinkedRfis = linkedRfiVpIds.size;
      // Each metric is only included when its denominator is non-zero. A metric
      // with no applicable items (e.g. zero P1s) is EXCLUDED from the average
      // rather than counted as 100%, which would otherwise inflate the score.
      const pctP1Resolved = p1Total ? (p1Resolved / p1Total) * 100 : null;
      const pctAllResolved = total ? (allResolved / total) * 100 : null;
      const pctWithLinkedRfis = total ? (withLinkedRfis / total) * 100 : null;
      const healthMetrics = [pctP1Resolved, pctAllResolved, pctWithLinkedRfis].filter((m): m is number => m !== null);
      const healthScore = healthMetrics.length
        ? Math.round(healthMetrics.reduce((s, m) => s + m, 0) / healthMetrics.length)
        : 0;
      const healthBreakdown = {
        pctP1Resolved: pctP1Resolved === null ? null : Math.round(pctP1Resolved),
        pctAllResolved: pctAllResolved === null ? null : Math.round(pctAllResolved),
        pctWithLinkedRfis: pctWithLinkedRfis === null ? null : Math.round(pctWithLinkedRfis),
        p1Total, p1Resolved, total, allResolved, withLinkedRfis,
      };

      // -- Snapshot (basis for the SHA-256 fingerprint) --
      const snapshot = vps.map(v => ({
        id: v.id, viewpointId: v.viewpointId, displayId: v.displayId,
        note: v.note, trade: v.trade, reportType: v.reportType, priority: v.priority,
        responsibleCompany: v.responsibleCompany,
        floor: v.floor, openItems: v.openItems, status: v.status,
        capturedAt: v.capturedAt, syncedAt: v.syncedAt,
        revisionNumber: v.revisionNumber, lifecycleStatus: v.lifecycleStatus,
        supersedesId: v.supersedesId, issueGroupId: v.issueGroupId,
        hasLinkedRfi: linkedRfiVpIds.has(v.id),
        imageEvidence: {
          kind: reportImageEvidence.get(v.id)?.kind ?? "unavailable",
          hasRedlines: reportImageEvidence.get(v.id)?.hasRedlines ?? false,
          visualStateDigest: v.visualStateDigest ?? null,
        },
      }));

      // -- Sequential report number (<CODE>-LV-001) + persist, made
      // concurrency-safe by a UNIQUE(project_id, report_number) constraint and a
      // retry-on-unique-violation loop. The contentHash embeds the final number,
      // so both are computed inside the loop.
      const existingReports = await db.select({ reportNumber: lensViewpointReportsTable.reportNumber })
        .from(lensViewpointReportsTable).where(eq(lensViewpointReportsTable.projectId, projectId));
      const usedNums = new Set(existingReports.map(r => r.reportNumber).filter(Boolean));
      const code = project.code ?? "PRJ";
      let seq = existingReports.length + 1;
      let reportNumber = "";
      let contentHash = "";
      let inserted = false;
      for (let attempt = 0; attempt < 12 && !inserted; attempt++) {
        reportNumber = `${code}-LV-${String(seq).padStart(3, "0")}`;
        if (usedNums.has(reportNumber)) { seq++; continue; }
        contentHash = computeContentHash({ projectId, reportNumber, reportDate: reportDate.toISOString(), filters, accessScope: scope.label, watermarkType, isOnePager, includeCaptureAppendix, idFormat, includeNonActive, includeResolved, showGroupIds, showLifecycleState, showRevisionColumn, includeAuditRecords, includeReportHistory, includeRevisionHistory, healthScore, snapshot });
        try {
          await tx.transaction(async savepoint => savepoint.insert(lensViewpointReportsTable).values({
            projectId,
            reportNumber,
            generatedById: userId,
            generatedByName: preparedByName || user?.fullName || "",
            generatedByTitle: preparedByTitle,
            reportDate,
            viewpointCount: total,
            healthScore,
            healthBreakdown,
            filtersApplied: filters,
            watermarkType,
            submittedTo,
            isExecutiveOnePager: isOnePager,
            snapshot,
            contentHash,
          }));
          inserted = true;
        } catch (insErr) {
          const codeStr = (insErr as any)?.code ?? (insErr as any)?.cause?.code;
          if (codeStr === "23505") { seq++; continue; }
          throw insErr;
        }
      }
      if (!inserted) {
        res.status(409).json({ error: "report_number_conflict", message: "Could not allocate a unique report number, please retry." });
        return;
      }

      // -- Build the PDF --
      const reportHistoryRows = includeReportHistory && scope.fullProject ? await tx.select({
        reportNumber: lensViewpointReportsTable.reportNumber,
        generatedByName: lensViewpointReportsTable.generatedByName,
        generatedAt: lensViewpointReportsTable.generatedAt,
        viewpointCount: lensViewpointReportsTable.viewpointCount,
        healthScore: lensViewpointReportsTable.healthScore,
        watermarkType: lensViewpointReportsTable.watermarkType,
        isExecutiveOnePager: lensViewpointReportsTable.isExecutiveOnePager,
      }).from(lensViewpointReportsTable)
        .where(eq(lensViewpointReportsTable.projectId, projectId))
        .orderBy(desc(lensViewpointReportsTable.generatedAt)) : [];
      const doc = createPdfDocument({ size: "TABLOID", layout: "landscape", margin: 40, bufferPages: true, autoFirstPage: true, margins: { top: 40, bottom: 50, left: 40, right: 40 } });
      const reportTitle = `${reportNumber} - Lens Coordination Report`;
      const reportTheme = REPORT_THEMES.lens.coordination;
      temporaryPdfPath = join(tmpdir(), `bimlog-lens-${projectId}-${randomUUID()}.pdf`);
      const pdfOutput = createWriteStream(temporaryPdfPath, { flags: "wx" });
      doc.pipe(pdfOutput);

      const W = doc.page.width;
      const M = 40;
      const CW = W - M * 2;
      const PAGE_BOTTOM = doc.page.height - 72;
      const FOOTER_Y = doc.page.height - 34;
      const FINGERPRINT_Y = doc.page.height - 50;

      // Formal engineering-deliverable palette comes from the shared pdf-kit
      // module. Navy header bars, white content, light-grey alternating rows,
      // black text. No priority/status colors.
      const NAVY = reportTheme.dark;
      const statusLabel = (s: string) => statusText(s);
      const lifecycleLabel = (s: string) => s === "superseded" ? "Superseded" : s === "voided" ? "Voided" : "Current";
      const watermarkLabel = (s: string) => s === "issued" ? "Issued for Coordination" : s === "superseded" ? "Superseded" : s === "draft" ? "Draft" : "-";
      const watermarkText = watermarkType === "issued" ? "ISSUED FOR COORDINATION" : watermarkType === "superseded" ? "SUPERSEDED" : "DRAFT";
      const fmtShort = (v: Date | string | null | undefined) => {
        if (!v) return "-";
        const d = new Date(v);
        if (isNaN(d.getTime()) || String(v).startsWith("1970")) return "-";
        return d.toLocaleDateString();
      };
      // Server-side mirror of the frontend viewpointCode() helper, plus the
      // "(Rev N)" suffix once a viewpoint has been revised beyond its first version.
      const codeOf = (v: typeof vps[number]) => {
        if (v.tradeFloorSeq == null) return v.displayId || v.viewpointId || "-";
        const tr = v.trade || "";
        const abbr = (tr.length > 2 ? tr.slice(0, 2) : tr).toUpperCase() || "??";
        return `${abbr}-${String(v.tradeFloorSeq).padStart(3, "0")}`;
      };
      const idText = (v: typeof vps[number]) => {
        const base = idFormat === "code" ? codeOf(v) : (v.displayId || v.viewpointId || "-");
        return (v.revisionNumber ?? 1) > 1 ? `${base} (Rev ${v.revisionNumber})` : base;
      };
      const predecessorCodeOf = (v: typeof vps[number]) => {
        if (v.supersedesId == null) return "-";
        const predecessor = allLensById.get(v.supersedesId);
        return predecessor ? codeOf(predecessor) : "-";
      };
      const groupTokenOf = (v: typeof vps[number]) => v.issueGroupId ? `G:${String(v.issueGroupId).replace(/-/g, "").slice(0, 4).toUpperCase()}` : "-";
      const lensRegisterColumnSummary = [
        showGroupIds ? "Group" : "",
        "State",
        "Revision",
      ].filter(Boolean).join(", ") || "Standard";

      // -- COVER PAGE (shared helper) --
      const projectAddress = typeof project.location === "string" ? project.location.trim() : "";
      drawCoverPage(doc, {
        margin: M,
        logoBase64, logoType,
        companyName,
        reportTitle,
        reportSubtitle: "BIMLog Lens Viewpoints",
        reportNumber,
        reportDate,
        preparedBy: `${preparedByName}${preparedByTitle ? ", " + preparedByTitle : ""}`,
        submittedTo: submittedTo || undefined,
        issuedTo: filters.trade !== "all" ? `Issued to: ${filters.trade}` : undefined,
        isoStamp: true,
        projectName: project.name,
        projectAddress,
        projectMeta: `Project Code: ${project.code}  |  Report Rows: ${total}  |  Access: ${scope.label}`,
        theme: reportTheme,
      });
      const addLensContinuationPage = (subtitle = "Lens viewpoints — continued") => {
        doc.addPage();
        return drawBrandedHeader(doc, {
          margin: M,
          companyName,
          title: reportTitle,
          subtitle,
          projectName: project.name,
          projectCode: project.code,
          reportNumber,
          reportDate,
          theme: reportTheme,
        }) + 12;
      };

      // Health score block (monochrome; optional via the modal toggle)
      let cursorY = 198;
      if (showHealthScore) {
        const hsY = cursorY;
        doc.rect(M, hsY, 200, 80).fillAndStroke("#FFFFFF", "#D1D5DB");
        doc.fontSize(40).font("Helvetica-Bold").fillColor(NAVY).text(String(healthScore), M, hsY + 12, { width: 200, align: "center" });
  doc.fontSize(8).font("Helvetica-Bold").fillColor("#374151").text("COORDINATION HEALTH SCORE  (0-100)", M, hsY + 60, { width: 200, align: "center" });
        // health sub-metrics (a metric reads "n/a" when it has no applicable items)
        const hbX = M + 220;
        const pct = (v: number | null) => v === null ? "n/a" : `${v}%`;
        doc.fontSize(9).font("Helvetica").fillColor("#374151");
        doc.text(`Priority 1 resolved: ${pct(healthBreakdown.pctP1Resolved)}  (${p1Resolved}/${p1Total})`, hbX, hsY + 8);
        doc.text(`All viewpoints resolved: ${pct(healthBreakdown.pctAllResolved)}  (${allResolved}/${total})`, hbX, hsY + 28);
        doc.text(`Viewpoints with linked RFIs: ${pct(healthBreakdown.pctWithLinkedRfis)}  (${withLinkedRfis}/${total})`, hbX, hsY + 48);
        cursorY = hsY + 95;
      }
      doc.y = cursorY;

      // Priority breakdown cards
      const pCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      vps.forEach(v => { const p = v.priority ?? 0; if (pCounts[p] !== undefined) pCounts[p]++; });
      const cardY = sectionBar(doc, "Executive Summary", doc.y, { margin: M, theme: reportTheme });
      const pCards = [1, 2, 3, 4, 5].map((p) => ({ label: priorityText(p).toUpperCase(), value: pCounts[p] }));
      const pcW = (CW - 40) / 5;
      pCards.forEach((card, i) => {
        const x = M + i * (pcW + 10);
        doc.rect(x, cardY, pcW, 56).fillAndStroke("#FFFFFF", "#D1D5DB");
        doc.fontSize(24).font("Helvetica-Bold").fillColor("#111827").text(String(card.value), x, cardY + 8, { width: pcW, align: "center" });
        doc.fontSize(7).font("Helvetica-Bold").fillColor("#6B7280").text(card.label, x, cardY + 40, { width: pcW, align: "center" });
      });
      // Lifecycle breakdown line - counts the rows actually included in this report.
      const lcCounts: Record<string, number> = { active: 0, superseded: 0, voided: 0 };
      vps.forEach(v => { const s = v.lifecycleStatus ?? "active"; if (lcCounts[s] !== undefined) lcCounts[s]++; });
      doc.fontSize(8).font("Helvetica").fillColor("#6B7280")
        .text(`State:  Current ${lcCounts.active}   |   Superseded ${lcCounts.superseded}   |   Voided ${lcCounts.voided}`, M, cardY + 60, { width: CW });
      doc.fontSize(8).font("Helvetica").fillColor("#6B7280")
        .text(`Visible columns: ${lensRegisterColumnSummary}`, M, cardY + 72, { width: CW });
      doc.y = cardY + 90;

      // Breakdown columns replace Ruben's manual PivotTable step.
      const tally = (key: "trade" | "floor" | "responsibleCompany" | "status") => {
        const m = new Map<string, number>();
        vps.forEach(v => {
          const raw = (v as any)[key];
          const k = key === "status" ? statusLabel(raw ?? "open") : (raw || "-");
          m.set(k, (m.get(k) ?? 0) + 1);
        });
        return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
      };
      const breakdowns: { title: string; rows: [string, number][] }[] = [
        { title: "By Level", rows: tally("floor") },
        { title: "By Trade", rows: tally("trade") },
        { title: "By Responsible Company / Person", rows: tally("responsibleCompany") },
        { title: "By Status", rows: tally("status") },
      ];
      const bx0 = doc.y;
      const colW = (CW - 30) / 4;
      const maxRows = isOnePager ? 5 : 10;
      breakdowns.forEach((bd, i) => {
        const x = M + i * (colW + 10);
        doc.rect(x, bx0, colW, 18).fill(NAVY);
        doc.fontSize(9).font("Helvetica-Bold").fillColor("white").text(bd.title, x + 6, bx0 + 5, { width: colW - 12 });
        let yy = bx0 + 22;
        bd.rows.slice(0, maxRows).forEach(([k, n], ri) => {
          doc.rect(x, yy - 2, colW, 14).fill(ri % 2 === 0 ? "#FFFFFF" : "#F4F6F8");
          doc.fontSize(8).font("Helvetica").fillColor("#111827").text(k, x + 5, yy + 1, { width: colW - 34, ellipsis: true, lineBreak: false });
          doc.fontSize(8).font("Helvetica-Bold").fillColor("#111827").text(String(n), x + colW - 28, yy + 1, { width: 24, align: "right" });
          yy += 14;
        });
      });
      doc.y = bx0 + 22 + maxRows * 14 + 8;

      if (isOnePager) {
        // Executive one-pager: top 5 most critical unresolved issues, then stop.
        const critical = vps.filter(v => v.status !== "resolved").sort((a, b) => pOrder(a.priority) - pOrder(b.priority)).slice(0, 5);
        doc.y = sectionBar(doc, "Top Critical Unresolved Issues", doc.y, { margin: M });
        critical.forEach((v, ci) => {
          const yy = doc.y;
          doc.rect(M, yy, CW, 16).fill(ci % 2 === 0 ? "#FFFFFF" : "#F4F6F8");
          doc.fontSize(8).font("Helvetica-Bold").fillColor("#111827").text(v.priority ? `P${v.priority}` : "-", M + 5, yy + 4, { width: 28 });
          doc.fontSize(8).font("Helvetica").fillColor("#111827")
            .text(`[${idText(v)}] ${v.note ?? "-"}  (${v.trade || "-"} / ${v.floor || "-"} / ${statusLabel(v.status)})`, M + 36, yy + 4, { width: CW - 42, height: 12, ellipsis: true, lineBreak: false });
          doc.y = yy + 16;
        });

        // Compact sign-off so even the one-pager ends with an approval block.
        if (doc.y + 70 > PAGE_BOTTOM) doc.y = addLensContinuationPage("Approval & sign-off");
        const oY = doc.y + 14;
        doc.fontSize(10).font("Helvetica-Bold").fillColor("#111827").text("Approval & Sign-off", M, oY);
        const oSigW = (CW - 60) / 2;
        ["BIM Coordinator", "GC Representative"].forEach((role, i) => {
          const x = M + i * (oSigW + 60);
          doc.moveTo(x, oY + 40).lineTo(x + oSigW, oY + 40).strokeColor("#9CA3AF").lineWidth(0.7).stroke();
          doc.fontSize(8).font("Helvetica").fillColor("#6B7280").text("Signature / Name / Date", x, oY + 44);
          doc.fontSize(9).font("Helvetica-Bold").fillColor("#1E3A5F").text(role, x, oY + 20);
        });
        doc.y = oY + 58;
      } else {
        // -- MAIN VIEWPOINTS TABLE (shared drawTable helper) --
        if (doc.y + 60 > PAGE_BOTTOM - 5) doc.y = addLensContinuationPage("Viewpoints register");
        doc.fontSize(13).font("Helvetica-Bold").fillColor("#111827").text("Viewpoints Register", M, doc.y);
        doc.moveDown(0.4);

        const registerColumns = [
          { label: "Date", width: 64, color: PALETTE.MUTED, format: (v: any) => fmtShort(v.capturedAt) },
          { label: "Code", width: 58, bold: true, format: (v: any) => codeOf(v) },
          { label: "Viewpoint ID", width: 95, format: (v: any) => v.viewpointId || "-" },
          ...(showGroupIds ? [{ label: "Group", width: 55, format: (v: any) => groupTokenOf(v) }] : []),
          { label: "Floor", width: 52, format: (v: any) => v.floor || "-" },
          { label: "Trade", width: 52, format: (v: any) => v.trade || "-" },
          { label: "Responsible Company / Person", width: 110, format: (v: any) => v.responsibleCompany || "-" },
          { label: "Report Type", width: 72, format: (v: any) => v.reportType || "-" },
          { label: "Priority", width: 42, align: "center" as const, bold: true, format: (v: any) => (v.priority ? `P${v.priority}` : "-") },
          { label: "State", width: 58, format: (v: any) => lifecycleLabel(v.lifecycleStatus ?? "active") },
          { label: "Revision", width: 42, align: "center" as const, format: (v: any) => v.revisionNumber ?? 1 },
          { label: "Note", width: 180, wrap: true, format: (v: any) => v.note || "-" },
          { label: "Open Items", width: 180, wrap: true, format: (v: any) => v.openItems || "-" },
          { label: "Status", width: 66, format: (v: any) => statusLabel(v.status) },
        ];

        const endY = drawTable(doc, {
          x: M,
          startY: doc.y,
          rows: vps,
          pageBottom: PAGE_BOTTOM,
          columns: registerColumns,
          fontSize: 6.5,
          headerFontSize: 6.2,
          rowMinHeight: 24,
          onPageBreak: () => {
            return addLensContinuationPage("Viewpoints register — continued");
          },
        });
        doc.y = endY;

        // -- VERIFIED CAPTURE APPENDIX ---------------------------------------
        // Each page is bound to the exact issue visual-state digest included in
        // the report fingerprint. When redlines exist but a verified marked
        // capture does not, the report states that explicitly and never falls
        // back to an unrelated/unmarked thumbnail.
        if (includeCaptureAppendix) for (const viewpoint of vps) {
          const evidence: PreparedLensReportImageEvidence =
            reportImageEvidence.get(viewpoint.id) ?? {
              ...selectLensReportImage(null),
              renderBuffer: null,
            };
          doc.y = addLensContinuationPage(`Lens capture — ${idText(viewpoint)}`);
          doc.fontSize(14).font("Helvetica-Bold").fillColor("#111827")
            .text(`Lens Capture: ${idText(viewpoint)}`, M, doc.y, { width: CW });
          doc.moveDown(0.35);
          doc.fontSize(8).font("Helvetica").fillColor("#475569")
            .text(`${viewpoint.trade || "-"}  |  ${viewpoint.floor || "-"}  |  ${statusLabel(viewpoint.status)}  |  ${viewpoint.responsibleCompany || "Unassigned"}`, M, doc.y, { width: CW });
          doc.moveDown(0.2);
          doc.fontSize(7).font("Helvetica").fillColor("#64748B")
            .text(`Visual package: ${viewpoint.visualStateDigest || "unavailable"}`, M, doc.y, { width: CW });
          doc.moveDown(0.6);

          if (evidence.renderBuffer) {
            const imageTop = doc.y;
            const imageHeight = PAGE_BOTTOM - imageTop - 42;
            doc.image(evidence.renderBuffer, M, imageTop, { fit: [CW, imageHeight], align: "center", valign: "center" });
            doc.y = PAGE_BOTTOM - 32;
          } else {
            const unavailableTop = doc.y + 34;
            doc.rect(M, unavailableTop, CW, 150).fillAndStroke("#F8FAFC", "#CBD5E1");
            doc.fontSize(13).font("Helvetica-Bold").fillColor("#334155")
              .text("Capture unavailable", M + 20, unavailableTop + 48, { width: CW - 40, align: "center" });
            doc.fontSize(9).font("Helvetica").fillColor("#475569")
              .text(evidence.message, M + 40, unavailableTop + 78, { width: CW - 80, align: "center" });
            doc.y = unavailableTop + 165;
          }
          doc.fontSize(8).font("Helvetica-Bold").fillColor("#334155")
            .text(evidence.kind === "annotated" ? "ANNOTATED CAPTURE" : evidence.kind === "capture" ? "CAPTURE — NO MARKUPS RECORDED" : "CAPTURE EVIDENCE UNAVAILABLE", M, Math.min(doc.y + 8, PAGE_BOTTOM - 18), { width: CW, align: "center" });
        }

        // Keep sign-off with revision history when it exists, avoiding a
        // dedicated near-empty page between two small controlled sections.
        const drawSignoff = () => {
          if (doc.y + 110 > PAGE_BOTTOM) doc.y = addLensContinuationPage("Approval & sign-off");
          doc.moveDown(1);
          const sgY = doc.y + 10;
          doc.fontSize(11).font("Helvetica-Bold").fillColor("#111827").text("Approval & Sign-off", M, sgY);
          const blockY = sgY + 26;
          const sigW = (CW - 60) / 2;
          const sigBlocks = [
            { role: "BIM Coordinator" },
            { role: "GC Representative" },
          ];
          sigBlocks.forEach((b, i) => {
            const x = M + i * (sigW + 60);
            doc.moveTo(x, blockY + 34).lineTo(x + sigW, blockY + 34).strokeColor("#9CA3AF").lineWidth(0.7).stroke();
            doc.fontSize(8).font("Helvetica").fillColor("#6B7280").text("Signature", x, blockY + 38);
            doc.moveTo(x, blockY + 70).lineTo(x + sigW * 0.6, blockY + 70).strokeColor("#9CA3AF").lineWidth(0.7).stroke();
            doc.fontSize(8).font("Helvetica").fillColor("#6B7280").text("Name", x, blockY + 74);
            doc.moveTo(x + sigW * 0.65, blockY + 70).lineTo(x + sigW, blockY + 70).strokeColor("#9CA3AF").lineWidth(0.7).stroke();
            doc.fontSize(8).font("Helvetica").fillColor("#6B7280").text("Date", x + sigW * 0.65, blockY + 74);
            doc.fontSize(9).font("Helvetica-Bold").fillColor("#1E3A5F").text(b.role, x, blockY + 12);
          });
          doc.y = blockY + 88;
        };

        // -- REVISION HISTORY APPENDIX (full report only) --
        // Scope the appendix to the revision chains of the viewpoints actually in
        // this report: each in-scope row plus its superseded ancestors. Without
        // this, a filtered or active-only report would surface unrelated
        // project-wide revisions in the appendix.
        const supMap = new Map<number, number | null>(allLensRows.map(r => [r.id, r.supersedesId ?? null]));
        const scopeIds = new Set<number>();
        for (const v of vps) {
          let cur: number | null = v.id;
          for (let guard = 0; guard < 200 && cur != null && !scopeIds.has(cur); guard++) {
            scopeIds.add(cur);
            cur = supMap.get(cur) ?? null;
          }
        }
        const revisionRows = includeRevisionHistory ? Array.from(scopeIds)
          .map(id => allLensById.get(id))
          .filter((r): r is typeof allLensRows[number] => !!r)
          .filter(r => (r.revisionNumber ?? 1) > 1 || (r.lifecycleStatus ?? "active") !== "active" || r.supersedesId != null)
          .sort((a, b) => codeOf(a).localeCompare(codeOf(b)) || ((a.revisionNumber ?? 1) - (b.revisionNumber ?? 1))) : [];
        if (revisionRows.length) {
          doc.y = addLensContinuationPage("Revision history");
          doc.y = sectionBar(doc, "Revision History", doc.y, { margin: M });
          doc.y = drawTable(doc, {
            x: M,
            startY: doc.y,
            rows: revisionRows,
            pageBottom: PAGE_BOTTOM,
            columns: [
              { label: "ID", width: 70, bold: true, format: (r) => idText(r) },
              { label: "State", width: 70, format: (r) => lifecycleLabel(r.lifecycleStatus ?? "active") },
              { label: "From", width: 62, format: (r) => predecessorCodeOf(r) },
              { label: "Trade", width: 72, format: (r) => r.trade || "-" },
              { label: "Responsible", width: 86, format: (r) => r.responsibleCompany || "-" },
              { label: "Report Type", width: 78, format: (r) => r.reportType || "-" },
              { label: "Note", width: 202, wrap: true, format: (r) => r.note || "-" },
              { label: "Captured", width: 72, color: PALETTE.MUTED, format: (r) => fmtShort(r.capturedAt) },
            ],
            onPageBreak: () => {
              return addLensContinuationPage("Revision history — continued");
            },
          });
        }
        drawSignoff();

        if (includeReportHistory && reportHistoryRows.length) {
          doc.y = addLensContinuationPage("Report history");
          doc.y = sectionBar(doc, "Report History", doc.y, { margin: M });
          drawTable(doc, {
            x: M,
            startY: doc.y,
            rows: reportHistoryRows,
            pageBottom: PAGE_BOTTOM,
            columns: [
              { label: "Report No.", width: 88, bold: true, format: (r) => r.reportNumber || "-" },
              { label: "Generated", width: 72, format: (r) => fmtShort(r.generatedAt) },
              { label: "By", width: 150, wrap: true, format: (r) => r.generatedByName || "-" },
              { label: "Report Rows", width: 72, align: "center" as const, format: (r) => String(r.viewpointCount ?? "-") },
              { label: "Health", width: 56, align: "center" as const, format: (r) => r.healthScore == null ? "-" : String(r.healthScore) },
              { label: "Watermark", width: 122, format: (r) => watermarkLabel(String(r.watermarkType ?? "")) },
              { label: "Type", width: 70, format: (r) => r.isExecutiveOnePager ? "Executive" : "Full" },
            ],
            onPageBreak: () => {
              return addLensContinuationPage("Report history — continued");
            },
          });
        }
      }

      // Footer/page numbering
      const footerDate = reportDate.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
      addPageNumbers(doc, {
        margin: M,
        footerY: FOOTER_Y,
        fingerprintY: FINGERPRINT_Y,
        watermarkText,
        contentHash,
        companyName,
        projectName: project.name,
        reportNumber,
        timestamp: footerDate,
      });

      doc.end();
      await finished(pdfOutput);
      return { path: temporaryPdfPath, filename: reportFileName(reportTitle), reportNumber, contentHash };
      });
      if (!rendered) return;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${rendered.filename}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Lens-Report-Number", rendered.reportNumber);
      res.setHeader("X-Lens-Report-Hash", rendered.contentHash);
      await new Promise<void>((resolve, reject) => {
        res.sendFile(rendered.path, error => error ? reject(error) : resolve());
      });
    } catch (err) {
      console.error("[lens-pdf] FAILED:", err);
      if (!res.headersSent) res.status(500).json({ error: "lens_pdf_failed", message: err instanceof Error ? err.message : String(err) });
    } finally {
      if (temporaryPdfPath) await rm(temporaryPdfPath, { force: true }).catch(() => console.warn("[lens-pdf] Temporary file cleanup failed"));
    }
  }
);

// Minimal stable-ID resolver used by Meeting Minutes before navigating to the
// original Clash. It deliberately excludes model elements, coordinates,
// attachment/storage data, emails, notes, and audit payloads.
router.get("/projects/:projectId/clashes/:clashId", authMiddleware, requireProjectMember(), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const clashId = Number(req.params.clashId);
  res.set("Cache-Control", "private, no-store");
  if (!Number.isSafeInteger(projectId) || projectId <= 0 || !/^\d+$/.test(String(req.params.clashId)) || !Number.isSafeInteger(clashId) || clashId <= 0 || clashId > 2147483647) {
    res.status(400).json({ error: "invalid_clash_identity" }); return;
  }
  try {
    const [row] = await db.select({ id: clashesTable.id, reportId: clashesTable.clashReportId })
      .from(clashesTable).innerJoin(clashReportsTable, and(eq(clashReportsTable.id, clashesTable.clashReportId), eq(clashReportsTable.projectId, projectId)))
      .where(and(eq(clashesTable.id, clashId), eq(clashesTable.projectId, projectId), isNull(clashesTable.deletedAt))).limit(1);
    if (!row) { res.status(404).json({ error: "clash_not_accessible" }); return; }
    res.set("X-BIMLog-Project-Id", String(projectId)).json(row);
  } catch { res.status(500).json({ error: "clash_lookup_failed" }); }
});

router.get(
  "/projects/:projectId/clash-reports/:reportId/current-view/pdf",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const reportId = Number(req.params.reportId);
    const lang = req.query.lang === "es" ? "es" : "en";
    const priority = typeof req.query.priority === "string" ? req.query.priority : "all";
    const status = typeof req.query.status === "string" ? req.query.status : "all";
    const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
    const view = typeof req.query.view === "string" ? req.query.view : "normal";
    const allowedPriorities = new Set(["all", "P1", "P2", "P3", "P4"]);
    const allowedStatuses = new Set(["all", "open", "follow_up", "waiting_design", "under_review", "in_progress", "approved", "resolved", "wont_fix"]);
    const allowedViews = new Set(["normal", "grouped"]);
    if (!Number.isInteger(reportId) || reportId <= 0) {
      res.status(400).json({ error: "invalid_report_id" });
      return;
    }
    if (!allowedPriorities.has(priority)) {
      res.status(400).json({ error: "invalid_priority" });
      return;
    }
    if (!allowedStatuses.has(status)) {
      res.status(400).json({ error: "invalid_status" });
      return;
    }
    if (!allowedViews.has(view)) {
      res.status(400).json({ error: "invalid_view" });
      return;
    }
    try {
      const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
      if (!project) {
        res.status(404).json({ error: "project_not_found" });
        return;
      }
      const [report] = await db.select().from(clashReportsTable)
        .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)))
        .limit(1);
      if (!report) {
        res.status(404).json({ error: "report_not_found" });
        return;
      }
      const allClashes = await db.select().from(clashesTable)
        .where(and(clashScopeWhere(projectId, reportId), isNull(clashesTable.deletedAt)));
      const order: Record<string, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };
      const filtered = allClashes
        .filter(c => priority === "all" || c.priority === priority)
        .filter(c => status === "all" || c.status === status)
        .filter(c => {
          if (!search) return true;
          const haystack = [c.description, c.element1].filter(Boolean).join(" ").toLowerCase();
          return haystack.includes(search);
        })
        .sort((a, b) => (order[a.priority ?? ""] ?? 4) - (order[b.priority ?? ""] ?? 4));

      const generatedAt = new Date();
      const title = currentViewLabel(lang, "Clash — Current View", "Choques — Vista actual");
      const reportNumber = report.reportNumber || `Clash-${reportId}`;
      const sourceView = view === "grouped"
        ? currentViewLabel(lang, "Grouped", "Agrupado")
        : currentViewLabel(lang, "Normal", "Normal");
      const filterSummary = [
        `${currentViewLabel(lang, "Project", "Proyecto")}: ${project.name}`,
        `${currentViewLabel(lang, "Report", "Reporte")}: ${reportNumber}`,
        `${currentViewLabel(lang, "Source view", "Vista fuente")}: ${sourceView}`,
        `${currentViewLabel(lang, "Priority", "Prioridad")}: ${priority === "all" ? currentViewLabel(lang, "All priorities", "Todas las prioridades") : priority}`,
        `${currentViewLabel(lang, "Status", "Estado")}: ${clashStatusPdfLabel(status, lang)}`,
        search ? `${currentViewLabel(lang, "Search", "Busqueda")}: ${search}` : "",
        `${currentViewLabel(lang, "Result count", "Cantidad de resultados")}: ${filtered.length}/${allClashes.length}`,
      ].filter(Boolean);
      const contentHash = computeContentHash({
        projectId,
        reportId,
        generatedAt: generatedAt.toISOString(),
        filters: { priority, status, search, view },
        rows: filtered.map(c => ({
          id: c.id,
          clashIdOriginal: c.clashIdOriginal,
          description: c.description,
          priority: c.priority,
          status: c.status,
          discipline1: c.discipline1,
          discipline2: c.discipline2,
          level: c.level,
          floor: c.level,
          assignedToName: c.assignedToName,
          dueDate: c.dueDate,
        })),
      });
      const theme = REPORT_THEMES.clash.coordination;
      const doc = createPdfDocument({ size: "LETTER", layout: "landscape", margin: 40, bufferPages: true, autoFirstPage: true, margins: { top: 40, bottom: 50, left: 40, right: 40 } });

      const M = 40;
      const W = doc.page.width;
      const CW = W - M * 2;
      doc.rect(0, 0, W, 88).fill(theme.dark);
      doc.fontSize(18).font("Helvetica-Bold").fillColor("white").text(title, M, 22, { width: CW });
      doc.fontSize(9).font("Helvetica").fillColor("#BFDBFE")
        .text(`${currentViewLabel(lang, "Generated", "Generado")}: ${generatedAt.toLocaleString("en-US")}`, M, 50, { width: CW });
      doc.fontSize(9).font("Helvetica").fillColor("#BFDBFE")
        .text(`${currentViewLabel(lang, "Prepared by", "Preparado por")}: ${req.user!.fullName ?? ""}`, M, 64, { width: CW });
      doc.y = 108;
      doc.fontSize(12).font("Helvetica-Bold").fillColor(PALETTE.TEXT).text(project.name, M, doc.y);
      doc.moveDown(0.4);
      doc.fontSize(8).font("Helvetica").fillColor(PALETTE.MUTED).text(filterSummary.join(" | "), M, doc.y, { width: CW });
      doc.moveDown(1);

      const cards: Array<[string, string]> = [
        [currentViewLabel(lang, "Visible clashes", "Choques visibles"), String(filtered.length)],
        ["P1", String(filtered.filter(c => c.priority === "P1").length)],
        ["P2", String(filtered.filter(c => c.priority === "P2").length)],
        [currentViewLabel(lang, "Open", "Abiertos"), String(filtered.filter(c => c.status === "open").length)],
      ];
      const cardW = (CW - 24) / 4;
      const cardY = doc.y;
      cards.forEach(([label, value], index) => {
        const x = M + index * (cardW + 8);
        doc.rect(x, cardY, cardW, 44).stroke(PALETTE.LINE);
        doc.fontSize(7).font(PALETTE.FONT_BOLD).fillColor(PALETTE.MUTED).text(label.toUpperCase(), x + 8, cardY + 8, { width: cardW - 16 });
        doc.fontSize(16).font(PALETTE.FONT_BOLD).fillColor(PALETTE.TEXT).text(value, x + 8, cardY + 22, { width: cardW - 16 });
      });
      doc.y = cardY + 62;

      const columns = [
        { label: currentViewLabel(lang, "Priority", "Prioridad"), width: 48, format: (r: any) => r.priority || "-" },
        { label: currentViewLabel(lang, "Viewpoint", "Vista"), width: 70, format: (r: any) => r.clashIdOriginal || "-" },
        { label: currentViewLabel(lang, "Description", "Descripcion"), width: 190, wrap: true, format: (r: any) => r.description || "-" },
        { label: currentViewLabel(lang, "Trade", "Disciplina"), width: 70, format: (r: any) => r.discipline1 || "-" },
        { label: currentViewLabel(lang, "Floor", "Piso"), width: 70, format: (r: any) => r.floor || r.level || "-" },
        { label: currentViewLabel(lang, "Status", "Estado"), width: 80, format: (r: any) => clashStatusPdfLabel(r.status || "open", lang) },
        { label: currentViewLabel(lang, "Responsible", "Responsable"), width: 95, format: (r: any) => r.assignedToName || "-" },
        { label: currentViewLabel(lang, "Deadline", "Fecha limite"), width: 70, format: (r: any) => r.dueDate && !String(r.dueDate).startsWith("1970") ? new Date(r.dueDate).toLocaleDateString("en-US") : "-" },
      ];
      if (filtered.length > 0) {
        const onPageBreak = () => {
          doc.rect(0, 0, W, 25).fill(theme.dark);
          doc.fontSize(8).font("Helvetica-Bold").fillColor("white").text(`${project.name} - ${title}`, M, 8, { width: CW });
          return 35;
        };
        const renderRows = (rows: typeof filtered) => drawTable(doc, {
          x: M,
          startY: doc.y,
          columns,
          rows,
          fontSize: 7,
          headerFontSize: 7,
          rowMinHeight: 26,
          pageBottom: 540,
          onPageBreak,
        });
        if (view === "grouped") {
          const buildings: Record<string, Record<string, Record<string, typeof filtered>>> = {};
          for (const c of filtered) {
            const building = ((c as any).building?.toString().trim()) || currentViewLabel(lang, "Unassigned Building", "Edificio sin asignar");
            const floor = (c.level?.toString().trim()) || currentViewLabel(lang, "Unassigned Floor", "Piso sin asignar");
            const rowStatus = (c.status?.toString().trim()) || "open";
            if (!buildings[building]) buildings[building] = {};
            if (!buildings[building][floor]) buildings[building][floor] = {};
            if (!buildings[building][floor][rowStatus]) buildings[building][floor][rowStatus] = [];
            buildings[building][floor][rowStatus].push(c);
          }
          for (const building of Object.keys(buildings).sort()) {
            const floors = buildings[building];
            const buildingCount = Object.values(floors).reduce((n, statuses) => n + Object.values(statuses).reduce((m, rows) => m + rows.length, 0), 0);
            if (doc.y + 48 > 540) doc.y = onPageBreak();
            doc.rect(M, doc.y, CW, 18).fill(theme.dark);
            doc.fontSize(9).font(PALETTE.FONT_BOLD).fillColor("white").text(`${building} (${buildingCount})`, M + 6, doc.y + 5, { width: CW - 12 });
            doc.y += 22;
            for (const floor of Object.keys(floors).sort()) {
              const statuses = floors[floor];
              const floorCount = Object.values(statuses).reduce((m, rows) => m + rows.length, 0);
              if (doc.y + 42 > 540) doc.y = onPageBreak();
              doc.rect(M, doc.y, CW, 16).fill("#EFF3F8");
              doc.fontSize(8).font(PALETTE.FONT_BOLD).fillColor(PALETTE.TEXT).text(`${floor} (${floorCount})`, M + 6, doc.y + 4, { width: CW - 12 });
              doc.y += 20;
              for (const rowStatus of Object.keys(statuses).sort()) {
                const rows = statuses[rowStatus];
                if (doc.y + 40 > 540) doc.y = onPageBreak();
                doc.fontSize(8).font(PALETTE.FONT_BOLD).fillColor(PALETTE.MUTED).text(`${clashStatusPdfLabel(rowStatus, lang)} (${rows.length})`, M + 6, doc.y, { width: CW - 12 });
                doc.y += 12;
                doc.y = renderRows(rows);
                doc.moveDown(0.4);
              }
            }
          }
        } else {
          renderRows(filtered);
        }
      } else {
        doc.fontSize(11).font("Helvetica").fillColor(PALETTE.MUTED)
          .text(currentViewLabel(lang, "No clashes match the selected current-view filters.", "Ningun choque coincide con los filtros actuales seleccionados."), M, doc.y, { width: CW });
      }
      addPageNumbers(doc, {
        margin: M,
        footerY: 558,
        fingerprintY: 544,
        contentHash,
        companyName: req.user!.companyName || "Company",
        projectName: project.name,
        reportNumber,
        timestamp: generatedAt.toLocaleString("en-US"),
      });
      doc.end();
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName(`${reportNumber} - Clash Current View`)}"`);
      doc.pipe(res);
    } catch (err) {
      console.error("[clash.current_view_pdf_failed]", { name: err instanceof Error ? err.name : "UnknownError" });
      if (!res.headersSent) res.status(500).json({ error: "Clash current-view PDF export failed." });
    }
  },
);

router.get("/projects/:projectId/clash-reports/:reportId", authMiddleware, requireProjectMember(), async (req, res, next) => {
  const reportIdParam = Array.isArray(req.params.reportId) ? req.params.reportId[0] : req.params.reportId;
  if (!/^\d+$/.test(reportIdParam)) {
    return next();
  }
  const projectId = Number(req.params.projectId);
  const reportId = Number(reportIdParam);
  try {
    const [report] = await db.select().from(clashReportsTable)
      .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)));
    if (!report) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    let clashes = await db.select().from(clashesTable).where(and(clashScopeWhere(projectId, reportId), isNull(clashesTable.deletedAt)));
    const { priority, status, discipline } = req.query;
    if (typeof priority === "string" && priority !== "all") clashes = clashes.filter(c => c.priority === priority);
    if (typeof status === "string" && status !== "all") clashes = clashes.filter(c => c.status === status);
    if (typeof discipline === "string" && discipline !== "all") clashes = clashes.filter(c => c.discipline1 === discipline);
    res.json({ report, clashes });
  } catch (err) {
    res.status(500).json({ error: "fetch_failed", message: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/projects/:projectId/clash-reports/:reportId/rerank",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const reportId = Number(req.params.reportId);
    try {
      const [report] = await db.select().from(clashReportsTable)
        .where(clashReportScopeWhere(projectId, reportId));
      if (!report) { res.status(404).json({ error: "not_found" }); return; }
      const clashes = await db.select().from(clashesTable)
        .where(and(clashScopeWhere(projectId, reportId),isNull(clashesTable.deletedAt))).orderBy(asc(clashesTable.id));
      console.log("[rerank] Report ID:", reportId, "Clashes found:", clashes.length);
      if (clashes.length === 0) {
        res.status(400).json({ error: "no_clashes", message: `No clashes found for report ${reportId}. Found 0 rows.` });
        return;
      }
      const clashList = clashes.map(c => ({
        clashIdOriginal: c.clashIdOriginal,
        description: c.description,
        element1: c.element1,
        element2: c.element2,
        discipline1: c.discipline1,
        level: c.level,
      }));
      try {
        const anthropic = await getAnthropicClientForUser({
          userId: req.user!.userId,
          projectId,
          feature: "clash_report_rerank",
        });
        await rankClashesWithAI(reportId, projectId, clashList, anthropic, {
          projectId,
          userId: req.user!.userId,
          userFullName: req.user!.fullName ?? "",
          userCompanyName: req.user!.companyName ?? "",
          actionType: "rerank",
          entityType: "clash_report",
          entityId: reportId,
          details: `Re-ranked clash report ${reportId} - AI assigned priorities to ${clashes.length} clashes`,
        });
        const updated = await db.select().from(clashReportsTable).where(clashReportScopeWhere(projectId, reportId));
        res.json({ message: "Re-ranking complete", total_clashes: clashes.length, report: updated[0] });
      } catch (err) {
        if (sendAiUsageError(res, err)) return;
        console.error("[rerank] FAILED:", err);
        res.status(500).json({ error: "rerank_failed", message: err instanceof Error ? err.message : String(err) });
      }
    } catch (err) {
      if (sendAiUsageError(res, err)) return;
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

router.patch("/projects/:projectId/clash-reports/:reportId/clashes/:clashId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const reportId = Number(req.params.reportId);
  const clashId = Number(req.params.clashId);
  try {
    const allowed: Record<string, any> = {};
    const { status, resolutionNotes, assignedToName, assignedToEmail, dueDate,
            clashIdOriginal, description, element1, element2, discipline1, level, priority } = req.body ?? {};
    if (status !== undefined) {
      const normalizedStatus = String(status).trim().toLowerCase();
      if (!["open", "in_progress", "resolved", "closed"].includes(normalizedStatus)) {
        res.status(422).json({ error: "invalid_status", message: "Issue status must be open, in_progress, resolved, or closed." });
        return;
      }
      allowed.status = normalizedStatus;
    }
    if (resolutionNotes !== undefined) allowed.resolutionNotes = resolutionNotes;
    if (assignedToName !== undefined) allowed.assignedToName = assignedToName;
    if (assignedToEmail !== undefined) allowed.assignedToEmail = assignedToEmail;
    if (dueDate !== undefined) allowed.dueDate = dueDate ? new Date(dueDate) : null;
    if (clashIdOriginal !== undefined) allowed.clashIdOriginal = clashIdOriginal;
    if (description !== undefined) allowed.description = description;
    if (element1 !== undefined) allowed.element1 = element1;
    if (element2 !== undefined) allowed.element2 = element2;
    if (discipline1 !== undefined) allowed.discipline1 = discipline1;
    if (level !== undefined) allowed.level = level;
    if (priority !== undefined) allowed.priority = priority;
    allowed.updatedAt = new Date();
    const result = await db.transaction(async tx => {
      const [before] = await tx.select().from(clashesTable).where(clashScopeWhere(projectId, reportId, clashId));
      if (!before) return null;
      const [updated] = await tx.update(clashesTable).set(allowed)
        .where(clashScopeWhere(projectId, reportId, clashId)).returning();
      await tx.insert(activityLogTable).values({
        projectId, userId: req.user!.userId,
        userFullName: req.user!.fullName ?? "", userCompanyName: req.user!.companyName ?? "",
        actionType: "update", entityType: "clash", entityId: clashId,
        details: JSON.stringify({ before, after: updated, reportId }),
      });
      return updated;
    });
    if (!result) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "update_failed", message: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/projects/:projectId/clash-reports/:reportId/clashes",
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    const reportId = Number(req.params.reportId);
    try {
      const [report] = await db.select().from(clashReportsTable)
        .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)));
      if (!report) { res.status(404).json({ error: "not_found" }); return; }
      const body = req.body ?? {};
      const clash=await db.transaction(async transaction=>{
      const [clash] = await transaction.insert(clashesTable).values({
        clashReportId: reportId,
        projectId,
        clashIdOriginal: body.clashIdOriginal ?? null,
        description: body.description ?? null,
        element1: body.element1 ?? null,
        element2: body.element2 ?? null,
        discipline1: body.discipline1 ?? null,
        level: body.level ?? null,
        status: "open",
        priority: body.priority ?? null,
      }).returning();
      await transaction.update(clashReportsTable)
        .set({ totalClashes: sql`coalesce(${clashReportsTable.totalClashes},0)+1` })
        .where(clashReportScopeWhere(projectId, reportId));
      await transaction.insert(activityLogTable).values({projectId,userId:req.user!.userId,userFullName:req.user!.fullName??"",userCompanyName:req.user!.companyName??"",actionType:"create",entityType:"clash",entityId:clash.id,details:JSON.stringify({reportId,after:clash})});
      return clash;
      });
      res.status(201).json(clash);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

router.patch("/projects/:projectId/clash-reports/:reportId/rename", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const reportId = Number(req.params.reportId);
  try {
    const updates: Record<string, any> = { updatedAt: new Date() };
    if (req.body.fileName !== undefined) updates.fileName = req.body.fileName;
    if (req.body.reportNumber !== undefined) updates.reportNumber = req.body.reportNumber;
    const [updated] = await db.update(clashReportsTable)
      .set(updates)
      .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)))
      .returning();
    if (!updated) { res.status(404).json({ error: "not_found" }); return; }
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.delete("/projects/:projectId/clash-reports/:reportId", authMiddleware, requirePermission("admin", "write"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const reportId = Number(req.params.reportId);
  const reason = typeof req.body?.reason === "string"
    ? req.body.reason.trim().slice(0, 2000) || null
    : null;
  try {
    const [report] = await db.select().from(clashReportsTable).where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)));
    if (!report) { res.status(404).json({ error: "not_found" }); return; }
    await db.transaction(async transaction=>{
    await transaction.delete(clashesTable).where(clashScopeWhere(projectId, reportId));
    await transaction.delete(clashReportsTable).where(clashReportScopeWhere(projectId, reportId));
    await transaction.insert(activityLogTable).values({
      projectId,
      userId: req.user!.userId,
      userFullName: req.user!.fullName ?? "",
      userCompanyName: req.user!.companyName ?? "",
      actionType: "delete",
      entityType: "clash_report",
      entityId: reportId,
      details: JSON.stringify({
        reason,
        fileName: report.fileName,
        reportNumber: report.reportNumber,
        totalClashes: report.totalClashes,
      }),
    });
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "delete_failed", message: err instanceof Error ? err.message : String(err) });
  }
});

router.get("/projects/:projectId/clash-reports/:reportId/pdf",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const userId = req.user!.userId;
    const projectId = Number(req.params.projectId);
    const reportId = Number(req.params.reportId);
    try {
      const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      if (!project) { res.status(404).json({ error: "Project not found" }); return; }

      const [user] = await db.select({
        fullName: usersTable.fullName,
        email: usersTable.email,
        companyName: companiesTable.name,
      }).from(usersTable)
        .leftJoin(companiesTable, eq(companiesTable.id, usersTable.companyId))
        .where(eq(usersTable.id, userId));

      const { logoBase64, logoType } = await getCompanyLogo(userId);

      const [report] = await db.select().from(clashReportsTable)
        .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)));
      if (!report) { res.status(404).json({ error: "Report not found" }); return; }

      const clashes = await db.select().from(clashesTable)
        .where(clashScopeWhere(projectId, reportId));

      clashes.sort((a, b) => {
        const order: Record<string, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };
        return (order[a.priority ?? ""] ?? 4) - (order[b.priority ?? ""] ?? 4);
      });
      const doc = createPdfDocument({ size: "LETTER", layout: "landscape", margin: 40, bufferPages: true, autoFirstPage: true, margins: { top: 40, bottom: 50, left: 40, right: 40 } });
      const title = `${report.reportNumber || `Clash-${reportId}`} - Clash Coordination Report`;
      const reportTheme = REPORT_THEMES.clash.coordination;

      const W = doc.page.width;
      const M = 40;
      const CW = W - M * 2;

      // -- COVER PAGE ------------------------------------------------------
      // Dark header bar
      doc.rect(0, 0, W, 135).fill(reportTheme.dark);

      const leftHeaderW=CW*0.52-12;
      const rightHeaderX=M+CW*0.52+8;
      const rightHeaderW=W-M-rightHeaderX;
      const companyName=user?.companyName??"Company";
      const drawCompany=(x:number,width:number,maximumSize:number)=>{
        let size=maximumSize;doc.font("Helvetica-Bold").fontSize(size).fillColor("white");
        while(size>9&&doc.widthOfString(companyName)>width){size--;doc.fontSize(size);}
        doc.text(companyName,x,20,{width,height:38,lineBreak:true,ellipsis:true});
      };
      if(logoBase64&&logoType){
        try{doc.image(logoBase64,M,15,{height:40,fit:[110,40]});drawCompany(M+120,leftHeaderW-120,18);}
        catch{drawCompany(M,leftHeaderW,24);}
      }else drawCompany(M,leftHeaderW,24);
      doc.fontSize(12).font("Helvetica-Bold").fillColor("white")
        .text(title,rightHeaderX,20,{align:"right",width:rightHeaderW,height:36,lineBreak:true,ellipsis:true});
      // Separator line
      doc.moveTo(M, 62).lineTo(W - M, 62).strokeColor("#4B7EC8").lineWidth(0.5).stroke();

      // Prepared by and date
      doc.fontSize(9).font("Helvetica").fillColor("#BFDBFE")
        .text(`Prepared by: ${user?.fullName ?? ""}`, M, 70,{width:leftHeaderW,lineBreak:false,ellipsis:true});
      doc.fontSize(9).font("Helvetica").fillColor("#BFDBFE")
        .text(new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }), M, 84);
      doc.fontSize(9).font("Helvetica").fillColor("#BFDBFE")
        .text(user?.email ?? "", rightHeaderX, 70, { align: "right", width: rightHeaderW,lineBreak:false,ellipsis:true });

      // Powered by - very subtle bottom right
      doc.fontSize(7.5).font("Helvetica").fillColor("#7BA4C8")
        .text("Powered by BIMLog | IgniteSmart.ai", M, 112, { align: "right", width: CW });

      // Project info band
      doc.rect(0, 135, W, 45).fill("#F0F4F8");

      // Project info section
      doc.fontSize(18).font("Helvetica-Bold").fillColor(reportTheme.dark)
        .text(project.name, M, 143);
      doc.fontSize(10).font("Helvetica").fillColor("#6B7280")
        .text(`Project Code: ${project.code}  |  Source: ${report.fileName}  |  Total Clashes: ${report.totalClashes}`, M, 165);

      doc.y = 198;

      const rankingConfirmed=report.status==="complete"&&[report.p1Count,report.p2Count,report.p3Count,report.p4Count].every(value=>typeof value==="number"&&Number.isFinite(value));
      doc.fontSize(13).font("Helvetica-Bold").fillColor("#111827").text(rankingConfirmed?"Executive Summary":"Executive Summary (ranking not confirmed)", M, doc.y);
      doc.moveDown(0.5);

      const cardY = doc.y;
      const cardW = (CW - 30) / 4;
      const cards = [
        { label: "P1 CRITICAL", value: report.p1Count, bg: "#FEE2E2", text: "#DC2626", border: "#FECACA" },
        { label: "P2 THIS WEEK", value: report.p2Count, bg: "#FEF3C7", text: "#D97706", border: "#FDE68A" },
        { label: "P3 MONITOR", value: report.p3Count, bg: "#FEF9C3", text: "#CA8A04", border: "#FDE68A" },
        { label: "P4 LOW", value: report.p4Count, bg: "#F3F4F6", text: "#6B7280", border: "#E5E7EB" },
      ];
      cards.forEach((card, i) => {
        const x = M + i * (cardW + 10);
        doc.rect(x, cardY, cardW, 70).fillAndStroke(card.bg, card.border);
        doc.fontSize(28).font("Helvetica-Bold").fillColor(card.text)
          .text(rankingConfirmed?String(card.value):"-", x, cardY + 10, { width: cardW, align: "center" });
        doc.fontSize(8).font("Helvetica-Bold").fillColor(card.text)
          .text(card.label, x, cardY + 46, { width: cardW, align: "center" });
      });

      doc.y = cardY + 85;

      if (report.aiSummary) {
        doc.rect(M, doc.y, CW, 40).fill("#EFF6FF");
        doc.fontSize(10).font("Helvetica").fillColor("#1E40AF")
          .text(`AI Assessment: ${report.aiSummary}`, M + 10, doc.y + 8, { width: CW - 20 });
        doc.y += 50;
      }

      doc.moveDown(0.5);

      doc.fontSize(9).font("Helvetica").fillColor("#6B7280")
        .text(`Report prepared by ${user?.fullName ?? "Unknown"} on ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`, M);
      doc.moveDown(0.3);
      doc.moveTo(M, doc.y).lineTo(W - M, doc.y).strokeColor("#E5E7EB").lineWidth(1).stroke();
      doc.moveDown(0.5);

      doc.fontSize(13).font("Helvetica-Bold").fillColor("#111827").text("Clash Register", M);
      doc.moveDown(0.5);

      const cols = [
        { label: "Priority", w: 48 },
        { label: "Viewpoint", w: 60 },
        { label: "Description", w: 170 },
        { label: "Hold Ups", w: 80 },
        { label: "Trade", w: 55 },
        { label: "Floor", w: 70 },
        { label: "Status", w: 65 },
        { label: "Responsible", w: 80 },
        { label: "Deadline", w: 65 },
      ];

      const drawTableHeader = () => {
        const hY = doc.y;
        doc.rect(M, hY, CW, 18).fill(reportTheme.primary);
        let x = M;
        cols.forEach(col => {
          doc.fontSize(7).font("Helvetica-Bold").fillColor("white")
            .text(col.label.toUpperCase(), x + 3, hY + 5, { width: col.w - 6 });
          x += col.w;
        });
        doc.y = hY + 20;
      };

      drawTableHeader();

      const P_COLORS_PDF: Record<string, { bg: string; text: string }> = {
        P1: { bg: "#FEE2E2", text: "#DC2626" },
        P2: { bg: "#FEF3C7", text: "#D97706" },
        P3: { bg: "#FEF9C3", text: "#CA8A04" },
        P4: { bg: "#F3F4F6", text: "#6B7280" },
      };

      clashes.forEach((c, idx) => {
        const rowH = 26;
        if (doc.y + rowH > 530) {
          doc.addPage();
          doc.rect(0, 0, W, 25).fill(reportTheme.dark);
          const pageDate = new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
          doc.fontSize(8).font("Helvetica-Bold").fillColor("white")
            .text(`${user?.companyName ?? ""} | ${project.name} (${project.code}) - Clash Coordination Report`, M, 8, { width: CW - 100 });
          doc.fontSize(8).font("Helvetica").fillColor("#93C5FD")
            .text(pageDate, M, 8, { align: "right", width: CW });
          doc.y = 35;
          drawTableHeader();
        }

        const rY = doc.y;
        const rowBg = idx % 2 === 0 ? "white" : "#F9FAFB";
        doc.rect(M, rY, CW, rowH).fill(rowBg);

        let x = M;
        const pColor = P_COLORS_PDF[c.priority ?? ""] ?? { bg: "#F3F4F6", text: "#6B7280" };
        doc.rect(x + 2, rY + 4, 38, 14).fill(pColor.bg);
        doc.fontSize(8).font("Helvetica-Bold").fillColor(pColor.text)
          .text(c.priority ?? "-", x + 2, rY + 7, { width: 38, align: "center" });
        x += cols[0].w;

        const vals = [
          c.clashIdOriginal ?? "-",
          c.description ?? "-",
          c.element1 ?? "-",
          c.discipline1 ?? "-",
          c.level ?? "-",
          c.status ?? "-",
          c.assignedToName ?? "-",
          c.dueDate && !String(c.dueDate).startsWith("1970") ? new Date(c.dueDate).toLocaleDateString() : "-",
        ];
        vals.forEach((val, i) => {
          const colW = cols[i + 1].w - 4;
          const text = String(val);
          doc.fontSize(7).font("Helvetica").fillColor("#111827")
            .text(text, x + 2, rY + 4, { width: colW, height: rowH - 6, ellipsis: true, lineBreak: false });
          x += cols[i + 1].w;
        });

        doc.rect(M, rY, CW, rowH).stroke("#E5E7EB");
        doc.y = rY + rowH;

        if (c.resolutionNotes) {
          const nY = doc.y;
          doc.rect(M, nY, CW, 16).fill("#F0F9FF");
          doc.fontSize(7).font("Helvetica").fillColor("#1E40AF")
            .text(`Note: ${c.resolutionNotes.slice(0, 120)}`, M + 5, nY + 4, { width: CW - 10 });
          doc.y = nY + 18;
        }
      });

      console.log("[pdf-debug] page.width:", doc.page.width, "page.height:", doc.page.height, "margins:", doc.page.margins);
      const range = doc.bufferedPageRange();
      const footerDate = new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
      const footerReportNum = report.reportNumber ? `${report.reportNumber} | ` : "";
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        doc.fontSize(7).font("Helvetica").fillColor("#9CA3AF")
          .text(
            `${user?.companyName ?? ""} | ${project.name} | ${footerReportNum}${footerDate} | Page ${i + 1} of ${range.count} | Powered by BIMLog | IgniteSmart.ai`,
            M, 560, { align: "center", width: CW, lineBreak: false }
          );
      }

      doc.end();
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportFileName(title)}"`);
      doc.pipe(res);
    } catch (err) {
      console.error("[clash-pdf] FAILED:", err);
      res.status(500).json({ error: err instanceof Error ? err.message : "Internal server error" });
    }
  }
);

// -- DELETE individual clash (soft delete) -------------------------------------
router.delete("/projects/:projectId/clash-reports/:reportId/clashes/:clashId",
  authMiddleware, requirePermission("admin", "write"), async (req, res) => {
    const projectId = Number(req.params.projectId);
    const reportId = Number(req.params.reportId);
    const clashId = Number(req.params.clashId);
    const reason = (req.body?.reason as string | undefined) ?? null;
    try {
      const [report] = await db.select({ id: clashReportsTable.id, projectId: clashReportsTable.projectId })
        .from(clashReportsTable)
        .where(and(eq(clashReportsTable.id, reportId), eq(clashReportsTable.projectId, projectId)));
      if (!report) { res.status(404).json({ error: "report_not_found" }); return; }

      const [existing] = await db.select().from(clashesTable)
        .where(clashScopeWhere(projectId, reportId, clashId));
      if (!existing) { res.status(404).json({ error: "not_found" }); return; }

      await db.transaction(async transaction=>{
      await transaction.update(clashesTable)
        .set({ deletedAt: new Date(), deleteReason: reason })
        .where(clashScopeWhere(projectId, reportId, clashId));

      await transaction.delete(linkedItemsTable).where(and(
        eq(linkedItemsTable.projectId, projectId),
        or(
          and(eq(linkedItemsTable.fromType, "clash"), eq(linkedItemsTable.fromId, clashId)),
          and(eq(linkedItemsTable.toType, "clash"), eq(linkedItemsTable.toId, clashId)),
        ),
      ));

      await transaction.insert(activityLogTable).values({
        projectId, userId: req.user!.userId,
        userFullName: req.user!.fullName ?? "",
        userCompanyName: req.user!.companyName ?? "",
        actionType: "delete", entityType: "clash", entityId: clashId,
        details: JSON.stringify({ reason, clashIdOriginal: existing.clashIdOriginal, description: existing.description }),
      });

      await transaction.insert(agentInsightsTable).values({
        projectId, agentType: "clash", entityType: "clash", entityId: clashId,
        insightType: "delete_pattern",
        message: `Clash ${existing.clashIdOriginal ?? clashId} deleted: ${reason ?? "no reason"}`,
        recommendation: "Review delete reason for false-positive clashes or workflow issues.",
        severity: "info",
      });
      });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

router.post("/projects/:projectId/clash-reports/plugin-sync",
  (req, _res, next) => {
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
    try {
      if (req.body && typeof req.body === "object" && !Array.isArray(req.body) && req.body.clashes === undefined) {
        const keys = Object.keys(req.body);
        if (keys.length === 1 && (req.body as Record<string, unknown>)[keys[0]] === "" && keys[0].trim().startsWith("{")) {
          req.body = JSON.parse(keys[0]);
          console.log("[plugin-sync] recovered body from urlencoded key");
        }
      }
      if (req.body?.clashes === undefined && raw && raw.length) {
        const text = raw.toString("utf8").replace(/^\uFEFF/, "").trim();
        if (text.startsWith("{") || text.startsWith("[")) {
          try {
            req.body = JSON.parse(text);
            console.log("[plugin-sync] recovered body from raw bytes");
          } catch (parseErr) {
            const pos = (() => {
              const m = /position (\d+)/.exec(parseErr instanceof Error ? parseErr.message : "");
              return m ? Number(m[1]) : -1;
            })();
            if (pos >= 0) {
              console.error("[plugin-sync] malformed JSON near position", pos, "snippet:",
                JSON.stringify(text.slice(Math.max(0, pos - 40), pos + 40)));
            }
            const { repaired, fixes } = repairPluginJson(text);
            if (fixes > 0) {
              req.body = JSON.parse(repaired);
              console.warn("[plugin-sync] repaired", fixes, "JSON syntax defect(s) (locale decimal commas / trailing / double commas) from plugin payload");
            } else {
              throw parseErr;
            }
          }
        }
      }
    } catch (e) {
      console.error("[plugin-sync] body recovery failed:", e instanceof Error ? e.message : String(e));
    }
    console.log("[plugin-sync] hit - auth:", req.headers.authorization ? "PRESENT" : "MISSING",
      "content-type:", req.headers["content-type"] ?? "(none)",
      "content-length:", req.headers["content-length"] ?? "(none)",
      "rawBody bytes:", raw?.length ?? 0,
      "body keys:", req.body && typeof req.body === "object" ? Object.keys(req.body).slice(0, 10) : typeof req.body,
      "clashes:", Array.isArray(req.body?.clashes) ? req.body.clashes.length : "undefined",
      "first fingerprint:", req.body?.clashes?.[0]?.fingerprint);
    next();
  },
  authMiddleware,
  requirePermission("admin", "write"),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const clashes: any[] = Array.isArray(req.body?.clashes) ? req.body.clashes : [];
      if (clashes.length === 0) {
        res.status(400).json({ error: "no_clashes", message: "Request body must include a non-empty clashes array" });
        return;
      }
      for(const row of clashes){
        if(!row||typeof row!=="object"||Array.isArray(row)||![row.fingerprint,row.clashId,row.name,row.description].some(value=>(typeof value==="string"&&value.trim())||(typeof value==="number"&&Number.isFinite(value)))||["distance","positionX","positionY","positionZ"].some(key=>row[key]!==undefined&&row[key]!==null&&row[key]!==""&&!Number.isFinite(Number(row[key])))){
          res.status(422).json({error:"invalid_clash_snapshot",message:"Every clash must have an identity or description and finite supplied coordinates. No rows were synchronized."});return;
        }
        if([row.projectId,req.body?.projectId].some(value=>value!==undefined&&Number(value)!==projectId)){res.status(409).json({error:"clash_snapshot_project_mismatch",message:"Every supplied project ID must match the destination. No rows were synchronized."});return;}
      }

      const response = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bimlog-plugin-sync'),${projectId})`);
      const today = new Date().toISOString().slice(0, 10);
      const reportName = `Plugin Sync - ${today}`;

      let [report] = await tx.select().from(clashReportsTable)
        .where(and(eq(clashReportsTable.projectId, projectId), eq(clashReportsTable.fileName, reportName)));

      if (!report) {
        const existingReports = await tx.select({ reportNumber: clashReportsTable.reportNumber }).from(clashReportsTable).where(eq(clashReportsTable.projectId, projectId));
        const [project] = await tx.select({ code: projectsTable.code }).from(projectsTable).where(eq(projectsTable.id, projectId));
        const usedNums = new Set(existingReports.map(r => r.reportNumber).filter(Boolean));
        let seqNum = existingReports.length + 1;
        let autoNum = `${project?.code ?? "PRJ"}-CR-${String(seqNum).padStart(3, "0")}`;
        while (usedNums.has(autoNum)) {
          seqNum++;
          autoNum = `${project?.code ?? "PRJ"}-CR-${String(seqNum).padStart(3, "0")}`;
        }
        [report] = await tx.insert(clashReportsTable).values({
          projectId,
          uploadedById: req.user!.userId,
          fileName: reportName,
          format: "plugin",
          totalClashes: 0,
          status: "complete",
          reportNumber: autoNum,
        }).returning();
      }

      let created = 0;
      let updated = 0;
      let fingerprinted = 0;
      const results:Array<{id:number;reportId:number;status:string|null;fingerprint:string|null;created:boolean}>=[];
      const now = new Date();

      for (const c of clashes) {
        const fingerprint = c.fingerprint ? String(c.fingerprint) : null;
        if (fingerprint) fingerprinted++;

        const toNum = (v: any) => (v === undefined || v === null || v === "" || isNaN(Number(v)) ? null : Number(v));

        let existing: typeof clashesTable.$inferSelect | undefined;
        if (fingerprint) {
          [existing] = await tx.select().from(clashesTable)
            .where(and(eq(clashesTable.projectId, projectId), eq(clashesTable.fingerprint, fingerprint), sql`EXISTS (SELECT 1 FROM clash_reports r WHERE r.id=${clashesTable.clashReportId} AND r.project_id=${projectId})`));
        }

        if (existing) {
          const [saved]=await tx.update(clashesTable)
            .set({ status: c.status ?? existing.status, lastPluginSyncAt: now, updatedAt: now, deletedAt: null, deleteReason: null })
            .where(eq(clashesTable.id, existing.id)).returning({id:clashesTable.id,reportId:clashesTable.clashReportId,status:clashesTable.status});
          results.push({...saved,fingerprint,created:false});
          updated++;
        } else {
          const [saved]=await tx.insert(clashesTable).values({
            clashReportId: report.id,
            projectId,
            clashIdOriginal: c.clashId != null ? String(c.clashId) : null,
            name: c.name ?? null,
            description: c.description ?? null,
            status: c.status ?? "open",
            testName: c.testName ?? null,
            element1Layer: c.element1Layer ?? null,
            element2Layer: c.element2Layer ?? null,
            element1Id: c.element1Id != null ? String(c.element1Id) : null,
            element2Id: c.element2Id != null ? String(c.element2Id) : null,
            gridLocation: c.gridLocation ?? null,
            distance: toNum(c.distance),
            positionX: toNum(c.positionX),
            positionY: toNum(c.positionY),
            positionZ: toNum(c.positionZ),
            priority: c.priority ?? null,
            fingerprint,
            discipline1: c.trade1 ?? null,
            discipline2: c.trade2 ?? null,
            lastPluginSyncAt: now,
          }).returning({id:clashesTable.id,reportId:clashesTable.clashReportId,status:clashesTable.status});
          results.push({...saved,fingerprint,created:true});
          created++;
        }
      }

      let total=0;
      for(const reportId of new Set([report.id,...results.map(row=>row.reportId)])){
        const [counts]=await tx.select({count:sql<number>`count(*)::int`,p1Count:sql<number>`count(*) filter (where ${clashesTable.priority}='P1')::int`,p2Count:sql<number>`count(*) filter (where ${clashesTable.priority}='P2')::int`,p3Count:sql<number>`count(*) filter (where ${clashesTable.priority}='P3')::int`,p4Count:sql<number>`count(*) filter (where ${clashesTable.priority}='P4')::int`}).from(clashesTable).where(and(eq(clashesTable.projectId,projectId),eq(clashesTable.clashReportId,reportId),isNull(clashesTable.deletedAt)));
        await tx.update(clashReportsTable).set({totalClashes:counts.count,p1Count:counts.p1Count,p2Count:counts.p2Count,p3Count:counts.p3Count,p4Count:counts.p4Count,updatedAt:now}).where(and(eq(clashReportsTable.id,reportId),eq(clashReportsTable.projectId,projectId)));
        if(reportId===report.id)total=counts.count;
      }

      await tx.insert(activityLogTable).values({
        projectId,
        userId: req.user!.userId,
        userFullName: req.user!.fullName ?? "",
        userCompanyName: req.user!.companyName ?? "",
        actionType: "plugin_sync",
        entityType: "clash_report",
        entityId: report.id,
        details: `Plugin sync (${reportName}): ${created} created, ${updated} updated, ${fingerprinted} fingerprinted`,
      });

      return { projectId, reportId:report.id, created, updated, fingerprinted, totalClashes:total, results, syncToken: now.toISOString(), message: "Sync complete" };
      });
      console.log("[plugin-sync] sending response:", JSON.stringify(response));
      res.json(response);
    } catch (err) {
      res.status(500).json({ error: "plugin_sync_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

router.get("/projects/:projectId/clash-reports/plugin-pull",
  authMiddleware,
  requireProjectMember(),
  async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const rows = await db.select({clash:clashesTable}).from(clashesTable)
        .innerJoin(clashReportsTable,and(eq(clashReportsTable.id,clashesTable.clashReportId),eq(clashReportsTable.projectId,projectId)))
        .where(and(
          eq(clashesTable.projectId, projectId),
          isNull(clashesTable.deletedAt),
          sql`${clashesTable.fingerprint} IS NOT NULL`,
          sql`length(trim(${clashesTable.fingerprint})) > 0`,
          sql`${clashesTable.lastPluginSyncAt} IS NOT NULL`,
          sql`${clashesTable.updatedAt} > ${clashesTable.lastPluginSyncAt}`,
        ));

      // BIMLog clash statuses: open, follow_up, waiting_design, in_progress, approved, resolved, wont_fix.
      // Only resolved/approved are "done" in Navisworks; every still-open state maps to Active so it
      // keeps appearing in future Navisworks clash runs. "open" is BIMLog's Active state.
      const toNavisworksStatus = (s: string | null): string => {
        switch (s) {
          case "resolved": return "Resolved";
          case "approved": return "Approved";
          case "new": return "New";
          default: return "Active";
        }
      };

      const clashes = rows.map(({clash:r}) => ({
        reportId:r.clashReportId,
        clashServerId:r.id,
        clashId: r.clashIdOriginal,
        fingerprint: r.fingerprint,
        newStatus: toNavisworksStatus(r.status),
        resolvedBy: r.assignedToName,
        notes: r.resolutionNotes,
      }));

      res.setHeader("Cache-Control","private, no-store");
      res.setHeader("X-BIMLog-Project-Id",String(projectId));
      res.json(clashes);
    } catch (err) {
      res.status(500).json({ error: "plugin_pull_failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
);

export default router;


