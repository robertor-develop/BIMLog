import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { projectsTable, projectMembersTable, projectCompanyBindingVersionsTable, lensNextModelBindingsTable, filesTable, usersTable, companiesTable } from "@workspace/db/schema";
import { eq, ne, count, inArray, and, sql, ilike } from "drizzle-orm";
import { CreateProjectBody, GetProjectParams } from "@workspace/api-zod";
import { authMiddleware, requireProjectMember } from "../middlewares/auth";
import { getRolesByPermission, getDefaultValue } from "../middlewares/config-validator";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { waitForFeaturePolicyMigration } from "../lib/feature-policy-migration";
import { normalizeLensNextModelKey, selectSingleAuthorizedLensNextBinding } from "../lib/lens-next-model-binding";
import { previewProjectRetirement, ProjectRetirementError, restoreProject, retireProject, setProjectWorkspaceState, setProjectWorkspaceStateBatch } from "../lib/project-retirement";

const router: IRouter = Router();

router.get("/projects", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;

    const memberRows = await db
      .select({ projectId: projectMembersTable.projectId, role: projectMembersTable.role })
      .from(projectMembersTable)
      .where(and(eq(projectMembersTable.userId, userId), eq(projectMembersTable.status, "active")));

    const projectIds = memberRows.map((m) => m.projectId);
    if (projectIds.length === 0) {
      res.json([]);
      return;
    }

    const roleMap: Record<number, string> = {};
    memberRows.forEach(m => { roleMap[m.projectId] = m.role; });

    const projects = await db
      .select()
      .from(projectsTable)
      .where(and(inArray(projectsTable.id, projectIds), ne(projectsTable.status, "archived")));

    const results = await Promise.all(
      projects.map(async (p) => {
        const [memberCount] = await db
          .select({ count: count() })
          .from(projectMembersTable)
          .where(and(eq(projectMembersTable.projectId, p.id), eq(projectMembersTable.status, "active")));

        const [fileCount] = await db
          .select({ count: count() })
          .from(filesTable)
          .where(eq(filesTable.projectId, p.id));

        return {
          ...p,
          createdAt: p.createdAt.toISOString(),
          updatedAt: p.updatedAt.toISOString(),
          memberCount: memberCount.count,
          fileCount: fileCount.count,
          userRole: roleMap[p.id] || "",
        };
      })
    );

    res.json(results);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    res.status(500).json({ error: message });
  }
});

// Minimal, read-only endpoint for the external Navisworks plugin (a lightweight
// C# client with manual JSON parsing). Populates a project-selection dropdown so
// the user picks a real project NAME instead of typing a raw numeric Project ID.
// Returns ONLY { "projects": [ { id, name, code }, ... ] } — no other fields and
// none of the heavy per-project count queries the full GET /projects does.
// Scoped to the caller's current active memberships and current company context.
// Global administrators still need their own active membership in this lightweight list.
// MUST be registered before GET /projects/:projectId so
// the literal "list-for-plugin" path is not captured as an :projectId param.
// Does NOT touch the existing GET /projects route.
router.get("/projects/list-for-plugin", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;

    const projects = await db
      .selectDistinct({ id: projectsTable.id, name: projectsTable.name, code: projectsTable.code })
      .from(projectsTable)
      .innerJoin(projectMembersTable,and(eq(projectMembersTable.projectId,projectsTable.id),eq(projectMembersTable.userId,userId),eq(projectMembersTable.status,"active")))
      .innerJoin(usersTable,eq(usersTable.id,userId))
      .where(and(ne(projectsTable.status,"archived"),sql`(${usersTable.isSuperAdmin}=true OR ${usersTable.companyId}=COALESCE((SELECT company_id FROM project_company_binding_versions WHERE project_id=${projectsTable.id} ORDER BY version DESC LIMIT 1),(SELECT company_id FROM users project_creator WHERE project_creator.id=${projectsTable.createdById})))`))
      .orderBy(projectsTable.code,projectsTable.id);

    res.set({"Cache-Control":"private, no-store","X-BIMLog-Caller-Id":String(userId)}).json({ projects });
  } catch (error) {
    console.error("[plugin-project-directory] request failed",error instanceof Error?error.name:"UnknownError");
    res.status(500).json({ error: "The authorized plugin project directory is temporarily unavailable. Retry the read." });
  }
});

router.post("/lens-next/model-bindings/resolve", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const modelBindingKey = normalizeLensNextModelKey(req.body?.modelBindingKey);
    const managedProjectId = req.body?.managedProjectId == null ? null : Number(req.body.managedProjectId);
    const explicitProjectId = req.body?.explicitProjectId == null ? null : Number(req.body.explicitProjectId);
    if (managedProjectId !== null && (!Number.isSafeInteger(managedProjectId) || managedProjectId <= 0)) {
      res.status(400).json({ error: "invalid_managed_project_id" }); return;
    }
    if (explicitProjectId !== null && (!Number.isSafeInteger(explicitProjectId) || explicitProjectId <= 0)) {
      res.status(400).json({ error: "invalid_explicit_project_id" }); return;
    }
    const memberships = await db.select({ projectId: projectMembersTable.projectId }).from(projectMembersTable).where(and(eq(projectMembersTable.userId, userId),eq(projectMembersTable.status,"active")));
    const authorizedIds = memberships.map((row) => row.projectId);
    if (authorizedIds.length === 0) { res.status(403).json({ error: "no_authorized_projects" }); return; }
    if (managedProjectId !== null) {
      if (!authorizedIds.includes(managedProjectId)) { res.status(403).json({ error: "managed_project_not_authorized" }); return; }
      res.json({ projectId: managedProjectId, modelBindingKey, source: "managed_metadata" }); return;
    }
    if (explicitProjectId !== null) {
      if (!authorizedIds.includes(explicitProjectId)) { res.status(403).json({ error: "explicit_project_not_authorized" }); return; }
      res.json({ projectId: explicitProjectId, modelBindingKey, source: "explicit_user_selection" }); return;
    }
    const existing = await db.select().from(lensNextModelBindingsTable)
      .where(and(eq(lensNextModelBindingsTable.modelBindingKey, modelBindingKey), eq(lensNextModelBindingsTable.status, "active")));
    const existingProjectId = selectSingleAuthorizedLensNextBinding(existing.map((row) => row.projectId), authorizedIds);
    if (existingProjectId !== null) {
      res.json({ projectId: existingProjectId, modelBindingKey, source: "existing_registry" }); return;
    }
    res.json({ projectId: null, modelBindingKey, source: "explicit_user_selection_required" });
  } catch (error) {
    if (error instanceof Error && error.message === "invalid_model_binding_key") { res.status(400).json({ error: error.message }); return; }
    res.status(500).json({ error: "model_binding_resolution_failed" });
  }
});

router.get("/projects/workspace-register", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const [[freshActor], adminRoles] = await Promise.all([
      db.select({ isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, userId)).limit(1),
      getRolesByPermission("admin"),
    ]);
    const memberRows = await db.select({ projectId: projectMembersTable.projectId, role: projectMembersTable.role })
      .from(projectMembersTable).where(eq(projectMembersTable.userId, userId));
    if (memberRows.length === 0) { res.json([]); return; }
    const roleMap = new Map(memberRows.map(row => [row.projectId, row.role]));
    const rows = await db.select().from(projectsTable).where(inArray(projectsTable.id, [...roleMap.keys()]));
    const results = await Promise.all(rows.map(async project => {
      const [[members], [files]] = await Promise.all([
        db.select({ value: count() }).from(projectMembersTable).where(eq(projectMembersTable.projectId, project.id)),
        db.select({ value: count() }).from(filesTable).where(eq(filesTable.projectId, project.id)),
      ]);
      const workspaceGroup = project.status === "archived" ? "retired"
        : project.status === "testing" ? "testing" : "active";
      return { ...project, createdAt: project.createdAt.toISOString(), updatedAt: project.updatedAt.toISOString(),
        memberCount: Number(members.value), fileCount: Number(files.value), userRole: roleMap.get(project.id) || "", workspaceGroup,
        canManageLifecycle: Boolean(freshActor?.isSuperAdmin || project.createdById === userId || adminRoles.includes(roleMap.get(project.id) || "")) };
    }));
    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects/workspace-state/batch", authMiddleware, async (req, res) => {
  try {
    const adminRoles = await getRolesByPermission("admin");
    res.json(await setProjectWorkspaceStateBatch(req.user!, adminRoles, req.body || {}));
  } catch (error) {
    if (error instanceof ProjectRetirementError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects", authMiddleware, async (req, res) => {
  try {
    await waitForFeaturePolicyMigration();
    const body = CreateProjectBody.parse(req.body);
    const userId = req.user!.userId;

    const defaultStatus = await getDefaultValue("project_status");
    const adminRoles = await getRolesByPermission("admin");
    if (adminRoles.length === 0) {
      res.status(500).json({ error: "No admin role configured. Seed the config_options table with member_role entries." });
      return;
    }
    const project = await db.transaction(async (tx) => {
      const [freshActor] = await tx.select({ companyId: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
      if (!freshActor) throw new Error("Current database company could not be verified.");
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${freshActor.companyId}::integer, hashtext(${body.code}))`);
      const [conflict] = await tx.select({ id: projectsTable.id }).from(projectsTable)
        .where(and(eq(projectsTable.code, body.code), ne(projectsTable.status, "archived"),
          sql`COALESCE((SELECT company_id FROM project_company_binding_versions WHERE project_id=${projectsTable.id} ORDER BY version DESC LIMIT 1),
            (SELECT company_id FROM users WHERE id=${projectsTable.createdById})) = ${freshActor.companyId}`)).limit(1);
      if (conflict) return null;
      const [created] = await tx.insert(projectsTable).values({
          name: body.name, description: body.description || null, code: body.code, status: defaultStatus, createdById: userId,
        }).returning();
      await tx.insert(projectMembersTable).values({ projectId: created.id, userId, role: adminRoles[0] });
      await tx.insert(projectCompanyBindingVersionsTable).values({
        id: crypto.randomUUID(), projectId: created.id, companyId: freshActor.companyId, version: 1, boundById: userId,
        reasonCode: "AUTHENTICATED_PROJECT_CREATION",
        explanationEn: "Company binding established from the creator's freshly verified company during project creation.",
        explanationEs: "Vinculación de empresa establecida desde la empresa del creador verificada nuevamente durante la creación del proyecto.",
        auditEvidence: { source: "authenticated_project_creation" },
      });
      return created;
    });

    if (!project) {
      res.status(409).json({ code: "PROJECT_CODE_IN_USE", error: "This project code is in use in your company." });
      return;
    }
    res.status(201).json({
      ...project,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
      memberCount: 1,
      fileCount: 0,
      userRole: adminRoles[0],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bad request";
    res.status(400).json({ error: message });
  }
});

router.get("/projects/:projectId", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = GetProjectParams.parse({ projectId: req.params.projectId });

    const projects = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .limit(1);

    if (projects.length === 0) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const p = projects[0];

    const [memberCount] = await db
      .select({ count: count() })
      .from(projectMembersTable)
      .where(eq(projectMembersTable.projectId, p.id));

    const [fileCount] = await db
      .select({ count: count() })
      .from(filesTable)
      .where(eq(filesTable.projectId, p.id));

    res.json({
      ...p,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      memberCount: memberCount.count,
      fileCount: fileCount.count,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    res.status(500).json({ error: message });
  }
});

router.get("/projects/:projectId/retirement-preview", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = GetProjectParams.parse({ projectId: req.params.projectId });
    const adminRoles = await getRolesByPermission("admin");
    res.json(await previewProjectRetirement(req.user!, projectId, adminRoles));
  } catch (error) {
    if (error instanceof ProjectRetirementError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects/:projectId/retire", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = GetProjectParams.parse({ projectId: req.params.projectId });
    const adminRoles = await getRolesByPermission("admin");
    res.json(await retireProject(req.user!, projectId, adminRoles, req.body || {}));
  } catch (error) {
    if (error instanceof ProjectRetirementError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects/:projectId/restore", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = GetProjectParams.parse({ projectId: req.params.projectId });
    const adminRoles = await getRolesByPermission("admin");
    res.json(await restoreProject(req.user!, projectId, adminRoles, req.body || {}));
  } catch (error) {
    if (error instanceof ProjectRetirementError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.post("/projects/:projectId/workspace-state", authMiddleware, requireProjectMember(), async (req, res) => {
  try {
    const { projectId } = GetProjectParams.parse({ projectId: req.params.projectId });
    const adminRoles = await getRolesByPermission("admin");
    res.json(await setProjectWorkspaceState(req.user!, projectId, adminRoles, req.body || {}));
  } catch (error) {
    if (error instanceof ProjectRetirementError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
  }
});

router.delete("/projects/:projectId", authMiddleware, requireProjectMember(), (_req, res) => {
  res.status(405).json({ error: "Hard project deletion is disabled. Preview and confirm project retirement instead.", code: "PROJECT_HARD_DELETE_DISABLED" });
});

router.post("/projects/:projectId/assign-company-user", authMiddleware, requireProjectMember("project_admin"), async (req, res) => {
  try {
    const projectId = parseInt(String(req.params.projectId), 10);
    const { companyCode, userId, newUserData } = req.body as {
      companyCode: string;
      userId?: number;
      newUserData?: { fullName: string; email: string; companyName: string };
    };

    if (!companyCode) {
      res.status(400).json({ error: "companyCode is required" });
      return;
    }

    const project = (await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1))[0];
    if (!project) { res.status(404).json({ error: "Project not found" }); return; }

    let assignUserId: number;

    if (userId) {
      const existingUser = (await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1))[0];
      if (!existingUser) { res.status(404).json({ error: "User not found" }); return; }
      assignUserId = existingUser.id;
    } else if (newUserData) {
      if (!newUserData.fullName || !newUserData.email || !newUserData.companyName) {
        res.status(400).json({ error: "newUserData requires fullName, email, companyName" });
        return;
      }

      const existingByEmail = (await db.select().from(usersTable).where(eq(usersTable.email, newUserData.email.toLowerCase())).limit(1))[0];
      if (existingByEmail) {
        assignUserId = existingByEmail.id;
      } else {
        let company = (await db.select().from(companiesTable).where(ilike(companiesTable.name, newUserData.companyName)).limit(1))[0];
        if (!company) {
          [company] = await db.insert(companiesTable).values({ name: newUserData.companyName }).returning();
        }

          const tempPassword = await bcrypt.hash(crypto.randomBytes(32).toString("base64url"), 10);
        const [newUser] = await db.insert(usersTable).values({
          email: newUserData.email.toLowerCase(),
          fullName: newUserData.fullName,
          companyId: company.id,
          passwordHash: tempPassword,
        }).returning();
        assignUserId = newUser.id;
      }
    } else {
      res.status(400).json({ error: "Either userId or newUserData is required" });
      return;
    }

    const existingMember = (await db.select().from(projectMembersTable)
      .where(and(eq(projectMembersTable.projectId, projectId), eq(projectMembersTable.userId, assignUserId))).limit(1))[0];

    if (existingMember) {
        if (existingMember.status !== "active") { res.status(409).json({code:"USER_ASSIGNMENT_INACTIVE",error:"Membership is inactive. Review it in the project team before assigning; no access was restored."}); return; }
        res.json({ ok: true, message: "User already an active project member", memberId: existingMember.id, userId: assignUserId, role:existingMember.role, status:existingMember.status, companyCode, existing:true });
      return;
    }

    const [member] = await db.insert(projectMembersTable).values({
      projectId,
      userId: assignUserId,
      role: "viewer",
      status: "active",
    }).returning();

    const user = (await db.select({ fullName: usersTable.fullName, email: usersTable.email }).from(usersTable).where(eq(usersTable.id, assignUserId)).limit(1))[0];

    res.json({
      ok: true,
      memberId: member.id,
      userId: assignUserId,
      userName: user?.fullName,
      userEmail: user?.email,
      companyCode,
      role:member.role,
      status:member.status,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    res.status(500).json({ error: message });
  }
});

export default router;
