import assert from "node:assert/strict";
import {recoveryLocations} from "./bimtech-setup-package-service";
import {projectBimtechDraft} from "./bimtech-intake-draft";
import {jobIntakeCompletion} from "./job-intake-contract";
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

const corrected=structuredClone(pkg) as any;
corrected.manifest.modules=Object.keys(pkg.modules).map(key=>({key,status:'INCLUDED'}));
corrected.modules.scope.workItems[0].effective_status='ACTIVE';
Object.assign(corrected.modules.executionPlan.nodes[0],{budget_hours:'8',display_name:'Level 1 Plumbing'});
const data=projectBimtechDraft(null,corrected).data;
const row={status:'activated',data,activation_summary:{activationMode:'core',directorApprovalRequired:true}};
const original=JSON.stringify(row);
const recovered=recoveryLocations(row,corrected);
assert.equal((recovered?.['BIMTECH-w'] as any)?.label,'Level 1');
assert.equal(JSON.stringify(row),original);
assert.equal(recoveryLocations({...row,activation_summary:{}},corrected),null);
assert.equal(recoveryLocations({...row,activated_contract_id:'existing'},corrected),null);
assert.equal(recoveryLocations({...row,activation_summary:{...row.activation_summary,packageLocations:recovered}},corrected),null);
const invalid=structuredClone(corrected);invalid.modules.executionPlan.nodes[0].budget_hours='9';
assert.equal(recoveryLocations(row,invalid),null);
const blocked=jobIntakeCompletion(data,[],undefined,['Level 1 Plumbing']);
assert.equal(blocked.ready,false);assert.ok(blocked.percent<100);assert.ok(blocked.missing.some(x=>x.includes('Level 1 Plumbing')));
console.log('PASS exact recovery location, changed hours, legacy, commercial and already bound refusal, named readiness error');
