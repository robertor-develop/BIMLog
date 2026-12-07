import {useEffect,useRef,useState} from "react";
import {Link} from "wouter";
import {useAuthStore} from "@/store/auth";
import {useI18n} from "@/lib/i18n";
type ModuleRow={key:string;status:string;reason:string|null;redacted:boolean;recordCount:number};
const reviewSections = [
  { title: ["Project information", "Información del proyecto"], keys: ["project", "client", "contract"] },
  { title: ["Scope and estimating", "Alcance y estimación"], keys: ["scope", "estimate"] },
  { title: ["Execution planning", "Planificación de ejecución"], keys: ["executionPlan"] },
  { title: ["Financial baseline", "Línea base financiera"], keys: ["financialBaseline"] },
  { title: ["Operational configuration", "Configuración operativa"], keys: ["controlReference", "team", "folderRouting"] },
] as const;

function SetupPackageReview({ modules }: { modules: ModuleRow[] }) {
  const { tt } = useI18n();
  return <div className="my-4 grid gap-3">
    {reviewSections.map(({ title, keys }) => (
      <details className="rounded-lg border p-4" key={title[0]}>
        <summary className="cursor-pointer font-semibold">{tt(title[0], title[1])}</summary>
        <ul className="mt-3 space-y-2">
          {keys.map(key => {
            const module = modules.find(row => row.key === key);
            if (!module) return null;
            return <li className="flex flex-wrap items-baseline justify-between gap-x-4" key={key}>
              <span>{key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase())}</span>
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
 const validProject=/^\d+$/.test(projectId)&&Number(projectId)>0,base=`/api/v1/projects/${projectId}/bimtech-setup-packages`;
 const request=async(path:string,method="GET",body?:unknown)=>{const response=await fetch(path,{method,headers:{Authorization:`Bearer ${token}`,...(body===undefined?{}:{"Content-Type":"application/json"})},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error?.en??data?.code??`HTTP ${response.status}`);return data;};
 const load=async()=>{if(!token||!validProject)return;const current=++epoch.current;try{const [result,memberRows]=await Promise.all([request(base),request(`/api/v1/projects/${projectId}/members`)]);if(current===epoch.current){setImports(Array.isArray(result.imports)?result.imports:[]);setMembers(Array.isArray(memberRows)?memberRows.filter(row=>row.status==="active"):[]);}}catch(reason){if(current===epoch.current)setError(reason instanceof Error?reason.message:"Load failed.");}};
 useEffect(()=>{void load();return()=>{epoch.current++;};},[token,projectId]);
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
 return <main style={{maxWidth:1100,margin:"24px auto",padding:18,overflowWrap:"anywhere"}}><Link href="/all-tools">{tt("All Tools","Todas las herramientas")}</Link><h1>{tt("BIMTECH Setup Package","Paquete de configuración BIMTECH")}</h1><p>{tt("Verify and stage a BIMTECH Project Setup export before linking it to BIMLog Intake. Previewing and staging never activate or overwrite a project.","Verifique y prepare una exportación de BIMTECH Project Setup antes de vincularla al Ingreso BIMLog. La vista previa y preparación nunca activan ni sobrescriben un proyecto.")}</p>
 <fieldset disabled={busy} aria-busy={busy}>
   <legend>{tt("Destination and package", "Destino y paquete")}</legend>
   <label>{tt("BIMLog project ID", "ID de proyecto BIMLog")} <input inputMode="numeric" value={projectId}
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
     }} /></label>
   <p><label>{tt("Upload BIMTECH Setup Package", "Subir paquete de configuración BIMTECH")}
     {" "}<input type="file" accept=".json,application/json" disabled={!validProject} onChange={event => {
       const file = event.currentTarget.files?.[0];
       event.currentTarget.value = "";
       if (file) void reviewFile(file);
     }} /></label></p>
 </fieldset>
 {error&&<p role="alert" style={{background:"#fff1f2",padding:12}}>{error}</p>}{notice&&<p role="status" style={{background:"#ecfdf5",padding:12}}>{notice}</p>}
 {preview&&<section><h2>{preview.project.code} — {preview.project.name}</h2><p>{tt("Revision","Revisión")} {preview.project.revision} · <code>{preview.contentSha256}</code></p><SetupPackageReview modules={preview.modules} />{preview.blockingReasons.length>0&&<p>{tt("Items requiring review","Elementos por revisar")}: {preview.blockingReasons.join(", ")}</p>}<button onClick={()=>void stage()}>{tt("Stage verified package","Preparar paquete verificado")}</button></section>}
 <section><h2>{tt("Staged packages","Paquetes preparados")}</h2>{imports.length===0?<p>{tt("No packages staged for this project.","No hay paquetes preparados para este proyecto.")}</p>:<ul>{imports.map(row=><li key={row.id}><button onClick={()=>{setSelected(row);setUserMappings(Object.fromEntries((row.mappings?.users??[]).map(item=>[item.sourceUserId,String(item.targetUserId)])));setConfirmed(false);}}>{row.preview.project.code} · rev {row.sourceRevision} · {row.status}</button>{row.targetIntakeId&&<> · <Link href={`/projects/${projectId}/intake`}>{tt("Open Intake","Abrir Ingreso")}</Link></>}</li>)}</ul>}</section>
 {selected&&<section><h2>{tt("Mapping and governed import","Mapeo e importación controlada")}</h2><p>{tt("Map each BIMTECH identity to an active member of this BIMLog project. The server rejects users outside this project.","Mapee cada identidad BIMTECH a un miembro activo de este proyecto BIMLog. El servidor rechaza usuarios fuera del proyecto.")}</p><div>{selected.preview.sourceUsers.map(row=><label key={row.sourceUserId} style={{display:"grid",gridTemplateColumns:"minmax(220px,1fr) minmax(260px,1.5fr)",gap:12,alignItems:"center",marginBottom:12}}><span><code>{row.sourceUserId}</code><br/><small>{row.roles.join(", ")}</small></span><select aria-label={`${tt("BIMLog member for","Miembro BIMLog para")} ${row.sourceUserId}`} value={userMappings[row.sourceUserId]??""} disabled={selected.status==="applied"} onChange={event=>{setUserMappings(current=>({...current,[row.sourceUserId]:event.target.value}));setConfirmed(false);}}><option value="">{tt("Select an active project member","Seleccione un miembro activo del proyecto")}</option>{members.map(member=><option key={member.userId} value={member.userId}>{member.userFullName} · {member.userEmail} · {member.role}</option>)}</select></label>)}</div><p><button disabled={selected.status==="applied"} onClick={()=>void saveMappings()}>{tt("Save user mappings","Guardar mapeos")}</button></p><label><input type="checkbox" checked={confirmed} disabled={selected.status==="applied"} onChange={event=>setConfirmed(event.target.checked)}/>{tt("I reviewed this exact package, destination and user mapping","Revisé este paquete, destino y mapeo exactos")}</label><p><button disabled={!confirmed||selected.status==="applied"} onClick={()=>void apply()}>{tt("Approve & Import ten modules","Aprobar e importar diez módulos")}</button></p><p>{tt("This step atomically preserves all ten approved setup modules in this project, initializes or reopens Intake, and records immutable package lineage. It does not activate the project or silently approve BIMLog operational workflows.","Este paso conserva atómicamente los diez módulos de configuración aprobados en este proyecto, inicia o reabre Ingreso y registra el linaje inmutable. No activa el proyecto ni aprueba silenciosamente flujos operativos de BIMLog.")}</p></section>}
 </main>;
}
export default BimtechSetupPackageImport;
