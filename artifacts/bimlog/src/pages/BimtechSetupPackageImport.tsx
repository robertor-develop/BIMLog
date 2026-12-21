import {useEffect,useRef,useState} from "react";
import {Link} from "wouter";
import {useAuthStore} from "@/store/auth";
import {useI18n} from "@/lib/i18n";
import {loadAccessProfile, resolveProjectContext, type AccessProfile} from "@/lib/access-profile";
import "./BimtechSetupPackageImport.css";
type ModuleRow={key:string;status:string;reason:string|null;redacted:boolean;recordCount:number};
const moduleLabels = {
  project: ["Project", "Proyecto"],
  client: ["Client", "Cliente"],
  contract: ["Contract", "Contrato"],
  scope: ["Scope", "Alcance"],
  estimate: ["Estimate", "Estimación"],
  executionPlan: ["Execution Plan", "Plan de ejecución"],
  financialBaseline: ["Financial Baseline", "Línea base financiera"],
  controlReference: ["Control Reference", "Referencia de control"],
  team: ["Team", "Equipo"],
  folderRouting: ["Folder Routing", "Rutas de carpetas"],
} as const;

const reviewSections = [
  { title: ["Project information", "Información del proyecto"], keys: ["project", "client", "contract"] },
  { title: ["Scope and estimating", "Alcance y estimación"], keys: ["scope", "estimate"] },
  { title: ["Execution planning", "Planificación de ejecución"], keys: ["executionPlan"] },
  { title: ["Financial review", "Revisión financiera"], keys: ["financialBaseline"] },
  { title: ["Operational configuration", "Configuración operativa"], keys: ["controlReference", "team", "folderRouting"] },
] as const;

function SetupPackageReview({ modules }: { modules: ModuleRow[] }) {
  const { tt } = useI18n();
  return <div className="setup-package__review">
    {reviewSections.map(({ title, keys }, index) => (
      <details className="setup-package__review-section" key={title[0]} open>
        <summary>{String(index + 1).padStart(2, "0")} — {tt(title[0], title[1])}</summary>
        <ul>
          {keys.map(key => {
            const module = modules.find(row => row.key === key);
            if (!module) return null;
            return <li key={key}>
              <span>{tt(...moduleLabels[key])}</span>
              <span>{module.status === "INCLUDED"
                ? tt(`${module.recordCount} records`, `${module.recordCount} registros`)
                : tt("Unavailable", "No disponible")}
              {module.redacted && ` · ${tt("Redacted", "Redactado")}`}
              {module.reason && ` · ${module.reason}`}</span>
            </li>;
          })}
        </ul>
      </details>
    ))}
  </div>;
}
type Preview={exportId:string;project:{id:string;code:string;name:string;revision:number};contentSha256:string;modules:ModuleRow[];blockingReasons:string[];sourceUsers:Array<{sourceUserId:string;roles:string[]}>};
type ImportRow={id:string;status:string;sourceRevision:number;targetIntakeId?:string;preview:Preview;mappings?:{users?:Array<{sourceUserId:string;targetUserId:number}>}};
type Member={userId:number;userFullName:string;userEmail:string;role:string;status:string};
export function BimtechSetupPackageImport(){
 const {token}=useAuthStore(),{tt}=useI18n();const [projectId,setProjectId]=useState(()=>new URLSearchParams(location.search).get("projectId")??""),[text,setText]=useState(""),[preview,setPreview]=useState<Preview|null>(null),[imports,setImports]=useState<ImportRow[]>([]),[members,setMembers]=useState<Member[]>([]),[selected,setSelected]=useState<ImportRow|null>(null),[userMappings,setUserMappings]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");const epoch=useRef(0);
 const [profile,setProfile]=useState<AccessProfile|null>(null);
 const [profileFailed,setProfileFailed]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null);
 useEffect(()=>{
   setProfile(null);
   setProfileFailed(false);
   if(!token)return;
   const controller=new AbortController();
   void loadAccessProfile(token,controller.signal).then(result=>{
     if(!controller.signal.aborted)setProfile(result);
   }).catch(()=>{
     if(!controller.signal.aborted)setProfileFailed(true);
   });
   return ()=>controller.abort();
 },[token]);
 const validProject=!!profile&&/^\d+$/.test(projectId)&&resolveProjectContext(profile,Number(projectId)).allow;
 const base=`/api/v1/projects/${projectId}/bimtech-setup-packages`;
 const request=async(path:string,method="GET",body?:unknown)=>{const response=await fetch(path,{method,headers:{Authorization:`Bearer ${token}`,...(body===undefined?{}:{"Content-Type":"application/json"})},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error?.en??data?.code??`HTTP ${response.status}`);return data;};
 const load=async()=>{if(!token||!validProject)return;const current=++epoch.current;try{const [result,memberRows]=await Promise.all([request(base),request(`/api/v1/projects/${projectId}/members`)]);if(current===epoch.current){setImports(Array.isArray(result.imports)?result.imports:[]);setMembers(Array.isArray(memberRows)?memberRows.filter(row=>row.status==="active"):[]);}}catch(reason){if(current===epoch.current)setError(reason instanceof Error?reason.message:"Load failed.");}};
 useEffect(()=>{void load();return()=>{epoch.current++;};},[token,projectId,validProject]);
 async function reviewFile(file: File) {
   setBusy(true);
   setError("");
   setNotice("");
   setPreview(null);
   setText("");
   setSelected(null);
   setConfirmed(false);
   try {
     if (file.size > 5 * 1024 * 1024) {
       throw new Error(tt("Package exceeds 5 MB.", "El paquete supera 5 MB."));
     }
     const contents = await file.text();
     const result = await request(`${base}/preview`, "POST", JSON.parse(contents));
     setText(contents);
     setPreview(result.preview);
   } catch (reason) {
     setError(reason instanceof Error ? reason.message : tt("Invalid setup package.", "Paquete inválido."));
   } finally {
     setBusy(false);
   }
 }
 const stage=async()=>{if(!preview)return;setBusy(true);setError("");try{const result=await request(base,"POST",JSON.parse(text));setNotice(result.idempotent?tt("Existing staged package reopened.","Paquete preparado existente reabierto."):tt("Package staged. No Intake or project data was changed.","Paquete preparado. No se cambiaron datos de Ingreso ni proyecto."));setPreview(null);await load();}catch(reason){setError(reason instanceof Error?reason.message:"Stage failed.");}finally{setBusy(false);}};
 const saveMappings=async()=>{if(!selected)return;setBusy(true);setError("");try{const users=selected.preview.sourceUsers.flatMap(row=>{const targetUserId=Number(userMappings[row.sourceUserId]);return Number.isInteger(targetUserId)&&targetUserId>0?[{sourceUserId:row.sourceUserId,targetUserId}]:[];});const result=await request(`${base}/${selected.id}/mappings`,"PUT",{users});setNotice(tt(`Mappings saved. ${result.unmappedSourceUsers.length} source users remain unmapped.`,`Mapeos guardados. Quedan ${result.unmappedSourceUsers.length} usuarios sin mapear.`));await load();}catch(reason){setError(reason instanceof Error?reason.message:"Mapping failed.");}finally{setBusy(false);}};
 const apply=async()=>{if(!selected||!confirmed)return;setBusy(true);setError("");try{const result=await request(`${base}/${selected.id}/apply`,"POST",{confirmed:true});setNotice(tt(`${result.importedModules?.length??10} setup modules imported and linked to governed Intake. Activation was not performed.`,`${result.importedModules?.length??10} módulos de configuración importados y vinculados al Ingreso controlado. No se realizó activación.`));setConfirmed(false);await load();if(result.intakeHref)location.assign(result.intakeHref);}catch(reason){setError(reason instanceof Error?reason.message:"Apply failed.");}finally{setBusy(false);}};
 return <main className="setup-package"><header className="setup-package__hero"><Link href="/all-tools">← {tt("All Tools","Todas las herramientas")}</Link><div className="setup-package__eyebrow">BIMTECH → BIMLog</div><h1>{tt("BIMTECH Setup Package","Paquete de configuración BIMTECH")}</h1><p>{tt("Verify and stage a BIMTECH Project Setup export before linking it to BIMLog Intake. Previewing and staging never activate or overwrite a project.","Verifique y prepare una exportación de BIMTECH Project Setup antes de vincularla al Ingreso BIMLog. La vista previa y preparación nunca activan ni sobrescriben un proyecto.")}</p></header>
 <fieldset className="setup-package__destination" disabled={busy} aria-busy={busy}>
   <legend>{tt("Destination and package", "Destino y paquete")}</legend>
   <label><span>{tt("Destination project", "Proyecto de destino")}</span><select value={projectId}
     onChange={event => {
       setProjectId(event.target.value);
       setPreview(null);
       setText("");
       setSelected(null);
       setConfirmed(false);
       setImports([]);
       setMembers([]);
       setError("");
       setNotice("");
     }}>
       <option value="">{tt("Select a project", "Seleccionar proyecto")}</option>
       {profile?.facts.activeProjects.map(project => <option key={project.id} value={project.id}>
         {tt("Project", "Proyecto")} #{project.id} · {project.role}
       </option>)}
       {profile?.facts.isSuperAdmin && validProject && !profile.facts.activeProjects.some(project=>String(project.id)===projectId) &&
         <option value={projectId}>{tt("Project", "Proyecto")} #{projectId}</option>}
     </select></label>
   <div className="setup-package__upload">
     <button className="setup-package__primary" type="button" disabled={!validProject}
       aria-describedby="setup-package-upload-help" onClick={()=>fileInput.current?.click()}>
       {tt("Upload BIMTECH Setup Package (.json)", "Cargar paquete de configuración BIMTECH (.json)")}
     </button>
     <p id="setup-package-upload-help">{profileFailed
       ? tt("Could not load your project access. Reload the page to retry.", "No se pudo cargar tu acceso a proyectos. Recarga la página para reintentar.")
       : validProject ? tt("Choose the JSON exported from BIMTECH.", "Selecciona el JSON exportado desde BIMTECH.")
       : tt("Select a destination project to enable JSON upload.", "Selecciona el proyecto de destino para habilitar la carga del JSON.")}</p>
     <input ref={fileInput} hidden type="file" accept=".json,application/json" disabled={!validProject} onChange={event => {
       const file = event.currentTarget.files?.[0];
       event.currentTarget.value = "";
       if (file) void reviewFile(file);
     }} />
   </div>
 </fieldset>
 {error&&<p className="setup-package__message setup-package__message--error" role="alert">{error}</p>}{notice&&<p className="setup-package__message setup-package__message--success" role="status">{notice}</p>}
 {preview&&<section className="setup-package__card setup-package__card--preview"><div className="setup-package__card-heading"><div><span>{tt("Verified package","Paquete verificado")}</span><h2>{preview.project.code} — {preview.project.name}</h2></div><strong>{tt("Revision","Revisión")} {preview.project.revision}</strong></div><code className="setup-package__digest">{preview.contentSha256}</code><SetupPackageReview modules={preview.modules} />{preview.blockingReasons.length>0&&<p>{tt("Items requiring review","Elementos por revisar")}: {preview.blockingReasons.join(", ")}</p>}<button className="setup-package__primary" onClick={()=>void stage()}>{tt("Stage verified package","Preparar paquete verificado")}</button></section>}
 <section className="setup-package__card"><div className="setup-package__card-heading"><div><span>{tt("Import queue","Cola de importación")}</span><h2>{tt("Staged packages","Paquetes preparados")}</h2></div><strong>{imports.length}</strong></div>{imports.length===0?<div className="setup-package__empty"><b>{tt("No packages staged","No hay paquetes preparados")}</b><p>{tt("Enter a project ID and upload a verified BIMTECH JSON export.","Ingrese un ID de proyecto y suba una exportación JSON BIMTECH verificada.")}</p></div>:<ul className="setup-package__packages">{imports.map(row=><li key={row.id}><button onClick={()=>{setSelected(row);setUserMappings(Object.fromEntries((row.mappings?.users??[]).map(item=>[item.sourceUserId,String(item.targetUserId)])));setConfirmed(false);}}><span>{row.preview.project.code} · rev {row.sourceRevision}</span><b data-status={row.status}>{row.status}</b></button>{row.targetIntakeId&&<Link href={`/projects/${projectId}/intake`}>{tt("Open Intake","Abrir Ingreso")} →</Link>}</li>)}</ul>}</section>
 {selected&&<section className="setup-package__card"><div className="setup-package__card-heading"><div><span>{selected.preview.project.code}</span><h2>{tt("Mapping and governed import","Mapeo e importación controlada")}</h2></div></div><p>{tt("Map each BIMTECH identity to an active member of this BIMLog project. The server rejects users outside this project.","Mapee cada identidad BIMTECH a un miembro activo de este proyecto BIMLog. El servidor rechaza usuarios fuera del proyecto.")}</p><div className="setup-package__mappings">{selected.preview.sourceUsers.map(row=><label key={row.sourceUserId}><span><code>{row.sourceUserId}</code><small>{row.roles.join(", ")}</small></span><select aria-label={`${tt("BIMLog member for","Miembro BIMLog para")} ${row.sourceUserId}`} value={userMappings[row.sourceUserId]??""} disabled={selected.status==="applied"} onChange={event=>{setUserMappings(current=>({...current,[row.sourceUserId]:event.target.value}));setConfirmed(false);}}><option value="">{tt("Select an active project member","Seleccione un miembro activo del proyecto")}</option>{members.map(member=><option key={member.userId} value={member.userId}>{member.userFullName} · {member.userEmail} · {member.role}</option>)}</select></label>)}</div><button className="setup-package__secondary" disabled={selected.status==="applied"} onClick={()=>void saveMappings()}>{tt("Save user mappings","Guardar mapeos")}</button><label className="setup-package__confirm"><input type="checkbox" checked={confirmed} disabled={selected.status==="applied"} onChange={event=>setConfirmed(event.target.checked)}/><span>{tt("I reviewed this exact package, destination and user mapping","Revisé este paquete, destino y mapeo exactos")}</span></label><div className="setup-package__apply"><p>{tt("This atomically preserves all ten approved modules, links governed Intake and records immutable lineage. It does not activate the project.","Esto conserva atómicamente los diez módulos aprobados, vincula Ingreso controlado y registra el linaje inmutable. No activa el proyecto.")}</p><button className="setup-package__primary" disabled={!confirmed||selected.status==="applied"} onClick={()=>void apply()}>{tt("Approve & Import ten modules","Aprobar e importar diez módulos")}</button></div></section>}
 </main>;
}
export default BimtechSetupPackageImport;
