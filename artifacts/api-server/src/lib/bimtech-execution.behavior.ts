import assert from "node:assert/strict";
import {packageExecution} from "./bimtech-execution";
import {BIMLOG_DELIVERY_WORKFLOWS} from "./delivery-workflow-defaults";

const shared={organization_id:"org",project_id:"project"};
const version={id:"v",template:{id:"template",name:"Approved source"},
  sourceHash:{status:"VERIFIED",sourceContentSha256:"a".repeat(64)},workItemIds:["w"],
  version:{id:"v",organization_id:"org",delivery_workflow_template_id:"template",status:"APPROVED",approved_at:"2026-01-01",version_number:1},
  stages:[{...shared,id:"stage",code:"STAGE",name:"Production",sequence:1,delivery_workflow_version_id:"v"}],
  tasks:[{...shared,id:"step",code:"STEP",name:"Prepare",sequence:1,delivery_stage_definition_id:"stage",delivery_workflow_version_id:"v",requirement:"OPTIONAL",task_type:"WORK"}],
  transitions:[],transitionGateRequirements:[],taskResponsibilities:[]};
const common={...shared,work_item_id:"w",delivery_workflow_version_id:"v"};
const pkg={manifest:{project:{id:"project",organizationId:"org"}},modules:{
  scope:{workItems:[{...shared,id:"w",location_id:"loc",trade_id:"trade",deliverable_type_id:"kind"}],
    locations:[{...shared,id:"loc",location_kind:"FLOOR",label:"Level 1"}],trades:[{...shared,id:"trade",code:"PB",label:"Plumbing"}]},
  controlReference:{deliveryWorkflowDefinitions:{versions:[version]},deliveryAssignments:[{...common,delivery_workflow_template_id:"template",delivery_version_number:1,delivery_content_sha256:"a".repeat(64)}]},
  executionPlan:{version:{id:"plan"},nodes:[
    {...common,id:"root",node_kind:"WORK_ITEM",location_id:"loc",trade_id:"trade",deliverable_type_id:"kind"},
    {...common,id:"phase",node_kind:"DELIVERY_STAGE",parent_node_id:"root",delivery_stage_definition_id:"stage"},
    {...common,id:"child",node_kind:"DELIVERY_TASK",parent_node_id:"phase",delivery_task_definition_id:"step"}],
    relations:[{parent_node_id:"root",child_node_id:"phase"},{parent_node_id:"phase",child_node_id:"child"}]}
}};
const binding=packageExecution(pkg,"BIMTECH-w")!;
assert.equal(binding.snapshot.tradeCode,"PB");
assert.equal(binding.compile(BIMLOG_DELIVERY_WORKFLOWS[0].definition).definition.phases[0].tasks[0].optional,true);
for(const alter of [
  (p:typeof pkg)=>p.modules.scope.locations[0].organization_id="other",
  (p:typeof pkg)=>p.modules.controlReference.deliveryAssignments[0].delivery_content_sha256="b".repeat(64),
  (p:typeof pkg)=>p.modules.controlReference.deliveryWorkflowDefinitions.versions[0].version.status="DRAFT",
  (p:typeof pkg)=>p.modules.executionPlan.relations.pop(),
  (p:typeof pkg)=>p.modules.executionPlan.nodes.push(p.modules.executionPlan.nodes[2]),
]){
  const copy=structuredClone(pkg);alter(copy);
  assert.throws(()=>packageExecution(copy,"BIMTECH-w"),{code:"BIMTECH_EXECUTION_BINDING_INVALID"});
}
console.log("PASS package identity, source version, optional step, tenant, draft, edge and duplicate checks");
