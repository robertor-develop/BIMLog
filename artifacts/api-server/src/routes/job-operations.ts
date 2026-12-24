import { Router } from "express";
import { authMiddleware } from "../middlewares/auth";
import { FinancialControlError } from "../lib/financial-control-contract";
import {
  advanceWorkItemDeliveryPhase,
  approveWorkItemDeliveryPhase,
  assignWorkItemDeliveryRole,
  getWorkItemDeliveryWorkflow,
  linkWorkItemDeliveryEvidence,
  reopenWorkItemDeliveryPhase,
  setWorkItemDeliveryStep,
} from "../lib/delivery-workflow-runtime";
import {
  addJobOperationTime,
  createJobBudgetBaseline,
  createJobBudgetVarianceReview,
  createJobOperationPackage,
  createJobOperationPricedAssignment,
  getJobOperations,
  linkJobOperationDocumentConnection,
  linkJobOperationDeliverable,
  reassignJobOperationResource,
  unlinkJobOperationDocumentConnection,
  unlinkJobOperationDeliverable,
  updateJobOperationPackage,
  updateJobOperationTask,
  updateJobBudgetVarianceReview,
} from "../lib/job-operations-service";
import { decideInternalCostVersion, proposeInternalCostPolicy, proposeMemberInternalCostProfile } from "../lib/internal-cost-governance";
import { jobOperationScope } from "../lib/job-operations-service";
import { decideFloorHourEstimate, proposeFloorHourEstimate } from "../lib/floor-hour-cost-governance";

const router = Router();
router.use("/projects/:projectId/operations", authMiddleware);

const errorEs: Record<string, string> = {
  EDT_DIRECTOR_APPROVAL_PENDING: "Puede planificar. El director de operaciones debe aprobar la EDT antes de ejecutar el trabajo.",
  JOB_OPERATIONS_COMPANY_MISMATCH: "El proyecto pertenece a otra empresa.",
  JOB_OPERATIONS_DOCUMENT_TARGET_TYPE_INVALID: "El tipo de destino de la conexión no es válido.",
  JOB_OPERATIONS_DOCUMENT_ENTITY_TYPE_INVALID: "El tipo de documento de la conexión no es válido.",
  JOB_OPERATIONS_DOCUMENT_ENTITY_NOT_FOUND: "No se encontró el documento canónico en este proyecto.",
  JOB_OPERATIONS_DOCUMENT_CONNECTION_NOT_FOUND: "No se encontró la conexión del documento.",
  JOB_OPERATIONS_DOCUMENT_CONNECTION_DENIED: "No tiene permiso para administrar esta conexión.",
  JOB_OPERATIONS_DOCUMENT_TARGET_STALE: "La tarea o el paquete seleccionado ya no está activo.",
  JOB_OPERATIONS_DOCUMENT_CONNECTION_STALE: "El documento canónico conectado ya no está disponible.",
  JOB_OPERATIONS_DOCUMENT_CONNECTION_ID_CONFLICT: "El identificador de la conexión ya pertenece a otra solicitud.",
  JOB_OPERATIONS_DOCUMENT_CONNECTION_CONFLICT: "La conexión cambió en otra sesión. Recargue antes de guardar.",
  JOB_OPERATIONS_PROJECT_NOT_FOUND: "No se encontró el proyecto.",
  JOB_OPERATIONS_MEMBERSHIP_REQUIRED: "Debe ser miembro activo del proyecto.",
  JOB_OPERATIONS_TASK_NOT_FOUND: "No se encontró la tarea.",
  JOB_OPERATIONS_TASK_CONTROL_DENIED: "Solamente el líder del proyecto o los miembros asignados pueden actualizar esta tarea.",
  JOB_OPERATIONS_REASSIGN_DENIED: "Solamente el líder del proyecto puede reasignar recursos.",
  JOB_OPERATIONS_ASSIGNEE_INVALID: "La persona asignada debe ser miembro activo del proyecto.",
  JOB_OPERATIONS_ASSIGNMENT_INVALID: "La asignación seleccionada no corresponde a esta tarea.",
  JOB_OPERATIONS_TIME_DENIED: "Los miembros del equipo solamente pueden registrar sus propias horas.",
  JOB_OPERATIONS_FILE_INVALID: "Seleccione un archivo activo de este proyecto.",
  JOB_OPERATIONS_DELIVERABLE_DENIED: "Solamente el líder del proyecto o el miembro asignado puede administrar este entregable.",
  JOB_OPERATIONS_DELIVERABLE_NOT_FOUND: "No se encontró el vínculo del entregable.",
  JOB_OPERATIONS_WORK_ITEM_NOT_FOUND: "No se encontró la partida de trabajo activada.",
  JOB_OPERATIONS_PACKAGE_NOT_FOUND: "No se encontró el paquete de trabajo.",
  JOB_OPERATIONS_PACKAGE_MANAGE_DENIED: "Solamente el líder del proyecto puede definir paquetes de trabajo.",
  JOB_OPERATIONS_PACKAGE_CONTROL_DENIED: "Solamente el líder del proyecto o la persona responsable puede actualizar este paquete.",
  JOB_OPERATIONS_PACKAGE_CODE_CONFLICT: "El código del paquete ya existe en este proyecto.",
  JOB_OPERATIONS_PACKAGE_TASKS_INVALID: "Seleccione tareas válidas de la misma partida activada.",
  JOB_OPERATIONS_PACKAGE_TYPE_INVALID: "El tipo de paquete no es válido.",
  JOB_OPERATIONS_PACKAGE_STATUS_INVALID: "El estado del paquete no es válido.",
  JOB_OPERATIONS_PACKAGE_TRANSITION_INVALID: "Ese cambio de estado no está permitido para el paquete.",
  JOB_OPERATIONS_STALE: "Este registro cambió en otra sesión. Recargue antes de guardar.",
  JOB_OPERATIONS_HOURS_INVALID: "Las horas deben ser mayores que cero y no pueden exceder 24.",
  JOB_OPERATIONS_DATE_INVALID: "La fecha de trabajo no es válida.",
  JOB_OPERATIONS_DATE_RANGE_INVALID: "La fecha inicial de la tarea no puede ser posterior a su fecha límite.",
  JOB_OPERATIONS_DEPENDENCIES_INVALID: "Las dependencias de la tarea no son válidas.",
  JOB_OPERATIONS_DEPENDENCY_CYCLE: "Las dependencias de la tarea no pueden formar un ciclo.",
  JOB_OPERATIONS_SCHEDULE_DENIED: "Solamente el líder del proyecto puede cambiar fechas o dependencias.",
  JOB_OPERATIONS_PROGRESS_INVALID: "El progreso debe ser un número entero de 0 a 100.",
  JOB_OPERATIONS_STATUS_INVALID: "El estado de la tarea no es válido.",
  JOB_OPERATIONS_DELIVERABLE_TYPE_INVALID: "El tipo de entregable no es válido.",
  JOB_OPERATIONS_ID_INVALID: "El identificador proporcionado no es válido.",
  JOB_OPERATIONS_TEXT_INVALID: "El texto proporcionado no es válido.",
  JOB_BUDGET_MANAGE_DENIED: "Solamente el líder del proyecto puede administrar la gobernanza del presupuesto.",
  JOB_BUDGET_INTAKE_REQUIRED: "Active el Ingreso del Trabajo antes de congelar la línea base.",
  JOB_BUDGET_ENTITLEMENT_REQUIRED: "La Gobernanza del Presupuesto requiere acceso a Presupuesto o al Planificador de Costos y Valor.",
  JOB_BUDGET_REVISION_REASON_REQUIRED: "Una revisión requiere una justificación de al menos 10 caracteres.",
  JOB_BUDGET_BASELINE_REQUIRED: "Primero congele la línea base del presupuesto de ejecución.",
  JOB_BUDGET_METRIC_INVALID: "La métrica de variación no es válida.",
  JOB_BUDGET_OVERRUN_REQUIRED: "La métrica seleccionada no excede actualmente su línea base.",
  JOB_BUDGET_REVIEW_STATUS_INVALID: "El estado de revisión no es válido.",
  FLOOR_HOUR_CEO_APPROVAL_REQUIRED: "Solo la autoridad del CEO puede aprobar o rechazar el estimado de horas del piso.",
  FLOOR_HOUR_LOCATION_REQUIRED: "La partida necesita una ubicación o piso canónico antes de proponer el estimado.",
  FLOOR_HOUR_POLICY_REQUIRED: "Primero apruebe la política empresarial de costo interno.",
  FLOOR_HOUR_MANAGE_DENIED: "Solamente la gobernanza autorizada del proyecto puede proponer el estimado de horas del piso.",
  FLOOR_HOUR_REASON_INVALID: "El motivo debe contener entre 10 y 1000 caracteres.",
  FLOOR_HOUR_DECISION_INVALID: "La decisión debe ser aprobada o rechazada.",
  FLOOR_HOUR_VERSION_NOT_PENDING: "El estimado no existe o ya no está pendiente.",
  INTERNAL_COST_MANAGE_DENIED: "Solamente la gobernanza autorizada del proyecto o la empresa puede proponer costos internos.",
  INTERNAL_COST_KIND_INVALID: "El tipo de gobernanza de costo interno no es válido.",
};

const run = (handler: (req: any, res: any) => Promise<void>) => async (req: any, res: any) => {
  try { await handler(req, res); }
  catch (error) {
    if (error instanceof FinancialControlError) {
      res.status(error.status).json({ code: error.code, error: { en: error.message, es: errorEs[error.code] ?? "No se pudo completar la operación." } });
      return;
    }
    console.error("[job-operations] request failed", error);
    res.status(500).json({ code: "JOB_OPERATIONS_INTERNAL_ERROR", error: { en: "Job Operations is temporarily unavailable.", es: "Las operaciones del trabajo no están disponibles temporalmente." } });
  }
};

router.get("/projects/:projectId/operations", run(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json(await getJobOperations({ actorUserId: req.user.userId, projectId: req.params.projectId }));
}));
router.post("/projects/:projectId/operations/internal-cost/policies", run(async (req, res) => {
  const scope = await jobOperationScope(req.user.userId, Number(req.params.projectId)); if (!scope.canManage) throw new FinancialControlError(403,"INTERNAL_COST_MANAGE_DENIED","Only project/company governance may propose internal-cost policy.");
  res.status(201).json(await proposeInternalCostPolicy({ actorUserId:req.user.userId,companyId:scope.companyId,drafterRate:req.body?.drafterRate,coordinatorRate:req.body?.coordinatorRate,effectiveFrom:req.body?.effectiveFrom,reason:req.body?.reason }));
}));
router.post("/projects/:projectId/operations/internal-cost/profiles", run(async (req, res) => {
  const scope = await jobOperationScope(req.user.userId, Number(req.params.projectId)); if (!scope.canManage) throw new FinancialControlError(403,"INTERNAL_COST_MANAGE_DENIED","Only project/company governance may propose member internal cost.");
  res.status(201).json(await proposeMemberInternalCostProfile({ actorUserId:req.user.userId,companyId:scope.companyId,userId:Number(req.body?.userId),policyVersionId:req.body?.policyVersionId,costRole:req.body?.costRole,effectiveFrom:req.body?.effectiveFrom,effectiveTo:req.body?.effectiveTo,reason:req.body?.reason }));
}));
router.post("/projects/:projectId/operations/internal-cost/:kind/:versionId/decision", run(async (req, res) => {
  const scope = await jobOperationScope(req.user.userId, Number(req.params.projectId));
  if (!['policies', 'profiles'].includes(req.params.kind)) throw new FinancialControlError(400, "INTERNAL_COST_KIND_INVALID", "Internal-cost decision kind must be policies or profiles.");
  res.json(await decideInternalCostVersion({ actorUserId:req.user.userId,companyId:scope.companyId,kind:req.params.kind === 'policies' ? 'policy' : 'profile',versionId:req.params.versionId,outcome:req.body?.outcome,reason:req.body?.reason }));
}));
router.post("/projects/:projectId/operations/floor-hour-estimates", run(async (req,res)=>{
  const scope=await jobOperationScope(req.user.userId,Number(req.params.projectId));
  if(!scope.canManage)throw new FinancialControlError(403,"FLOOR_HOUR_MANAGE_DENIED","Only project governance may propose a floor-hour estimate.");
  if(!scope.intakeId)throw new FinancialControlError(409,"JOB_BUDGET_INTAKE_REQUIRED","Activate Job Intake before proposing a floor-hour estimate.");
  res.status(201).json(await proposeFloorHourEstimate({actorUserId:req.user.userId,companyId:scope.companyId,projectId:scope.projectId,intakeId:scope.intakeId,workItemId:req.body?.workItemId,approvedHours:req.body?.approvedHours,reason:req.body?.reason}));
}));
router.post("/projects/:projectId/operations/floor-hour-estimates/:estimateVersionId/decision", run(async (req,res)=>{
  const scope=await jobOperationScope(req.user.userId,Number(req.params.projectId));
  res.json(await decideFloorHourEstimate({actorUserId:req.user.userId,companyId:scope.companyId,projectId:scope.projectId,estimateVersionId:req.params.estimateVersionId,outcome:req.body?.outcome,reason:req.body?.reason}));
}));
router.get("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow", run(async (req, res) => {
  res.json(await getWorkItemDeliveryWorkflow({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId }));
}));
router.patch("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/roles/:role", run(async (req, res) => {
  res.json(await assignWorkItemDeliveryRole({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, role: req.params.role, userId: req.body?.userId, expectedRevision: req.body?.expectedRevision }));
}));
router.patch("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/steps/:phaseId/:taskId", run(async (req, res) => {
  res.json(await setWorkItemDeliveryStep({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, phaseId: req.params.phaseId, taskId: req.params.taskId, status: req.body?.status, reason: req.body?.reason, expectedRevision: req.body?.expectedRevision }));
}));
router.post("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/evidence", run(async (req, res) => {
  res.status(201).json(await linkWorkItemDeliveryEvidence({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, phaseId: req.body?.phaseId, taskId: req.body?.taskId, documentCode: req.body?.documentCode, fileId: req.body?.fileId, expectedRevision: req.body?.expectedRevision }));
}));
router.post("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/qc", run(async (req, res) => {
  res.json(await approveWorkItemDeliveryPhase({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, kind: "qc", expectedRevision: req.body?.expectedRevision }));
}));
router.post("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/approval", run(async (req, res) => {
  res.json(await approveWorkItemDeliveryPhase({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, kind: "approval", expectedRevision: req.body?.expectedRevision }));
}));
router.post("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/advance", run(async (req, res) => {
  res.json(await advanceWorkItemDeliveryPhase({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, expectedRevision: req.body?.expectedRevision }));
}));
router.post("/projects/:projectId/operations/work-items/:workItemId/delivery-workflow/reopen", run(async (req, res) => {
  res.json(await reopenWorkItemDeliveryPhase({ actorUserId: req.user.userId, projectId: req.params.projectId, workItemId: req.params.workItemId, targetPhaseId: req.body?.targetPhaseId, reason: req.body?.reason, expectedRevision: req.body?.expectedRevision }));
}));
router.patch("/projects/:projectId/operations/tasks/:taskId", run(async (req, res) => {
  res.json(await updateJobOperationTask({ actorUserId: req.user.userId, projectId: req.params.projectId, taskId: req.params.taskId, expectedVersion: req.body?.expectedVersion, status: req.body?.status, progressPercent: req.body?.progressPercent, assigneeUserId: req.body?.assigneeUserId, startDate: req.body?.startDate, dueDate: req.body?.dueDate, predecessorTaskIds: req.body?.predecessorTaskIds }));
}));
router.patch("/projects/:projectId/operations/assignments/:assignmentId", run(async (req, res) => {
  const result = await reassignJobOperationResource({ actorUserId: req.user.userId, projectId: req.params.projectId, assignmentId: req.params.assignmentId, expectedVersion: req.body?.expectedVersion, userId: req.body?.userId, reason: req.body?.reason });
  res.set({
    "Cache-Control": "private, no-store",
    "X-BIMLog-Project-Id": String(req.params.projectId),
    "X-BIMLog-Assignment-Version": String(result.version),
  });
  res.json(result);
}));
router.post("/projects/:projectId/operations/priced-assignments", run(async (req, res) => {
  const result = await createJobOperationPricedAssignment({ actorUserId:req.user.userId, projectId:req.params.projectId, assignmentId:req.body?.assignmentId, demandId:req.body?.demandId, taskId:req.body?.taskId, expectedTaskVersion:req.body?.expectedTaskVersion, userId:req.body?.userId, plannedHours:req.body?.plannedHours, entryId:req.body?.entryId });
  res.status(result.idempotent ? 200 : 201).json(result);
}));
router.post("/projects/:projectId/operations/time", run(async (req, res) => {
  const result = await addJobOperationTime({ actorUserId: req.user.userId, projectId: req.params.projectId, entryId: req.body?.entryId, taskId: req.body?.taskId, assignmentId: req.body?.assignmentId, workDate: req.body?.workDate, hours: req.body?.hours, note: req.body?.note });
  res.status(result.idempotent ? 200 : 201).json(result);
}));
router.post("/projects/:projectId/operations/deliverables", run(async (req, res) => {
  res.status(201).json(await linkJobOperationDeliverable({ actorUserId: req.user.userId, projectId: req.params.projectId, linkId: req.body?.linkId, taskId: req.body?.taskId, fileId: req.body?.fileId, deliverableType: req.body?.deliverableType, note: req.body?.note }));
}));
router.delete("/projects/:projectId/operations/deliverables/:deliverableId", run(async (req, res) => {
  res.json(await unlinkJobOperationDeliverable({ actorUserId: req.user.userId, projectId: req.params.projectId, deliverableId: req.params.deliverableId }));
}));
router.post("/projects/:projectId/operations/document-connections", run(async (req, res) => {
  res.status(201).json(await linkJobOperationDocumentConnection({ actorUserId: req.user.userId, projectId: req.params.projectId, connectionId: req.body?.connectionId, targetType: req.body?.targetType, targetId: req.body?.targetId, entityType: req.body?.entityType, entityId: req.body?.entityId, note: req.body?.note }));
}));
router.delete("/projects/:projectId/operations/document-connections/:connectionId", run(async (req, res) => {
  res.json(await unlinkJobOperationDocumentConnection({ actorUserId: req.user.userId, projectId: req.params.projectId, connectionId: req.params.connectionId }));
}));
router.post("/projects/:projectId/operations/packages", run(async (req, res) => {
  res.status(201).json(await createJobOperationPackage({ actorUserId: req.user.userId, projectId: req.params.projectId, packageId: req.body?.packageId, workItemId: req.body?.workItemId, packageCode: req.body?.packageCode, title: req.body?.title, description: req.body?.description, packageType: req.body?.packageType, responsibleUserId: req.body?.responsibleUserId, dueDate: req.body?.dueDate, taskIds: req.body?.taskIds }));
}));
router.patch("/projects/:projectId/operations/packages/:packageId", run(async (req, res) => {
  res.json(await updateJobOperationPackage({ actorUserId: req.user.userId, projectId: req.params.projectId, packageId: req.params.packageId, expectedVersion: req.body?.expectedVersion, status: req.body?.status, title: req.body?.title, description: req.body?.description, packageType: req.body?.packageType, responsibleUserId: req.body?.responsibleUserId, dueDate: req.body?.dueDate, taskIds: req.body?.taskIds }));
}));
router.post("/projects/:projectId/operations/budget/baselines", run(async (req, res) => {
  res.status(201).json(await createJobBudgetBaseline({ actorUserId: req.user.userId, projectId: req.params.projectId, baselineId: req.body?.baselineId, revisionReason: req.body?.revisionReason }));
}));
router.post("/projects/:projectId/operations/budget/variance-reviews", run(async (req, res) => {
  res.status(201).json(await createJobBudgetVarianceReview({ actorUserId: req.user.userId, projectId: req.params.projectId, reviewId: req.body?.reviewId, metric: req.body?.metric, reason: req.body?.reason, correctiveAction: req.body?.correctiveAction }));
}));
router.patch("/projects/:projectId/operations/budget/variance-reviews/:reviewId", run(async (req, res) => {
  res.json(await updateJobBudgetVarianceReview({ actorUserId: req.user.userId, projectId: req.params.projectId, reviewId: req.params.reviewId, expectedVersion: req.body?.expectedVersion, status: req.body?.status }));
}));

export default router;
