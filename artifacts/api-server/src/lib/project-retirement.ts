import { db } from "@workspace/db";
import { adminActionsLogTable, filesTable, projectMembersTable, projectsTable, usersTable } from "@workspace/db/schema";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { collectProjectRetirementInventory, PROJECT_RETIREMENT_INVENTORY_VERSION, PROJECT_RETIREMENT_OWNERSHIP, totalProjectRetirementRecords } from "./project-retirement-inventory";
import { gaProtectedProjectById, isGaProtectedProjectId } from "./ga-protected-projects";

export const COMPLETE_PROJECT_DEPENDENT_TABLE_COUNT = 189;

export class ProjectRetirementError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) {
    super(message); this.name = "ProjectRetirementError";
  }
}

type Actor = { userId: number; email: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

async function rejectProtectedProjectMutation(actor: Actor, projectId: number, attemptedAction: string) {
  if (!isGaProtectedProjectId(projectId)) return;
  const protectedProject = gaProtectedProjectById(projectId)!;
  await db.insert(adminActionsLogTable).values({
    adminUserId: actor.userId,
    adminEmail: actor.email,
    action: "deny_protected_project_mutation",
    targetType: "project",
    targetId: String(projectId),
    details: {
      attemptedAction,
      projectCode: protectedProject.code,
      projectName: protectedProject.name,
      reason: "GA_PROTECTED_PROJECT",
      deniedAt: new Date().toISOString(),
    },
  });
  throw new ProjectRetirementError("GA_PROTECTED_PROJECT", 409, `${protectedProject.code} is protected from lifecycle and cleanup changes.`);
}

async function requireAuthority(executor: Executor, actor: Actor, project: { id: number; createdById: number }, adminRoles: string[]) {
  const [fresh] = await executor.select({ email: usersTable.email, isSuperAdmin: usersTable.isSuperAdmin })
    .from(usersTable).where(eq(usersTable.id, actor.userId)).limit(1);
  if (!fresh || fresh.email.toLowerCase() !== actor.email.toLowerCase())
    throw new ProjectRetirementError("PROJECT_RETIREMENT_ACTOR_MISMATCH", 403, "The authenticated actor could not be verified.");
  if (fresh.isSuperAdmin || project.createdById === actor.userId) return fresh.email;
  const [member] = await executor.select({ role: projectMembersTable.role, status: projectMembersTable.status })
    .from(projectMembersTable).where(and(eq(projectMembersTable.projectId, project.id), eq(projectMembersTable.userId, actor.userId))).limit(1);
  if (!member || member.status !== "active" || !adminRoles.includes(member.role))
    throw new ProjectRetirementError("PROJECT_RETIREMENT_FORBIDDEN", 403, "Only an authorized project administrator can manage this project's retirement state.");
  return fresh.email;
}

async function counts(executor: Executor, projectId: number) {
  const [[members], [files]] = await Promise.all([
    executor.select({ count: count() }).from(projectMembersTable).where(eq(projectMembersTable.projectId, projectId)),
    executor.select({ count: count() }).from(filesTable).where(eq(filesTable.projectId, projectId)),
  ]);
  return { memberCount: Number(members.count), fileCount: Number(files.count) };
}

export async function previewProjectRetirement(actor: Actor, projectId: number, adminRoles: string[]) {
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
  if (!project) throw new ProjectRetirementError("PROJECT_NOT_FOUND", 404, "Project not found.");
  await requireAuthority(db, actor, project, adminRoles);
  const recordCounts = await collectProjectRetirementInventory(projectId);
  return { projectId, projectName: project.name, projectCode: project.code, currentStatus: project.status,
    expectedUpdatedAt: project.updatedAt.toISOString(), confirmationText: project.code, strategy: "archive",
    completeProjectDependentTableCount: COMPLETE_PROJECT_DEPENDENT_TABLE_COUNT, recordsPreserved: true,
    inventoryVersion: PROJECT_RETIREMENT_INVENTORY_VERSION, recordCounts, totalInventoriedRecords: totalProjectRetirementRecords(recordCounts),
    ownership: PROJECT_RETIREMENT_OWNERSHIP,
    ...(await counts(db, projectId)) };
}

export async function retireProject(actor: Actor, projectId: number, adminRoles: string[], input: { confirmation?: unknown; expectedUpdatedAt?: unknown }) {
  await rejectProtectedProjectMutation(actor, projectId, "retire_project");
  return db.transaction(async (tx) => {
    // Lock the row before reading it so the verified preview identity remains
    // stable through the archive update. PostgreSQL can retain more timestamp
    // precision than JavaScript Date/ISO, so an equality predicate on the
    // round-tripped timestamp can reject an otherwise unchanged project.
    await tx.execute(sql`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`);
    const [project] = await tx.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    if (!project) throw new ProjectRetirementError("PROJECT_NOT_FOUND", 404, "Project not found.");
    const email = await requireAuthority(tx, actor, project, adminRoles);
    if (input.confirmation !== project.code)
      throw new ProjectRetirementError("PROJECT_RETIREMENT_CONFIRMATION_MISMATCH", 409, `Type the exact project code "${project.code}" to confirm retirement.`);
    if (input.expectedUpdatedAt !== project.updatedAt.toISOString())
      throw new ProjectRetirementError("PROJECT_RETIREMENT_PREVIEW_STALE", 409, "The project changed after the retirement preview.");
    if (project.status === "archived") return { retired: true, alreadyRetired: true, projectId, status: "archived" };
    const impact = await counts(tx, projectId);
    const retiredAt = new Date();
    const [updated] = await tx.update(projectsTable).set({ status: "archived", updatedAt: retiredAt })
      .where(eq(projectsTable.id, projectId)).returning();
    if (!updated) throw new ProjectRetirementError("PROJECT_RETIREMENT_CONCURRENT_CHANGE", 409, "The project changed during retirement. No retirement was committed.");
    await tx.insert(adminActionsLogTable).values({ adminUserId: actor.userId, adminEmail: email, action: "retire_project",
      targetType: "project", targetId: String(projectId), details: { projectName: project.name, projectCode: project.code,
        previousStatus: project.status, newStatus: "archived", retiredAt: retiredAt.toISOString(), strategy: "archive",
        completeProjectDependentTableCount: COMPLETE_PROJECT_DEPENDENT_TABLE_COUNT, recordsPreserved: true, ...impact } });
    return { retired: true, alreadyRetired: false, projectId, status: "archived", retiredAt: retiredAt.toISOString(),
      completeProjectDependentTableCount: COMPLETE_PROJECT_DEPENDENT_TABLE_COUNT, recordsPreserved: true, ...impact };
  });
}

export async function restoreProject(actor: Actor, projectId: number, adminRoles: string[], input: { confirmation?: unknown; expectedUpdatedAt?: unknown }) {
  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1).for("update");
    if (!project) throw new ProjectRetirementError("PROJECT_NOT_FOUND", 404, "Project not found.");
    const email = await requireAuthority(tx, actor, project, adminRoles);
    if (project.status !== "archived")
      throw new ProjectRetirementError("PROJECT_NOT_RETIRED", 409, "Only a retired project can be restored.");
    if (input.confirmation !== project.code)
      throw new ProjectRetirementError("PROJECT_RESTORATION_CONFIRMATION_MISMATCH", 409, `Type the exact project code "${project.code}" to confirm restoration.`);
    if (input.expectedUpdatedAt !== project.updatedAt.toISOString())
      throw new ProjectRetirementError("PROJECT_RESTORATION_PREVIEW_STALE", 409, "The project changed after the restoration preview.");
    const restoredAt = new Date();
    const [updated] = await tx.update(projectsTable).set({ status: "active", updatedAt: restoredAt })
      .where(and(eq(projectsTable.id, projectId), eq(projectsTable.status, "archived"))).returning();
    if (!updated) throw new ProjectRetirementError("PROJECT_RESTORATION_CONCURRENT_CHANGE", 409, "The project changed during restoration. No restoration was committed.");
    const recordCounts = await collectProjectRetirementInventory(projectId);
    await tx.insert(adminActionsLogTable).values({ adminUserId: actor.userId, adminEmail: email, action: "restore_project",
      targetType: "project", targetId: String(projectId), details: { projectName: project.name, projectCode: project.code,
        previousStatus: "archived", newStatus: "active", restoredAt: restoredAt.toISOString(), recordsPreserved: true,
        inventoryVersion: PROJECT_RETIREMENT_INVENTORY_VERSION, recordCounts } });
    return { restored: true, projectId, status: "active", restoredAt: restoredAt.toISOString(), recordsPreserved: true, recordCounts };
  });
}

export async function setProjectWorkspaceState(actor: Actor, projectId: number, adminRoles: string[], input: { state?: unknown; expectedUpdatedAt?: unknown }) {
  await rejectProtectedProjectMutation(actor, projectId, "change_project_workspace_state");
  return db.transaction(async (tx) => {
    // Keep PostgreSQL precision for the atomic write. JS Date loses microseconds.
    const [observed] = await tx.select({
      project: projectsTable,
      stamp: sql<string>`${projectsTable.updatedAt}::text`,
    }).from(projectsTable).where(eq(projectsTable.id, projectId)).limit(1);
    const project = observed?.project;
    if (!observed || !project) throw new ProjectRetirementError("PROJECT_NOT_FOUND", 404, "Project not found.");
    const email = await requireAuthority(tx, actor, project, adminRoles);
    if (project.status === "archived")
      throw new ProjectRetirementError("PROJECT_WORKSPACE_STATE_RETIRED", 409, "Restore the project before changing its workspace state.");
    const state = input.state === "testing" ? "testing" : input.state === "active" ? "active" : null;
    if (!state) throw new ProjectRetirementError("PROJECT_WORKSPACE_STATE_INVALID", 400, "Workspace state must be active or testing.");
    if (input.expectedUpdatedAt !== project.updatedAt.toISOString())
      throw new ProjectRetirementError("PROJECT_WORKSPACE_STATE_STALE", 409, "The project changed before its workspace state was saved.");
    if (project.status === state) return { changed: false, projectId, status: state, updatedAt: project.updatedAt.toISOString() };
    // Advance beyond the observed version even when the clock remains in the same millisecond.
    const changedAt = new Date(Math.max(Date.now(), project.updatedAt.getTime() + 1));
    const [updated] = await tx.update(projectsTable).set({ status: state, updatedAt: changedAt })
      .where(and(eq(projectsTable.id, projectId), sql`${projectsTable.updatedAt} = ${observed.stamp}::timestamp`)).returning();
    if (!updated) throw new ProjectRetirementError("PROJECT_WORKSPACE_STATE_CONCURRENT_CHANGE", 409, "The project changed while its workspace state was being saved.");
    await tx.insert(adminActionsLogTable).values({ adminUserId: actor.userId, adminEmail: email, action: "change_project_workspace_state",
      targetType: "project", targetId: String(projectId), details: { projectName: project.name, projectCode: project.code,
        previousStatus: project.status, newStatus: state, changedAt: changedAt.toISOString(), recordsPreserved: true } });
    return { changed: true, projectId, status: state, updatedAt: changedAt.toISOString(), recordsPreserved: true };
  });
}

export async function setProjectWorkspaceStateBatch(actor: Actor, adminRoles: string[], input: { state?: unknown; items?: unknown }) {
  const state = input.state === "testing" ? "testing" : input.state === "active" ? "active" : null;
  if (!state) throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_STATE_INVALID", 400, "Workspace state must be active or testing.");
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50)
    throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_SIZE_INVALID", 400, "Select between 1 and 50 projects.");
  const items = input.items.map((raw) => {
    const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const projectId = Number(item.projectId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || typeof item.expectedUpdatedAt !== "string")
      throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_ITEM_INVALID", 400, "Every selected project requires a valid id and version.");
    return { projectId, expectedUpdatedAt: item.expectedUpdatedAt };
  });
  if (new Set(items.map(item => item.projectId)).size !== items.length)
    throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_DUPLICATE", 400, "Each project can appear only once.");

  for (const item of items) await rejectProtectedProjectMutation(actor, item.projectId, "change_project_workspace_state_batch");

  return db.transaction(async (tx) => {
    const projects = await tx.select().from(projectsTable).where(inArray(projectsTable.id, items.map(item => item.projectId)));
    const byId = new Map(projects.map(project => [project.id, project]));
    const verified = [] as Array<{ project: typeof projects[number]; actorEmail: string }>;
    for (const item of items) {
      const project = byId.get(item.projectId);
      if (!project) throw new ProjectRetirementError("PROJECT_NOT_FOUND", 404, `Project ${item.projectId} was not found.`);
      const actorEmail = await requireAuthority(tx, actor, project, adminRoles);
      if (project.status === "archived")
        throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_RETIRED", 409, `Restore ${project.code} before changing its workspace state.`);
      if (item.expectedUpdatedAt !== project.updatedAt.toISOString())
        throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_STALE", 409, `${project.code} changed after selection. No projects were changed.`);
      verified.push({ project, actorEmail });
    }

    const results = [] as Array<{ projectId: number; status: string; changed: boolean; updatedAt: string }>;
    for (const { project, actorEmail } of verified) {
      if (project.status === state) {
        results.push({ projectId: project.id, status: state, changed: false, updatedAt: project.updatedAt.toISOString() });
        continue;
      }
      const changedAt = new Date();
      const [updated] = await tx.update(projectsTable).set({ status: state, updatedAt: changedAt })
        .where(and(eq(projectsTable.id, project.id), eq(projectsTable.updatedAt, project.updatedAt))).returning();
      if (!updated) throw new ProjectRetirementError("PROJECT_WORKSPACE_BATCH_CONCURRENT_CHANGE", 409, `${project.code} changed while the batch was saving. No projects were changed.`);
      await tx.insert(adminActionsLogTable).values({ adminUserId: actor.userId, adminEmail: actorEmail, action: "change_project_workspace_state_batch",
        targetType: "project", targetId: String(project.id), details: { projectName: project.name, projectCode: project.code,
          previousStatus: project.status, newStatus: state, changedAt: changedAt.toISOString(), recordsPreserved: true, batchSize: items.length } });
      results.push({ projectId: project.id, status: state, changed: true, updatedAt: changedAt.toISOString() });
    }
    return { state, requestedCount: items.length, changedCount: results.filter(result => result.changed).length, recordsPreserved: true, results };
  });
}
