import { FinancialControlError } from "./financial-control-contract";
import { deliveryWorkflowFingerprint, validateDeliveryWorkflowDefinition, type DeliveryWorkflowDefinition } from "./delivery-workflow-template-contract";

function check(condition: unknown): asserts condition {
  if (!condition) throw new FinancialControlError(422, "BIMTECH_EXECUTION_BINDING_INVALID",
    "The approved execution plan does not match its locations, trades or workflow versions. Check the BIMTECH export.");
}
function one(rows: any[], id: string) {
  check(Array.isArray(rows) && id);
  const matches = rows.filter(row => row.id === id);
  check(matches.length === 1);
  return matches[0];
}

// Read only the server's applied package. External IDs never confer local membership.
export function packageExecution(pkg: any, scopeId: string) {
  const {scope, executionPlan: plan, controlReference: control} = pkg.modules;
  if (!control?.deliveryWorkflowDefinitions?.versions?.length && !plan?.nodes?.some((n: any) => n.node_kind === "DELIVERY_TASK")) return;
  const sourceId = scopeId.slice("BIMTECH-".length);
  const item = one(scope.workItems, sourceId);
  const location = one(scope.locations, item.location_id);
  const trade = one(scope.trades, item.trade_id);
  const nodes = plan.nodes.filter((n: any) => n.work_item_id === sourceId);
  const assignments = control.deliveryAssignments.filter((a: any) => a.work_item_id === sourceId);
  check(assignments.length === 1);
  const assignment = assignments[0];
  for (const r of [item, location, trade, assignment, ...nodes]) {
    check(r.project_id === pkg.manifest.project.id && r.organization_id === pkg.manifest.project.organizationId);
  }
  const version = one(control.deliveryWorkflowDefinitions.versions, assignment.delivery_workflow_version_id);
  check(version.version.id === version.id && version.version.status === "APPROVED" && !version.sourceHashConflict &&
    version.workItemIds.includes(sourceId) && version.version.version_number === assignment.delivery_version_number);
  check(version.sourceHash?.status === "VERIFIED" && version.sourceHash.sourceContentSha256 === assignment.delivery_content_sha256 &&
    version.version.organization_id === item.organization_id && version.version.approved_at &&
    version.template.id === assignment.delivery_workflow_template_id && version.version.delivery_workflow_template_id === version.template.id);
  check(["FLOOR","AREA","ZONE","BUILDING"].includes(location.location_kind));
  for (const row of [...version.tasks,...version.stages,...version.transitions,...version.transitionGateRequirements,...version.taskResponsibilities])
    check(row.organization_id === item.organization_id && row.delivery_workflow_version_id === version.id);
  const roots = nodes.filter((n: any) => n.node_kind === "WORK_ITEM");
  check(roots.length === 1 && roots[0].location_id === location.id && roots[0].trade_id === trade.id &&
    roots[0].deliverable_type_id === item.deliverable_type_id && trade.code && location.label);
  const stages = nodes.filter((n: any) => n.node_kind === "DELIVERY_STAGE");
  const tasks = nodes.filter((n: any) => n.node_kind === "DELIVERY_TASK");
  check(stages.length === version.stages.length && tasks.length === version.tasks.length);
  const match = (list: any[], field: string, id: string, parent: string) => {
    const hits = list.filter(n => n[field] === id);
    check(hits.length === 1 && hits[0].parent_node_id === parent && hits[0].delivery_workflow_version_id === version.id);
    check(plan.relations.some((r: any) => r.parent_node_id === parent && r.child_node_id === hits[0].id));
    return hits[0];
  };
  const ordered = (a: any,b: any) => a.sequence - b.sequence;
  const phases = [...version.stages].sort(ordered).map((stage: any, index) => {
    const node = match(stages,"delivery_stage_definition_id", stage.id, roots[0].id);
    const steps = version.tasks.filter((t: any) => t.delivery_stage_definition_id === stage.id).sort(ordered);
    return { id:stage.id, code:stage.code, name:stage.name, order:index+1,
      completionRule:"all_tasks_complete", qcRequired:steps.some((t:any)=>t.requirement==="REQUIRED" && t.task_type==="REVIEW"),
      approvalRequired:steps.some((t:any)=>t.requirement==="REQUIRED" && t.task_type==="APPROVAL"),
      tasks:steps.map((t:any,j:number) => {
        match(tasks,"delivery_task_definition_id",t.id,node.id);
        check(t.requirement==="OPTIONAL" || t.requirement==="REQUIRED");
        return {id:t.id,code:t.code,name:t.name,order:j+1,requiredDocuments:[],optional:t.requirement==="OPTIONAL",kind:t.task_type};
      }) };
  });
  check(phases.flatMap(p=>p.tasks).length===tasks.length && version.transitions.length===phases.length-1);
  const transitions=phases.slice(1).map((to,i)=>{
    const from=phases[i];
    const links=version.transitions.filter((r:any)=>r.from_stage_id===from.id && r.to_stage_id===to.id);
    check(links.length===1);
    return {from:from.id,to:to.id,gate:from.approvalRequired?"approval_granted":from.qcRequired?"qc_approved":"tasks_complete",
      requiredDocuments:version.transitionGateRequirements.filter((r:any)=>r.delivery_stage_transition_id===links[0].id).map((r:any)=>r.gate_condition_code)};
  });
  check(transitions.flatMap(t=>t.requiredDocuments).length===version.transitionGateRequirements.length);
  const snapshot = { sourceId, organizationId:item.organization_id, projectId:item.project_id, nodeId:roots[0].id, locationId:location.id, locationKind:location.location_kind,
    label:location.label, tradeId:trade.id, tradeCode:trade.code, tradeName:trade.label,
    workflowId:version.id, workflowName:version.template.name, version:assignment.delivery_version_number,
    sourceHash:assignment.delivery_content_sha256, planId:plan.version.id };
  return {snapshot, compile(base:DeliveryWorkflowDefinition){
    const definition=validateDeliveryWorkflowDefinition({...base,phases,transitions});
    return {definition,fingerprint:deliveryWorkflowFingerprint(definition)};
  }};
}
export type PackageExecution = NonNullable<ReturnType<typeof packageExecution>>;
