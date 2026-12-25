import { uploadLimitError, parseProfileBody } from "./middlewares/profile-body";
﻿import express, {
  type Express,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import cors from "cors";
import session from "express-session";
import router from "./routes";
import { startOverdueNotifier } from "./lib/overdue-notifier";
import {
  ensureTelegramProductConversationSchema,
  startTelegramProductWorker,
} from "./lib/telegram-product";
import {
  ensureTelegramProductDeliverySchema,
  recoverAbandonedDeliveryAttempts,
} from "./lib/telegram-product-delivery";
import {
  ensureTelegramNotificationSchema,
  recoverNotificationOutbox,
  startNotificationOutboxWorker,
} from "./lib/telegram-product-notifications";
import {
  ensureTelegramRfiNotificationSchema,
  startRfiNotificationWorker,
} from "./lib/telegram-rfi-notifications";
import { ensureAiControlPlaneSchema } from "./lib/ai-control-plane-migration";
import { startFeatureCatalogMigration } from "./lib/feature-catalog-migration";
import { startFeaturePolicyMigration } from "./lib/feature-policy-migration";
import { startFinancialControlMigration } from "./lib/financial-control-migration";
import { startCommercialEntitlementMigration } from "./lib/commercial-entitlement";
import { startCompanyProviderApprovalMigration } from "./lib/provider-governance";
import { startFinancialBudgetMigration } from "./lib/financial-budget-migration";
import { startFinancialContractMigration } from "./lib/financial-contract-migration";
import {
  startJobIntakeMigration,
  waitForJobIntakeMigration,
} from "./lib/job-intake-migration";
import {
  startProjectInvitationMigration,
  waitForProjectInvitationMigration,
} from "./lib/project-invitation-migration";
import {
  startTeamResourcePlanningMigration,
  waitForTeamResourcePlanningMigration,
} from "./lib/team-resource-planning-migration";
import { startContractItemWorkflowMigration } from "./lib/contract-item-workflow-migration";
import {
  startGenericApuPersistenceMigration,
  waitForGenericApuPersistenceMigration,
} from "./lib/generic-apu-persistence-migration";
import { synchronizeLivingBriefMirror } from "./lib/living-brief-mirror";
import {
  ensureLivingBriefGateSchema,
  ensureLivingBriefMirrorSchema,
} from "./lib/living-brief-migration";
import { startCoordinatorSavedViewMigration } from "./lib/coordinator-saved-view-migration";
import { startCoordinatorBulkActionMigration } from "./lib/coordinator-bulk-action-migration";
import { ensureProcoreRfiImportSchema } from "./lib/procore-rfi-import-migration";
import { pool } from "@workspace/db";
import { ensureFeedbackSchema } from "./lib/feedback-schema-migration";
import { startFeedbackNotificationWorker } from "./lib/feedback-notification-worker";
import {
  startFeedbackScanWorker,
  verifyFeedbackScannerStartup,
} from "./lib/feedback-scan-worker";
import {
  startFeedbackBackupWorker,
  verifyFeedbackBackupStartup,
} from "./lib/feedback-backup-worker";
import { startFeedbackPackageSnapshotWorker } from "./lib/feedback-package-worker";
import { startFeedbackTelegramDeliveryWorker } from "./lib/feedback-telegram-worker";
import { storage as feedbackStorage } from "./lib/storage-adapter";
import { ensureLensNextPublishingSchema } from "./lib/lens-next-publishing";
import { ensureLensNextRevitNavigationSchema } from "./lib/lens-next-revit-navigation";
import { ensureLensIssueViewpointsSchema } from "./lib/lens-issue-viewpoints-migration";
import { startEnterpriseIdentityMigration, waitForEnterpriseIdentityMigration } from "./lib/enterprise-identity-migration";
import { ensureCompanyMasterCatalogSchema } from "./lib/company-master-catalog-migration";
import { ensureWorkflowGovernancePolicySchema } from "./lib/workflow-governance-policy-migration";
import { ensureConnectorFoundationSchema } from "./lib/connector-foundation-migration";
import { ensureDeliveryWorkflowRuntimeSchema } from "./lib/delivery-workflow-template-migration";
import { ensureCoordinationKnowledgeSchema } from "./lib/coordination-knowledge-migration";
import { ensureEdtEngineSchema } from "./lib/edt-engine-migration";
import { requestDiagnostics } from "./middlewares/request-diagnostics";
import { authMiddleware, requirePermission } from "./middlewares/auth";
import { governedCorsOptions, resolveSessionSecret, securityHeaders } from "./lib/runtime-security";
import { startOnboardingMigration } from "./lib/onboarding-migration";
import { startCommercialSubscriptionMigration } from "./lib/commercial-subscription-migration";
import { ensureLaunchConfigurationSchema } from "./lib/launch-configuration-migration";

const ENV_MODE =
  process.env.REPLIT_DEPLOYMENT === "1" ? "PRODUCTION" : "DEVELOPMENT";
// The banner MUST reflect the ACTUAL runtime connection, which is always
// PROD_DATABASE_URL (Neon). Do NOT use PGHOST/PGDATABASE — those point at the
// unused Replit built-in heliumdb and previously made this banner lie about the
// real database, causing false "data loss" diagnoses.
let DATABASE_CONFIGURED = false;
try {
  const dbUrl = new URL(process.env.PROD_DATABASE_URL ?? "");
  DATABASE_CONFIGURED = Boolean(dbUrl.hostname && dbUrl.pathname.replace(/^\//, ""));
} catch {
  // PROD_DATABASE_URL missing/unparseable — lib/db already fails loud on boot.
}

console.log("========================================");
console.log(`[ENV] MODE: ${ENV_MODE}`);
console.log(`[ENV] DATABASE: ${DATABASE_CONFIGURED ? "configured" : "unavailable"}`);
console.log(`[ENV] NODE_ENV: ${process.env.NODE_ENV || "not set"}`);
console.log("========================================");

const app: Express = express();

// PostgreSQL DDL takes table and catalog locks whose acquisition order varies
// between migrations. Starting every schema initializer at module evaluation
// allowed independent pool clients to deadlock on a fresh deployment. Keep the
// existing migration order and failure semantics, but execute database startup
// work through one process-local queue and hold readiness until it drains.
let databaseStartupTail: Promise<void> = Promise.resolve();
let databaseStartupFailure: unknown;
let databaseStartupFailed = false;

function queueDatabaseStartup<T>(task: () => Promise<T>): Promise<T> {
  const queued = databaseStartupTail.then(task);
  databaseStartupTail = queued.then(
    () => undefined,
    (error: unknown) => {
      if (!databaseStartupFailed) databaseStartupFailure = error;
      databaseStartupFailed = true;
    },
  );
  return queued;
}

async function waitForDatabaseStartup(): Promise<void> {
  await databaseStartupTail;
  if (databaseStartupFailed) throw databaseStartupFailure;
}

app.get("/api", (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok", service: "bimlog-api" });
});
let procoreRfiImportSchemaState: "starting" | "ready" | "failed" = "starting";
void queueDatabaseStartup(() =>
  ensureProcoreRfiImportSchema(pool)
    .then(() => {
      procoreRfiImportSchemaState = "ready";
      console.log("[migration] Procore RFI import tables ensured");
    })
    .catch((error: unknown) => {
      procoreRfiImportSchemaState = "failed";
      console.error("[migration] Procore RFI import migration failed:", error);
    }),
);

const coordinatorStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await startCoordinatorSavedViewMigration();
    await startCoordinatorBulkActionMigration();
    console.log("[migration] coordinator saved views ensured");
  } catch (error) {
    console.error("[migration] coordinator data migration failed");
    throw error;
  }
});

const lensNextPublishingStartupBarrier = queueDatabaseStartup(() =>
  ensureLensNextPublishingSchema(pool).then(() => {
    console.log(
      "[migration] Lens Next controlled publishing authority ensured",
    );
  }),
);
void queueDatabaseStartup(() => ensureLensNextRevitNavigationSchema(pool).then(() => console.log("[migration] Lens Next Revit navigation evidence ensured")));
void queueDatabaseStartup(() => startOnboardingMigration().then(() => console.log("[migration] onboarding profiles ensured")));
void queueDatabaseStartup(() => startCommercialSubscriptionMigration().then(() => console.log("[migration] commercial subscription authority ensured")));
void queueDatabaseStartup(() => ensureLaunchConfigurationSchema(pool).then(() => console.log("[migration] launch configuration authority ensured")));

app.disable("etag");
app.set("trust proxy", 1);
app.use(cors(governedCorsOptions()));
app.use(securityHeaders);
app.use(requestDiagnostics());
app.use(
  "/api/v1/projects/:projectId/rfis/import/procore",
  (_req: Request, res: Response, next: NextFunction) => {
    if (procoreRfiImportSchemaState === "ready") {
      next();
      return;
    }
    res.status(503).json({ error: "PROCORE_RFI_IMPORT_SCHEMA_UNAVAILABLE" });
  },
);
const captureRawBody = (req: Request, _res: Response, buf: Buffer) => {
  if (buf && buf.length) (req as unknown as { rawBody?: Buffer }).rawBody = buf;
};

const jsonTypeMatcher = (req: Request): boolean => {
  const ct = (req.headers["content-type"] || "").toLowerCase();
  if (!ct) return false;
  if (ct.includes("multipart/form-data")) return false;
  if (ct.includes("application/x-www-form-urlencoded")) return false;
  return ct.includes("json") || ct.includes("text/plain");
};

// The Navisworks plugin posts to plugin-sync and lens-sync with occasionally
// malformed JSON: trailing/double commas and locale decimal commas from its
// serializer, and — for long Issue Notes — raw control characters (line breaks /
// tabs) left unescaped inside string literals. express.json would throw before
// the route runs, so for these paths we buffer the raw bytes ourselves and mark
// _body=true so express.json/urlencoded skip them. The route then parses the raw
// bytes with a string-aware repair.
const RAW_BODY_BYPASS_RE = /\/clash-reports\/(plugin-sync|lens-sync)$/;
// Native clients can upload large, non-standard JSON. Authenticate before reading it.
app.post("/api/v1/projects/:projectId/clash-reports/:sync", (req, res, next) => {
  if (!RAW_BODY_BYPASS_RE.test(req.path)) return next("route");
  return authMiddleware(req, res, next);
}, requirePermission("admin", "write"), (_req, _res, next) => next());
const RAW_BODY_BYPASS_MAX_BYTES = 500 * 1024 * 1024;
const TELEGRAM_WEBHOOK_RE = /^\/api\/v1\/webhooks\/telegram\//;
const STRIPE_COMMERCIAL_WEBHOOK_RE = /^\/api\/v1\/commercial\/providers\/stripe\/webhook$/;
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method !== "POST" || !/^\/api\/v1\/projects\/\d+\/clash-reports\/(plugin-sync|lens-sync)$/.test(req.path))
    return next();
  const chunks: Buffer[] = [];
  let total = 0;
  let done = false;
  const finish = (fn: () => void) => {
    if (done) return;
    done = true;
    fn();
  };
  req.on("data", (c: Buffer) => {
    if (done) return;
    total += c.length;
    if (total > RAW_BODY_BYPASS_MAX_BYTES) {
      finish(() => {
        chunks.length = 0; // free what we buffered; further chunks are ignored via the done guard
        res.status(413).json({
          error: "payload_too_large",
          message: "Request body exceeds 500mb limit",
        });
      });
      return;
    }
    chunks.push(Buffer.from(c));
  });
  req.on("end", () =>
    finish(() => {
      const buf = Buffer.concat(chunks);
      if (buf.length) (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      (req as unknown as { _body?: boolean })._body = true;
      next();
    }),
  );
  req.on("aborted", () => finish(() => next()));
  req.on("error", () => finish(() => next()));
});

app.use((req: Request, res: Response, next: NextFunction) => {
  if (!STRIPE_COMMERCIAL_WEBHOOK_RE.test(req.path)) return next();
  const ct = (req.headers["content-type"] || "").toLowerCase();
  if (!ct.includes("application/json")) {
    res.status(415).json({ code: "COMMERCIAL_WEBHOOK_CONTENT_TYPE_INVALID", error: "Content-Type must be application/json." });
    return;
  }
  next();
});
app.use(
  "/api/v1/commercial/providers/stripe/webhook",
  express.raw({ limit: "1mb", type: "application/json", verify: captureRawBody }),
);
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!TELEGRAM_WEBHOOK_RE.test(req.path)) return next();
  const ct = (req.headers["content-type"] || "").toLowerCase();
  if (!ct.includes("application/json")) {
    res.status(415).json({ error: "Content-Type must be application/json" });
    return;
  }
  next();
});
app.use(
  "/api/v1/webhooks/telegram",
  express.json({
    limit: "64kb",
    type: "application/json",
    verify: captureRawBody,
  }),
);
// Keep the large parser behind authentication on known media routes only.
const largeProjectJson = express.json({ limit: "500mb", type: jsonTypeMatcher, verify: captureRawBody });
app.patch("/api/v1/users/me", authMiddleware, parseProfileBody);
const packageJson = express.json({ limit: "6mb", type: jsonTypeMatcher, verify: captureRawBody });
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!["POST", "PATCH", "PUT"].includes(req.method) || !jsonTypeMatcher(req)) return next();
  const match = /^\/api\/v1\/projects\/\d+\/(bimtech-setup-packages|clash-reports|files|intake|submittals|rfis|transmittals|change-orders)(?:\/|$)/.exec(req.path);
  if (!match || RAW_BODY_BYPASS_RE.test(req.path)) return next();
  const parser = match[1] === "bimtech-setup-packages" ? packageJson : largeProjectJson;
  return authMiddleware(req, res, () => parser(req, res, next));
});
app.use(express.json({ limit: "1mb", type: jsonTypeMatcher, verify: captureRawBody }));
app.use(express.urlencoded({ extended: true, limit: "1mb", verify: captureRawBody }));
app.use(uploadLimitError);

app.use(
  session({
    secret: resolveSessionSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: ENV_MODE === "PRODUCTION",
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 24,
    },
  }),
);

app.use("/api/v1", (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate",
  );
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

app.get("/api/v1/env-check", (_req: Request, res: Response) => {
  res.json({
    mode: ENV_MODE,
    database: DATABASE_CONFIGURED ? "configured" : "unavailable",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/v1", router);

queueDatabaseStartup(async () => {
  try {
    startEnterpriseIdentityMigration();
    await waitForEnterpriseIdentityMigration();
    await ensureCompanyMasterCatalogSchema();
    await ensureWorkflowGovernancePolicySchema();
    await ensureConnectorFoundationSchema(pool);
    console.log("[migration] enterprise identity and connector foundation ensured");
  } catch (error) {
    console.error("[migration] coordination foundation migration failed");
    throw error;
  }
});

queueDatabaseStartup(async () => {
  try {
    startGenericApuPersistenceMigration();
    await waitForGenericApuPersistenceMigration();
    console.log("[migration] Generic APU persistence tables ensured");
  } catch (error) {
    console.error(
      "[migration] Generic APU persistence migration failed:",
      error,
    );
    throw error;
  }
});

queueDatabaseStartup(async () => {
  try {
    startTeamResourcePlanningMigration();
    await waitForTeamResourcePlanningMigration();
    console.log("[migration] Team resource planning tables ensured");
  } catch (error) {
    console.error(
      "[migration] Team resource planning migration failed:",
      error,
    );
    throw error;
  }
});

queueDatabaseStartup(async () => {
  try {
    startProjectInvitationMigration();
    await waitForProjectInvitationMigration();
    console.log("[migration] Project invitation company bindings ensured");
  } catch (error) {
    console.error("[migration] Project invitation migration failed:", error);
    throw error;
  }
});

queueDatabaseStartup(async () => {
  try {
    await startFinancialBudgetMigration();
    await startFinancialContractMigration();
    await startContractItemWorkflowMigration();
    startJobIntakeMigration();
    await waitForJobIntakeMigration();
    console.log("[migration] Job Intake tables ensured");
  } catch (error) {
    console.error("[migration] Job Intake migration failed:", error);
    throw error;
  }
});

queueDatabaseStartup(async () => {
  try {
    await ensureAiControlPlaneSchema();
    console.log("[migration] AI control-plane tables ensured");
  } catch (e) {
    console.error("[migration] AI control-plane migration failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_clash_links (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      clash_id integer NOT NULL REFERENCES clashes(id),
      clash_report_id_snapshot integer NOT NULL REFERENCES clash_reports(id),
      clash_number_snapshot text,
      description_snapshot text,
      floor_snapshot text,
      discipline_snapshot text,
      responsible_snapshot text,
      group_snapshot text,
      status_snapshot text NOT NULL,
      deadline_snapshot timestamp,
      meeting_notes text,
      link_state text NOT NULL DEFAULT 'active',
      first_loaded_at timestamp NOT NULL DEFAULT now(),
      last_refreshed_at timestamp NOT NULL DEFAULT now(),
      created_by_id integer NOT NULL REFERENCES users(id),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_clash_links_meeting_clash_uidx ON meeting_clash_links (meeting_id, clash_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_clash_links_project_meeting_idx ON meeting_clash_links (project_id, meeting_id)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_clash_refresh_events (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      actor_id integer NOT NULL REFERENCES users(id),
      event_type text NOT NULL,
      added_count integer NOT NULL DEFAULT 0,
      updated_count integer NOT NULL DEFAULT 0,
      unchanged_count integer NOT NULL DEFAULT 0,
      excluded_count integer NOT NULL DEFAULT 0,
      user_excluded_count integer NOT NULL DEFAULT 0,
      failure_count integer NOT NULL DEFAULT 0,
      open_count integer NOT NULL DEFAULT 0,
      follow_up_count integer NOT NULL DEFAULT 0,
      changed_fields text,
      created_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_clash_refresh_events_meeting_idx ON meeting_clash_refresh_events (project_id, meeting_id, created_at)`,
    );
    console.log("[migration] meeting Clash links ensured");
  } catch (e) {
    console.error("[migration] meeting Clash link migration failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await startFeaturePolicyMigration();
    console.log("[migration] feature policy control tables ensured");
  } catch {
    console.error("[migration] feature policy control migration failed");
  }
});

void queueDatabaseStartup(async () => {
  await startCompanyProviderApprovalMigration();
  console.log("[migration] company provider approval history ensured");
});

queueDatabaseStartup(async () => {
  try {
    await startCommercialEntitlementMigration();
    await startFinancialControlMigration();
    await startFinancialBudgetMigration();
    await startFinancialContractMigration();
    await startContractItemWorkflowMigration();
    console.log(
      "[migration] financial cost structure, budget, and contract tables ensured",
    );
  } catch {
    console.error("[migration] financial budget migration failed");
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS support_cases (id serial PRIMARY KEY, company_id integer NOT NULL REFERENCES companies(id), requester_user_id integer NOT NULL REFERENCES users(id), category text NOT NULL CONSTRAINT support_cases_category_chk CHECK (category IN ('billing','account','technical','data','other')), priority text NOT NULL CONSTRAINT support_cases_priority_chk CHECK (priority IN ('normal','urgent')), subject text NOT NULL, description text NOT NULL, request_key text NOT NULL, fingerprint text NOT NULL, status text NOT NULL DEFAULT 'open' CONSTRAINT support_cases_status_chk CHECK (status IN ('open','in_progress','resolved','closed')), response_due_at timestamp, assigned_to_user_id integer REFERENCES users(id), assigned_at timestamp, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS response_due_at timestamp`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS assigned_to_user_id integer REFERENCES users(id)`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS assigned_at timestamp`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS resolution_summary text`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS resolved_by_user_id integer REFERENCES users(id)`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS resolved_at timestamp`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_kind text`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_state text`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_reason text`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_reviewed_by_user_id integer REFERENCES users(id)`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_reviewed_at timestamp`);
    await pool.query(`ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS data_request_fulfilled_at timestamp`);
    await pool.query(`UPDATE support_cases SET data_request_state='requested' WHERE data_request_kind IS NOT NULL AND data_request_state IS NULL`);
    await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_cases_data_request_kind_chk') THEN ALTER TABLE support_cases ADD CONSTRAINT support_cases_data_request_kind_chk CHECK (data_request_kind IS NULL OR (category = 'data' AND data_request_kind IN ('export','correction','deletion','restriction'))); END IF; END $$`);
    await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_cases_data_request_state_chk') THEN ALTER TABLE support_cases ADD CONSTRAINT support_cases_data_request_state_chk CHECK ((data_request_kind IS NULL AND data_request_state IS NULL) OR (data_request_kind IS NOT NULL AND data_request_state IN ('requested','under_review','approved','partially_approved','denied','fulfilled'))); END IF; END $$`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_data_request_reviews (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), actor_user_id integer NOT NULL REFERENCES users(id), from_state text NOT NULL, to_state text NOT NULL, reason text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_case_data_request_reviews_case_created_idx ON support_case_data_request_reviews(support_case_id,created_at,id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_data_request_fulfillments (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), actor_user_id integer NOT NULL REFERENCES users(id), kind text NOT NULL, decision_state text NOT NULL, receipt_reference text NOT NULL, summary text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_data_request_fulfillments_case_uidx ON support_case_data_request_fulfillments(support_case_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_data_corrections (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), actor_user_id integer NOT NULL REFERENCES users(id), requester_user_id integer NOT NULL REFERENCES users(id), field text NOT NULL CHECK (field IN ('fullName','jobTitle','phone')), before_value text, after_value text NOT NULL, reason text NOT NULL, receipt_reference text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_data_corrections_case_uidx ON support_case_data_corrections(support_case_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_data_restrictions (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), actor_user_id integer NOT NULL REFERENCES users(id), requester_user_id integer NOT NULL REFERENCES users(id), scopes text NOT NULL, reason text NOT NULL, receipt_reference text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_data_restrictions_case_uidx ON support_case_data_restrictions(support_case_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_case_data_restrictions_requester_created_idx ON support_case_data_restrictions(requester_user_id,created_at)`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_cases_requester_request_key_uidx ON support_cases(requester_user_id,request_key)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_cases_company_created_idx ON support_cases(company_id,created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_cases_response_due_idx ON support_cases(status,response_due_at)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_events (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), actor_user_id integer NOT NULL REFERENCES users(id), event_type text NOT NULL CONSTRAINT support_case_events_type_chk CHECK (event_type IN ('opened','assigned','released','status_changed')), from_value text, to_value text, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`ALTER TABLE support_case_events ADD COLUMN IF NOT EXISTS reason text`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_case_events_case_created_idx ON support_case_events(support_case_id,created_at,id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_satisfaction (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), requester_user_id integer NOT NULL REFERENCES users(id), rating integer NOT NULL CONSTRAINT support_case_satisfaction_rating_chk CHECK (rating BETWEEN 1 AND 5), comment text, request_key text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_satisfaction_case_uidx ON support_case_satisfaction(support_case_id)`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_satisfaction_requester_key_uidx ON support_case_satisfaction(requester_user_id,request_key)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_case_messages (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), author_user_id integer NOT NULL REFERENCES users(id), author_role text NOT NULL CONSTRAINT support_case_messages_author_role_chk CHECK (author_role IN ('customer','administrator')), body text NOT NULL, request_key text NOT NULL, fingerprint text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_case_messages_author_request_uidx ON support_case_messages(support_case_id,author_user_id,request_key)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS support_case_messages_case_created_idx ON support_case_messages(support_case_id,created_at,id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS support_conversation_reads (id serial PRIMARY KEY, support_case_id integer NOT NULL REFERENCES support_cases(id), user_id integer NOT NULL REFERENCES users(id), last_read_message_id integer NOT NULL REFERENCES support_case_messages(id), updated_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS support_conversation_reads_case_user_uidx ON support_conversation_reads(support_case_id,user_id)`);
    console.log("[migration] customer support case table ensured");
  } catch {
    console.error("[migration] customer support case migration failed");
  }
});

queueDatabaseStartup(async () => {
  try {
    await startFeatureCatalogMigration();
    console.log("[migration] feature catalog tables ensured");
  } catch {
    console.error("[migration] feature catalog migration failed");
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS plan text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS billing_cycle text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS use_case text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS request_key text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS fingerprint text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new'`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS updated_at timestamp NOT NULL DEFAULT now()`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS response_due_at timestamp`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS assigned_to_user_id integer REFERENCES users(id)`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS assigned_at timestamp`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS next_action_type text`);
    await pool.query(`ALTER TABLE contact_submissions ADD COLUMN IF NOT EXISTS next_action_due_at timestamp`);
    await pool.query(`UPDATE contact_submissions SET response_due_at=created_at + CASE WHEN EXTRACT(ISODOW FROM created_at)=5 THEN interval '3 days' WHEN EXTRACT(ISODOW FROM created_at)=6 THEN interval '2 days' ELSE interval '1 day' END WHERE response_due_at IS NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS contact_submissions_request_key_uidx ON contact_submissions(request_key) WHERE request_key IS NOT NULL`);
    await pool.query(`CREATE INDEX IF NOT EXISTS contact_submissions_status_created_idx ON contact_submissions(status, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS contact_submissions_response_due_idx ON contact_submissions(status, response_due_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS contact_submissions_next_action_due_idx ON contact_submissions(status, next_action_due_at)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS sales_inquiry_assignment_events (id serial PRIMARY KEY, inquiry_id integer NOT NULL REFERENCES contact_submissions(id), actor_user_id integer NOT NULL REFERENCES users(id), previous_assignee_user_id integer REFERENCES users(id), next_assignee_user_id integer REFERENCES users(id), action text NOT NULL CONSTRAINT sales_inquiry_assignment_events_action_chk CHECK (action IN ('assigned','released')), created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE INDEX IF NOT EXISTS sales_inquiry_assignment_events_inquiry_idx ON sales_inquiry_assignment_events(inquiry_id, created_at DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS sales_inquiry_follow_ups (id serial PRIMARY KEY, inquiry_id integer NOT NULL REFERENCES contact_submissions(id), actor_user_id integer NOT NULL REFERENCES users(id), note text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await pool.query(`CREATE INDEX IF NOT EXISTS sales_inquiry_follow_ups_inquiry_idx ON sales_inquiry_follow_ups(inquiry_id, created_at DESC)`);
    console.log("[migration] structured sales inquiry columns ensured");
  } catch {
    console.error("[migration] structured sales inquiry migration failed");
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(
      `ALTER TABLE naming_conventions ADD COLUMN IF NOT EXISTS setup_status text NOT NULL DEFAULT 'not_started'`,
    );
    await pool.query(
      `UPDATE naming_conventions SET setup_status = 'completed' WHERE setup_status = 'not_started' AND id IN (SELECT DISTINCT convention_id FROM naming_fields)`,
    );
    console.log("[migration] setup_status column ensured");
  } catch (e) {
    console.error("[migration] setup_status migration failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`ALTER TABLE clashes ADD COLUMN IF NOT EXISTS name text`);
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS test_name text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS fingerprint text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS element_1_layer text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS element_2_layer text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS element_1_id text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS element_2_id text`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS distance double precision`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS position_x double precision`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS position_y double precision`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS position_z double precision`,
    );
    await pool.query(
      `ALTER TABLE clashes ADD COLUMN IF NOT EXISTS last_plugin_sync_at timestamp`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS clashes_project_fingerprint_idx ON clashes (project_id, fingerprint)`,
    );
    console.log("[migration] clashes plugin-sync columns ensured");
  } catch (e) {
    console.error("[migration] clashes plugin-sync migration failed:", e);
  }
});

const rfiMigrationReady = queueDatabaseStartup(async () => {
  try {
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS send_status text DEFAULT 'draft'`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS sent_at timestamp`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS sent_by_id integer`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS send_method text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS source_viewpoint_id text`,
    );
    await pool.query(`ALTER TABLE rfis ADD COLUMN IF NOT EXISTS rfi_type text`);
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS source_viewpoint_label text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS cost_impact_reason text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS schedule_impact_reason text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS attachment_package_json json DEFAULT '[]'::json`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS image_presentation_json json DEFAULT NULL`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS email_description text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS email_draft text`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS closed_at timestamp`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS closed_by_id integer`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS reopened_at timestamp`,
    );
    await pool.query(
      `ALTER TABLE rfis ADD COLUMN IF NOT EXISTS reopened_by_id integer`,
    );
    await pool.query(
      `ALTER TABLE rfi_responses ADD COLUMN IF NOT EXISTS cost_impact_reason text`,
    );
    await pool.query(
      `ALTER TABLE rfi_responses ADD COLUMN IF NOT EXISTS schedule_impact_reason text`,
    );
    await pool.query(
      `ALTER TABLE rfi_responses ADD COLUMN IF NOT EXISTS response_attachments_json json NOT NULL DEFAULT '[]'::json`,
    );
    await pool.query(
      `ALTER TABLE files ADD COLUMN IF NOT EXISTS storage_path text`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS user_connections (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      provider text NOT NULL,
      kind text,
      status text NOT NULL DEFAULT 'connected',
      credentials jsonb,
      account_label text,
      metadata jsonb,
      last_error text,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS user_connections_user_provider_uidx ON user_connections (user_id, provider)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_usage_events (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      project_id integer REFERENCES projects(id),
      feature text NOT NULL,
      provider text NOT NULL,
      billing_mode text NOT NULL,
      estimated_units integer NOT NULL DEFAULT 1,
      created_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS ai_usage_events_user_created_idx ON ai_usage_events (user_id, created_at)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS ai_usage_events_project_created_idx ON ai_usage_events (project_id, created_at)`,
    );
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rfis_sent_by_id_users_id_fk') THEN
        ALTER TABLE rfis ADD CONSTRAINT rfis_sent_by_id_users_id_fk FOREIGN KEY (sent_by_id) REFERENCES users(id);
      END IF;
    END $$;`);
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rfis_closed_by_id_users_id_fk') THEN
        ALTER TABLE rfis ADD CONSTRAINT rfis_closed_by_id_users_id_fk FOREIGN KEY (closed_by_id) REFERENCES users(id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rfis_reopened_by_id_users_id_fk') THEN
        ALTER TABLE rfis ADD CONSTRAINT rfis_reopened_by_id_users_id_fk FOREIGN KEY (reopened_by_id) REFERENCES users(id);
      END IF;
    END $$;`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS rfis_project_revision_family_number_uidx ON rfis (project_id, parent_rfi_id, revision_number) WHERE parent_rfi_id IS NOT NULL`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS rfi_responses_rfi_number_uidx ON rfi_responses (rfi_id, response_number)`,
    );
    // Invariant: at most one OPEN custody row (to_date IS NULL) per RFI.
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS rfi_ball_in_court_open_unique ON rfi_ball_in_court_history (rfi_id) WHERE to_date IS NULL`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS rfi_report_settings (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      settings JSONB NOT NULL,
      created_by_id INTEGER NOT NULL,
      updated_by_id INTEGER NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      updated_at TIMESTAMP NOT NULL DEFAULT now(),
      CONSTRAINT rfi_report_settings_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id),
      CONSTRAINT rfi_report_settings_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id),
      CONSTRAINT rfi_report_settings_updated_by_id_fkey FOREIGN KEY (updated_by_id) REFERENCES users(id)
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS rfi_report_settings_project_uidx ON rfi_report_settings (project_id)`,
    );
    console.log("[migration] rfis send-accountability columns ensured");
    return true;
  } catch (e) {
    console.error("[migration] rfis send-accountability migration failed:", e);
    return false;
  }
});

let telegramWorkersReady = false;

queueDatabaseStartup(async () => {
  try {
    await pool.query(
      `ALTER TABLE submittals ADD COLUMN IF NOT EXISTS trade TEXT`,
    );
    await pool.query(
      `ALTER TABLE submittals ADD COLUMN IF NOT EXISTS floor TEXT`,
    );
    await pool.query(
      `ALTER TABLE submittals ADD COLUMN IF NOT EXISTS responsible_company TEXT`,
    );
    console.log("[migration] submittals tracker columns ensured");
  } catch (e) {
    console.error(
      "[migration] submittals tracker columns migration failed:",
      e,
    );
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_series (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      name text NOT NULL,
      meeting_type text NOT NULL DEFAULT 'coordination',
      description text,
      frequency text NOT NULL DEFAULT 'weekly',
      interval_count integer NOT NULL DEFAULT 1,
      week_days jsonb NOT NULL DEFAULT '[]'::jsonb,
      start_time text NOT NULL,
      duration_minutes integer NOT NULL DEFAULT 60,
      time_zone text NOT NULL DEFAULT 'America/New_York',
      location text,
      agenda_lead_days integer NOT NULL DEFAULT 2,
      agenda_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      active boolean NOT NULL DEFAULT true,
      created_by_id integer NOT NULL REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS meeting_series_project_name_uidx
      ON meeting_series (project_id, name)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS meeting_series_project_active_idx
      ON meeting_series (project_id, active)`);
    await pool.query(`ALTER TABLE meeting_minutes
      ADD COLUMN IF NOT EXISTS series_id integer,
      ADD COLUMN IF NOT EXISTS previous_meeting_id integer,
      ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'draft_agenda',
      ADD COLUMN IF NOT EXISTS source_provider text,
      ADD COLUMN IF NOT EXISTS source_event_id text,
      ADD COLUMN IF NOT EXISTS source_event_revision text`);
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_minutes_series_id_fkey') THEN
        ALTER TABLE meeting_minutes ADD CONSTRAINT meeting_minutes_series_id_fkey
          FOREIGN KEY (series_id) REFERENCES meeting_series(id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_minutes_previous_meeting_id_fkey') THEN
        ALTER TABLE meeting_minutes ADD CONSTRAINT meeting_minutes_previous_meeting_id_fkey
          FOREIGN KEY (previous_meeting_id) REFERENCES meeting_minutes(id);
      END IF;
    END $$;`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS meeting_minutes_provider_event_uidx
      ON meeting_minutes (project_id, source_provider, source_event_id)
      WHERE source_provider IS NOT NULL AND source_event_id IS NOT NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS meeting_minutes_previous_meeting_uidx
      ON meeting_minutes (project_id, previous_meeting_id)
      WHERE previous_meeting_id IS NOT NULL AND deleted_at IS NULL`);
    console.log("[migration] smart meeting series foundation ensured");
  } catch (e) {
    console.error("[migration] smart meeting series foundation failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_agenda_items (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      source_meeting_id integer REFERENCES meeting_minutes(id),
      source_kind text NOT NULL,
      source_id integer,
      title text NOT NULL,
      description text,
      responsible text,
      due_date timestamp,
      status text NOT NULL DEFAULT 'open',
      sort_order integer NOT NULL DEFAULT 0,
      carried_forward boolean NOT NULL DEFAULT false,
      excluded_from_next boolean NOT NULL DEFAULT false,
      created_by_id integer NOT NULL REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS meeting_agenda_items_meeting_sort_idx ON meeting_agenda_items (project_id, meeting_id, sort_order)`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS meeting_agenda_items_source_uidx ON meeting_agenda_items (meeting_id, source_kind, source_id) WHERE source_id IS NOT NULL`);
    console.log("[migration] smart meeting agenda items ensured");
  } catch (e) {
    console.error("[migration] smart meeting agenda items failed:", e);
  }

  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_publications (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      meeting_id INTEGER NOT NULL REFERENCES meeting_minutes(id),
      kind TEXT NOT NULL CHECK (kind IN ('agenda','minutes')),
      version INTEGER NOT NULL CHECK (version > 0),
      snapshot JSONB NOT NULL,
      snapshot_sha256 TEXT NOT NULL,
      published_by_id INTEGER NOT NULL REFERENCES users(id),
      published_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS meeting_publications_meeting_kind_version_uidx
      ON meeting_publications (meeting_id, kind, version)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS meeting_publications_project_meeting_idx
      ON meeting_publications (project_id, meeting_id)`);
    console.log("[migration] smart meeting publications ensured");
  } catch (e) {
    console.error("[migration] smart meeting publications failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_rfi_links (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      rfi_id integer NOT NULL REFERENCES rfis(id),
      rfi_number_snapshot text NOT NULL,
      title_snapshot text NOT NULL,
      description_snapshot text,
      status_snapshot text NOT NULL,
      responsible_snapshot text,
      created_by_id integer NOT NULL REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_rfi_links_meeting_rfi_uidx ON meeting_rfi_links (meeting_id, rfi_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_rfi_links_project_meeting_idx ON meeting_rfi_links (project_id, meeting_id)`,
    );
    console.log("[migration] meeting RFI links ensured");
  } catch (e) {
    console.error("[migration] meeting RFI link migration failed:", e);
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_submittal_links (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      submittal_id integer NOT NULL REFERENCES submittals(id),
      number_snapshot text NOT NULL,
      title_snapshot text NOT NULL,
      description_snapshot text,
      floor_snapshot text,
      discipline_snapshot text,
      discipline_bucket_snapshot text,
      status_snapshot text NOT NULL,
      responsible_snapshot text,
      deadline_snapshot timestamp,
      created_by_id integer NOT NULL REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_submittal_links_meeting_submittal_uidx ON meeting_submittal_links (meeting_id, submittal_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_submittal_links_project_meeting_idx ON meeting_submittal_links (project_id, meeting_id)`,
    );
    console.log("[migration] meeting Submittal links ensured");
  } catch (e) {
    console.error("[migration] meeting Submittal link migration failed:", e);
  }
});

const telegramStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS notification_channels (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      adapter_id text NOT NULL,
      provider text NOT NULL DEFAULT 'telegram',
      status text NOT NULL DEFAULT 'connected',
      telegram_user_hash text NOT NULL,
      telegram_chat_hash text NOT NULL,
      encrypted_telegram_user_id text NOT NULL,
      encrypted_telegram_chat_id text NOT NULL,
      account_label text,
      metadata jsonb,
      linked_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS notification_channels_active_user_uidx ON notification_channels (adapter_id, user_id) WHERE status = 'connected'`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS notification_channels_active_telegram_user_uidx ON notification_channels (adapter_id, telegram_user_hash) WHERE status = 'connected'`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS channel_linking_tokens (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      adapter_id text NOT NULL,
      token_hmac text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      consent_version text NOT NULL DEFAULT '',
      consent_purpose text NOT NULL DEFAULT 'channel_linking',
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `ALTER TABLE channel_linking_tokens ADD COLUMN IF NOT EXISTS consent_version text NOT NULL DEFAULT ''`,
    );
    await pool.query(
      `ALTER TABLE channel_linking_tokens ADD COLUMN IF NOT EXISTS consent_purpose text NOT NULL DEFAULT 'channel_linking'`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS channel_linking_tokens_hmac_uidx ON channel_linking_tokens (adapter_id, token_hmac)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS channel_linking_tokens_user_created_idx ON channel_linking_tokens (user_id, created_at)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS notification_preferences (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      adapter_id text NOT NULL,
      channel text NOT NULL DEFAULT 'telegram',
      enabled text NOT NULL DEFAULT 'false',
      language text NOT NULL DEFAULT 'en',
      topics jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT notification_preferences_language_chk CHECK (language IN ('en', 'es')),
      CONSTRAINT notification_preferences_enabled_chk CHECK (enabled IN ('true', 'false'))
    )`);
    await pool.query(
      `ALTER TABLE notification_preferences ALTER COLUMN enabled SET DEFAULT 'false'`,
    );
    await pool.query(
      `ALTER TABLE notification_preferences ALTER COLUMN topics SET DEFAULT '{}'::jsonb`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS notification_preferences_user_adapter_uidx ON notification_preferences (user_id, adapter_id, channel)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS consent_records (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id),
      adapter_id text NOT NULL,
      channel text NOT NULL DEFAULT 'telegram',
      consent_version text NOT NULL,
      status text NOT NULL,
      purpose text NOT NULL DEFAULT 'channel_linking',
      source text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT consent_records_status_chk CHECK (status IN ('granted', 'revoked'))
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS consent_records_user_created_idx ON consent_records (user_id, created_at)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS telegram_inbound_updates (
      id serial PRIMARY KEY,
      adapter_id text NOT NULL,
      update_id text NOT NULL,
      status text NOT NULL DEFAULT 'received',
      telegram_user_hash text,
      telegram_chat_hash text,
      command text,
      encrypted_evidence text NOT NULL,
      error_code text,
      received_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS telegram_inbound_updates_adapter_update_uidx ON telegram_inbound_updates (adapter_id, update_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS telegram_inbound_updates_received_idx ON telegram_inbound_updates (received_at)`,
    );
    await ensureTelegramProductConversationSchema();
    await ensureTelegramProductDeliverySchema();
    await ensureTelegramNotificationSchema();
    await ensureTelegramRfiNotificationSchema();
    const recoveredUnknownDeliveries = await recoverAbandonedDeliveryAttempts();
    const recoveredUnknownNotifications = await recoverNotificationOutbox();
    if (recoveredUnknownDeliveries)
      console.warn(
        `[telegram-product] recovered ${recoveredUnknownDeliveries} abandoned delivery attempt(s) as delivery_unknown`,
      );
    if (recoveredUnknownNotifications)
      console.warn(
        `[telegram-notifications] recovered ${recoveredUnknownNotifications} stale attempt(s) as unknown/manual review`,
      );
    console.log("[migration] telegram product notification tables ensured");
    telegramWorkersReady = true;
  } catch (e) {
    console.error(
      "[migration] telegram product notification migration failed:",
      e,
    );
    throw e;
  }
});

const scheduleStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS building_level TEXT`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'milestone'`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ALTER COLUMN item_type SET DEFAULT 'milestone'`,
    );
    await pool.query(
      `UPDATE project_milestones SET item_type = 'milestone' WHERE item_type IS NULL`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ALTER COLUMN item_type SET NOT NULL`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS trade TEXT`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS responsible_company TEXT`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS assigned_user_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE project_milestones ADD COLUMN IF NOT EXISTS notes TEXT`,
    );
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_milestones_assigned_user_id_users_id_fk') THEN
        ALTER TABLE project_milestones ADD CONSTRAINT project_milestones_assigned_user_id_users_id_fk FOREIGN KEY (assigned_user_id) REFERENCES users(id);
      END IF;
    END $$;`);
    await pool.query(`CREATE TABLE IF NOT EXISTS schedule_buckets (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      name text NOT NULL,
      bucket_type text NOT NULL DEFAULT 'custom',
      sort_order integer NOT NULL DEFAULT 0,
      created_by_id integer REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS schedule_buckets_project_name_uidx ON schedule_buckets (project_id, name)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS schedule_item_placements (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      source_type text NOT NULL,
      source_id integer NOT NULL,
      bucket_id integer REFERENCES schedule_buckets(id),
      rollover_count integer NOT NULL DEFAULT 0,
      updated_by_id integer REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS schedule_item_placements_item_uidx ON schedule_item_placements (project_id, source_type, source_id)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS schedule_rollover_history (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      source_type text NOT NULL,
      source_id integer NOT NULL,
      from_bucket_id integer REFERENCES schedule_buckets(id),
      from_bucket_name text NOT NULL,
      to_bucket_id integer REFERENCES schedule_buckets(id),
      to_bucket_name text NOT NULL,
      moved_by_id integer REFERENCES users(id),
      moved_by_name text,
      moved_at timestamp NOT NULL DEFAULT now()
    )`);
    console.log(
      "[migration] schedule planner tables and milestone columns ensured",
    );
  } catch (e) {
    console.error("[migration] schedule planner migration failed:", e);
    throw e;
  }
});

queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_schedule_bucket_links (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      bucket_id integer NOT NULL REFERENCES schedule_buckets(id),
      idempotency_key text NOT NULL,
      request_fingerprint text NOT NULL,
      bucket_name_snapshot text NOT NULL,
      target_schedule_snapshot text,
      general_deadline_snapshot timestamp NOT NULL,
      responsible_snapshot text,
      assigned_user_id_snapshot integer REFERENCES users(id),
      include_mode_snapshot text NOT NULL,
      sync_policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      last_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_by_id integer NOT NULL REFERENCES users(id),
      last_synced_by_id integer REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_schedule_bucket_links_meeting_key_uidx ON meeting_schedule_bucket_links (project_id, meeting_id, idempotency_key)`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_schedule_bucket_links_meeting_bucket_uidx ON meeting_schedule_bucket_links (meeting_id, bucket_id)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_schedule_task_links (
      id serial PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_schedule_bucket_link_id integer NOT NULL REFERENCES meeting_schedule_bucket_links(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      meeting_submittal_link_id integer NOT NULL REFERENCES meeting_submittal_links(id),
      submittal_id integer NOT NULL REFERENCES submittals(id),
      milestone_id integer NOT NULL REFERENCES project_milestones(id),
      bucket_id integer NOT NULL REFERENCES schedule_buckets(id),
      number_snapshot text NOT NULL,
      title_snapshot text NOT NULL,
      floor_snapshot text,
      discipline_snapshot text,
      responsible_snapshot text,
      status_snapshot text NOT NULL,
      deadline_snapshot timestamp NOT NULL,
      meeting_notes_snapshot text,
      link_state text NOT NULL DEFAULT 'active',
      created_by_id integer NOT NULL REFERENCES users(id),
      last_synced_by_id integer REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_schedule_task_links_meeting_submittal_uidx ON meeting_schedule_task_links (project_id, meeting_id, meeting_submittal_link_id)`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_schedule_task_links_meeting_milestone_uidx ON meeting_schedule_task_links (project_id, meeting_id, milestone_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_schedule_task_links_bucket_idx ON meeting_schedule_task_links (project_id, bucket_id)`,
    );
    console.log("[migration] meeting Schedule bucket links ensured");
  } catch (e) {
    console.error(
      "[migration] meeting Schedule bucket link migration failed:",
      e,
    );
  }
});

const feedbackStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await pool.query("SELECT 1");
    const storageHealth = await feedbackStorage.health();
    console.log(
      `[feedback-storage] ${storageHealth.backendId} ${storageHealth.backendType} healthy`,
    );
    await ensureFeedbackSchema(pool);
    console.log("[migration] feedback_items table ensured transactionally");
  } catch (e) {
    console.error("[migration] feedback_items migration failed:", e);
    process.exitCode = 1;
    throw e;
  }
});

const livingBriefAndLensStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_viewpoints (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      viewpoint_id TEXT NOT NULL,
      note TEXT,
      trade TEXT,
      responsible_company TEXT,
      report_type TEXT,
      priority INTEGER DEFAULT 3,
      floor TEXT,
      open_items TEXT,
      captured_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'open',
      synced_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, viewpoint_id)
    )`);
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS display_id TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS navisworks_guid TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS screenshot_url TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS visual_state_json TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS visual_state_digest TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS responsible_company TEXT`,
    );
    await pool.query(
      `ALTER TABLE project_directory ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS project_directory_company_idx ON project_directory (project_id, company_id)`,
    );
    await pool.query(
      `ALTER TABLE meeting_attendees ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_attendees_company_idx ON meeting_attendees (meeting_id, company_id)`,
    );
    await pool.query(
      `ALTER TABLE meeting_attendees ADD COLUMN IF NOT EXISTS directory_entry_id INTEGER REFERENCES project_directory(id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_attendees_directory_entry_idx ON meeting_attendees (meeting_id, directory_entry_id)`,
    );
    await pool.query(
      `ALTER TABLE meeting_attendees ADD COLUMN IF NOT EXISTS invitation_status TEXT NOT NULL DEFAULT 'not_sent'`,
    );
    await pool.query(
      `ALTER TABLE meeting_attendees ADD COLUMN IF NOT EXISTS attendance_status TEXT NOT NULL DEFAULT 'unknown'`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_drafts (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      meeting_id INTEGER REFERENCES meeting_minutes(id),
      draft_key TEXT NOT NULL,
      payload JSONB NOT NULL,
      canonical_updated_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      updated_at TIMESTAMP NOT NULL DEFAULT now(),
      expires_at TIMESTAMP NOT NULL,
      UNIQUE(project_id, user_id, draft_key)
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_drafts_expiry_idx ON meeting_drafts (expires_at)`,
    );
    console.log("[migration] lens_viewpoints table ensured");

    // ── Trade+Floor sequence authority + viewpoint lifecycle ──────────────────
    // New lifecycle/sequence columns on lens_viewpoints (idempotent).
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS trade_floor_seq INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS trade_floor_seq_correction INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS issue_group_id TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS lifecycle_status TEXT NOT NULL DEFAULT 'active'`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS supersedes_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS revision_number INTEGER NOT NULL DEFAULT 1`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS import_batch_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS source_project_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS source_server_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS source_physical_id TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS source_display_label TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS imported_lineage_status TEXT`,
    );
    await pool.query(
      `ALTER TABLE lens_viewpoints ADD COLUMN IF NOT EXISTS bimlog_physical_id TEXT`,
    );
    // Backfill: every pre-existing row is revision 1 (the ADD COLUMN default already
    // applies, but make it explicit and null-safe in case the column predates this).
    await pool.query(
      `UPDATE lens_viewpoints SET revision_number = 1 WHERE revision_number IS NULL`,
    );
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lens_viewpoints_supersedes_id_fk') THEN
        ALTER TABLE lens_viewpoints ADD CONSTRAINT lens_viewpoints_supersedes_id_fk FOREIGN KEY (supersedes_id) REFERENCES lens_viewpoints(id);
      END IF;
    END $$;`);

    // Dedicated atomic counter table (no atomic counter existed anywhere before).
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_viewpoint_sequence_counters (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      trade TEXT NOT NULL,
      floor TEXT NOT NULL,
      current_seq INTEGER NOT NULL DEFAULT 0,
      CONSTRAINT lens_viewpoint_sequence_counters_ptf_unique UNIQUE (project_id, trade, floor)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_project_trades (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      created_by_id INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      CONSTRAINT lens_project_trades_project_name_unique UNIQUE (project_id, normalized_name),
      CONSTRAINT lens_project_trades_name_length CHECK (char_length(name) BETWEEN 2 AND 80)
    )`);

    // Convert the two unique constraints to PARTIAL unique indexes scoped to
    // active rows, so a superseded row and a new active row can coexist for the
    // same underlying viewpoint/GUID. Drop the old (non-partial) ones first.
    await pool.query(
      `ALTER TABLE lens_viewpoints DROP CONSTRAINT IF EXISTS lens_viewpoints_project_id_viewpoint_id_key`,
    );
    await pool.query(
      `DROP INDEX IF EXISTS lens_viewpoints_project_guid_unique`,
    );
    // Historical syncs could create more than one live row for the same
    // viewpoint identity before lifecycle-aware uniqueness existed. Preserve
    // every row, but deterministically classify older duplicates as superseded
    // before installing the active-row indexes. The newest row remains active.
    for (const identityColumn of [
      "viewpoint_id",
      "navisworks_guid",
      "display_id",
    ] as const) {
      await pool.query(`WITH ranked AS (
        SELECT id,
               row_number() OVER (
                 PARTITION BY project_id, ${identityColumn}
                 ORDER BY id DESC
               ) AS duplicate_rank
          FROM lens_viewpoints
         WHERE lifecycle_status = 'active'
           AND ${identityColumn} IS NOT NULL
      )
      UPDATE lens_viewpoints AS candidate
         SET lifecycle_status = 'superseded'
        FROM ranked
       WHERE candidate.id = ranked.id
         AND ranked.duplicate_rank > 1`);
    }
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_viewpoints_project_viewpoint_active_unique ON lens_viewpoints (project_id, viewpoint_id) WHERE lifecycle_status = 'active'`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_viewpoints_project_guid_active_unique ON lens_viewpoints (project_id, navisworks_guid) WHERE lifecycle_status = 'active'`,
    );
    // One active row per display_id within a project — DB backstop for the lens-sync
    // display_id collision guard. Excludes NULL display_ids so they stay distinct.
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_viewpoints_project_display_active_unique ON lens_viewpoints (project_id, display_id) WHERE lifecycle_status = 'active' AND display_id IS NOT NULL`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_import_batches (
      id SERIAL PRIMARY KEY,
      target_project_id INTEGER NOT NULL,
      import_key TEXT NOT NULL,
      model_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      source_project_ids TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      requested_by_id INTEGER NOT NULL,
      created_count INTEGER NOT NULL DEFAULT 0,
      reused_count INTEGER NOT NULL DEFAULT 0,
      unresolved_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    )`);
    await pool.query(
      `ALTER TABLE lens_import_batches ADD COLUMN IF NOT EXISTS request_hash TEXT`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_import_batches_user_target_key_unique ON lens_import_batches (requested_by_id, target_project_id, import_key)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS lens_import_batches_target_created_idx ON lens_import_batches (target_project_id, created_at DESC)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_import_items (
      id SERIAL PRIMARY KEY,
      batch_id INTEGER NOT NULL,
      target_project_id INTEGER NOT NULL,
      source_identity_key TEXT NOT NULL,
      source_project_id INTEGER NOT NULL,
      source_server_id INTEGER,
      source_physical_id TEXT,
      source_navisworks_guid TEXT,
      source_display_label TEXT,
      target_server_id INTEGER NOT NULL,
      target_physical_id TEXT NOT NULL,
      target_viewpoint_id TEXT NOT NULL,
      lineage_status TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_import_items_batch_source_unique ON lens_import_items (batch_id, source_identity_key)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS lens_import_items_target_server_idx ON lens_import_items (target_project_id, target_server_id)`,
    );
    console.log(
      "[migration] lens_viewpoints lifecycle + sequence-counter migration ensured",
    );
  } catch (e) {
    console.error("[migration] lens_viewpoints migration failed:", e);
    throw e;
  }

  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS platform_settings (
      id serial PRIMARY KEY,
      key text NOT NULL UNIQUE,
      value text NOT NULL,
      updated_at timestamp NOT NULL DEFAULT now()
    )`);
    await ensureLivingBriefGateSchema();
    await ensureLivingBriefMirrorSchema();
    await pool.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS can_access_living_brief boolean NOT NULL DEFAULT false`,
    );
    // One-time bootstrap only: if the platform has NO super admin yet, elevate the
    // owner account so the Living Brief can be managed. Guarded so it never
    // re-asserts privilege on subsequent boots (no identity-by-email escalation).
    const { rows: saRows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM users WHERE is_super_admin = true`,
    );
    if (saRows[0]?.n === 0) {
      const r = await pool.query(
        `UPDATE users SET is_super_admin = true WHERE email = 'robertor@rryasociados.com'`,
      );
      if (r.rowCount)
        console.log("[migration] bootstrapped initial super admin");
    }
    await synchronizeLivingBriefMirror();
    console.log("[migration] living_brief settings ensured");
  } catch (e) {
    console.error("[migration] living_brief migration failed:", e);
    throw e;
  }

  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_viewpoint_reports (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      report_number TEXT NOT NULL,
      generated_by_id INTEGER,
      generated_by_name TEXT,
      generated_by_title TEXT,
      generated_at TIMESTAMPTZ DEFAULT NOW(),
      report_date TIMESTAMPTZ,
      viewpoint_count INTEGER,
      health_score INTEGER,
      health_breakdown JSONB,
      filters_applied JSONB,
      watermark_type TEXT,
      submitted_to TEXT,
      is_executive_one_pager BOOLEAN DEFAULT false,
      snapshot JSONB NOT NULL,
      content_hash TEXT,
      superseded_by_report_id INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS lens_viewpoint_reports_project_idx ON lens_viewpoint_reports (project_id)`,
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS lens_viewpoint_reports_project_number_unique ON lens_viewpoint_reports (project_id, report_number)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_viewpoint_events (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      viewpoint_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      changed_by_id INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS lens_viewpoint_events_viewpoint_idx ON lens_viewpoint_events (viewpoint_id)`,
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS lens_issue_responses (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL,
      issue_id INTEGER NOT NULL,
      client_request_id TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      issue_mutation_version INTEGER NOT NULL,
      resulting_mutation_version INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      response TEXT NOT NULL,
      recommended_company TEXT,
      review_status TEXT NOT NULL DEFAULT 'pending_review',
      actor_user_id INTEGER NOT NULL,
      actor_company_name TEXT NOT NULL,
      reviewer_user_id INTEGER,
      review_decision TEXT,
      review_reason TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS lens_issue_responses_project_issue_request_unique
      ON lens_issue_responses(project_id, issue_id, client_request_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS lens_issue_responses_project_issue_created_idx
      ON lens_issue_responses(project_id, issue_id, created_at DESC)`);
    console.log(
      "[migration] lens_viewpoint_reports + lens_viewpoint_events + lens_issue_responses tables ensured",
    );
  } catch (e) {
    console.error(
      "[migration] lens_viewpoint reports/events migration failed:",
      e,
    );
    throw e;
  }
});

// The additive multi-viewpoint authority depends on the legacy lens_viewpoints
// table and columns ensured by the preceding startup barrier.
const lensIssueViewpointsStartupBarrier = queueDatabaseStartup(() =>
  ensureLensIssueViewpointsSchema(pool).then(() => {
    console.log("[migration] Lens Issue multi-viewpoint authority ensured");
  }),
);

const meetingLensStartupBarrier = queueDatabaseStartup(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS meeting_lens_viewpoint_links (
      id SERIAL PRIMARY KEY,
      project_id integer NOT NULL REFERENCES projects(id),
      meeting_id integer NOT NULL REFERENCES meeting_minutes(id),
      lens_viewpoint_id integer NOT NULL REFERENCES lens_viewpoints(id),
      viewpoint_id_snapshot text NOT NULL,
      display_id_snapshot text,
      navisworks_guid_snapshot text,
      bimlog_physical_id_snapshot text,
      source_physical_id_snapshot text,
      source_display_label_snapshot text,
      issue_group_id_snapshot text,
      note_snapshot text,
      floor_snapshot text,
      trade_snapshot text,
      responsible_snapshot text,
      status_snapshot text NOT NULL,
      lifecycle_status_snapshot text NOT NULL,
      revision_number_snapshot integer NOT NULL,
      captured_at_snapshot timestamptz,
      created_by_id integer NOT NULL REFERENCES users(id),
      created_at timestamp NOT NULL DEFAULT NOW()
    )`);
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS meeting_lens_viewpoint_links_meeting_lens_uidx ON meeting_lens_viewpoint_links (meeting_id, lens_viewpoint_id)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS meeting_lens_viewpoint_links_project_meeting_idx ON meeting_lens_viewpoint_links (project_id, meeting_id)`,
    );
    console.log("[migration] meeting_lens_viewpoint_links table ensured");
  } catch (e) {
    console.error(
      "[migration] meeting_lens_viewpoint_links migration failed:",
      e,
    );
    throw e;
  }
});

const deliveryWorkflowStartupBarrier = queueDatabaseStartup(async () => {
  await ensureDeliveryWorkflowRuntimeSchema();
  console.log("[migration] company delivery workflow templates and runtime ensured");
});

const coordinationKnowledgeStartupBarrier = queueDatabaseStartup(async () => {
  await ensureCoordinationKnowledgeSchema();
  console.log("[migration] Coordination Knowledge schema ensured");
});

const edtEngineStartupBarrier = queueDatabaseStartup(async () => {
  await ensureEdtEngineSchema();
  console.log("[migration] EDT engine additive schema ensured");
});

export const startupBarrier = Promise.all([
  waitForDatabaseStartup(),
  lensNextPublishingStartupBarrier,
  lensIssueViewpointsStartupBarrier,
  feedbackStartupBarrier,
  verifyFeedbackScannerStartup(),
  verifyFeedbackBackupStartup(),
  coordinatorStartupBarrier,
  telegramStartupBarrier,
  scheduleStartupBarrier,
  livingBriefAndLensStartupBarrier,
  meetingLensStartupBarrier,
  deliveryWorkflowStartupBarrier,
  coordinationKnowledgeStartupBarrier,
  edtEngineStartupBarrier,
  rfiMigrationReady.then((ready) => {
    if (!ready) throw new Error("RFI_SCHEMA_MIGRATION_FAILED");
  }),
]).then(() => undefined);

let workersStarted = false;
export function startWorkers(): void {
  if (workersStarted) return;
  workersStarted = true;
  startOverdueNotifier();
  startFeedbackNotificationWorker();
  startFeedbackScanWorker();
  startFeedbackBackupWorker();
  startFeedbackPackageSnapshotWorker();
  if (telegramWorkersReady) {
    startTelegramProductWorker();
    startNotificationOutboxWorker();
    startRfiNotificationWorker();
    startFeedbackTelegramDeliveryWorker();
  }
}

export default app;
