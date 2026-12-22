import assert from "node:assert/strict";
import fs from "node:fs";
const read = (name:string) => fs.readFileSync(new URL(name,import.meta.url),"utf8");
const page = read("./BimtechSetupPackageImport.tsx");
const intake = read("./JobIntakeWorkspace.tsx");
assert.match(intake, /<BimtechSetupPackageImport key=\{projectId\} destinationProjectId=\{projectId\}/);
assert.ok(intake.indexOf("<BimtechSetupPackageImport") < intake.indexOf('<section className="ji-readiness"'));
for (const token of ["Upload BIMTECH Setup Package (.json)","Cargar paquete de configuración BIMTECH (.json)",
  "reviewFile(file)","post(base,pkg,signal)","Approve & Import","Aprobar e importar","reviewedRevision",
  "file.size > 5 * 1024 * 1024",'role="alert"','role="status"',"governanceDefinitions.versions.rules",
  "deliveryWorkflowDefinitions.versions.stages","review.draft.newItems","onApplied?.()"]) assert.ok(page.includes(token),token);
assert.doesNotMatch(page,/Stage verified package|Save user mappings|Select an active project member|userMappings|mappingText|Verify package/);
assert.ok(read("../App.tsx").includes('path="/bimtech-setup-package"'));
assert.ok(read("../lib/capability-directory.ts").includes('id:"bimtech-setup-package"'));
console.log("BIMTECH_SETUP_PACKAGE_UI=PASS bilingual=true embedded=true manualMapping=false");
