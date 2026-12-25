import {useEffect,useRef,useState} from "react";
import {Link} from "wouter";
import {useAuthStore} from "@/store/auth";
import {useI18n} from "@/lib/i18n";
type RequestRow={id:string;fingerprint:string;state:string;requestedById:number;reason:string;decisionId:string|null;decidedById:number|null;decisionReason:string|null};
type Candidate={workItemNames?:Record<string,string>;projectId:number;intakeId:string;intakeRevision:number;requestFingerprint:string;sourceFingerprint:string;governanceVersionId:string;pricingVersionId:string;workflowVersionIds:string[];actorUserId:number;canRequest:boolean;canApprove:boolean;requests:RequestRow[];plan:{nodes:{sourceIdentity:string;kind:string;code:string;name:string}[];workItems:{id:string;displayCode:string;locationSnapshot?:{dimensionValue?:string};tradeSnapshot?:{code?:string}}[]}};
function ProjectReviewPicker(){
 const {token}=useAuthStore(),{tt}=useI18n();
 const [projects,setProjects]=useState<Array<{id:number;name:string;code:string}>>([]);
 const [status,setStatus]=useState<"loading"|"failed"|"ready">("loading");
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setProjects([]);setStatus("loading");
  if(!token){setStatus("failed");return;}
  void fetch("/api/v1/projects/workspace-register",{headers:{Authorization:"Bearer "+token},signal:controller.signal})
   .then(async response=>{
    if(!response.ok)throw Error();
    const rows=await response.json();
    if(!Array.isArray(rows))throw Error();
    if(!controller.signal.aborted){
     setProjects(rows.filter(row=>Number.isSafeInteger(row?.id)&&row.id>0&&typeof row.name==="string"));
     setStatus("ready");
    }
   }).catch(()=>{if(!controller.signal.aborted)setStatus("failed");});
  return ()=>controller.abort();
 },[token,attempt]);
 return <section>
  <h2>{tt("Choose a project","Elija un proyecto")}</h2>
  <p>{tt("Select a project to open its saved plan.","Seleccione un proyecto para abrir el plan guardado.")}</p>
  {status==="loading"&&<p role="status">{tt("Loading projects…","Cargando proyectos…")}</p>}
  {status==="failed"&&<p role="alert">{tt("Projects could not load.","No se pudieron cargar los proyectos.")} <button onClick={()=>retry(n=>n+1)}>{tt("Retry","Reintentar")}</button></p>}
  {status==="ready"&&(projects.length?<ul>{projects.map(row=><li key={row.id}><a href={`/edt-activation?projectId=${row.id}`}>{[row.code,row.name].filter(Boolean).join(" · ")}</a></li>)}</ul>:<p>{tt("No projects are available for this account.","No hay proyectos disponibles para esta cuenta.")}</p>)}
 </section>;
}

export function EdtActivation(){
 const {token}=useAuthStore(),{tt}=useI18n();const params=new URLSearchParams(location.search);
 const [project,setProject]=useState(()=>params.get("projectId")??""),[intake,setIntake]=useState(()=>params.get("intakeId")??""),[data,setData]=useState<Candidate|null>(null),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const generation=useRef(0),lock=useRef(false),abort=useRef<AbortController|null>(null),key=useRef(crypto.randomUUID()),receipt=useRef<{requestId:string;decisionId?:string}|null>(null);
 const reset=()=>{generation.current++;abort.current?.abort();lock.current=false;setBusy(false);setData(null);setError("");setNotice("");setReason("");setConfirmed(false);receipt.current=null;key.current=crypto.randomUUID();};
 useEffect(()=>{reset();return()=>{generation.current++;abort.current?.abort();};},[token]);
 const api=async(path:string,body?:unknown)=>{const response=await fetch(`/api/v1/projects/${Number(project)}/edt-engine/${path}`,{method:body?"POST":"GET",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:abort.current!.signal});const result=await response.json();if(!response.ok)throw new Error(`${response.status} · ${result.code??"REQUEST_FAILED"}: ${result.error??tt("Request unavailable; retry or restore authorized access.","Solicitud no disponible; reintente o restaure acceso autorizado.")}`);if(result.projectId!==Number(project))throw new Error(tt("The response belongs to another project.","La respuesta pertenece a otro proyecto."));return result;};
 const read=async(current:number,savedId=intake.trim())=>{const result=await api(`intakes/${encodeURIComponent(savedId)}/activation-candidate`) as Candidate;if(current!==generation.current)return;
  if(result.intakeId!==savedId||!/^[a-f0-9]{64}$/.test(result.requestFingerprint)||!Array.isArray(result.requests)||!Array.isArray(result.plan?.workItems)||!Array.isArray(result.plan?.nodes)||typeof result.canRequest!=="boolean"||typeof result.canApprove!=="boolean")throw new Error(tt("The saved candidate response is incomplete.","La respuesta del candidato guardado está incompleta."));
  if(receipt.current){const saved=result.requests.find(row=>row.id===receipt.current!.requestId);if(!saved||(receipt.current.decisionId&&(saved.state!=="approved"||saved.decisionId!==receipt.current.decisionId)))throw new Error(tt("The write receipt has not been reopened. Retry verification without another write.","El recibo de escritura no se ha reabierto. Reintente verificar sin otra escritura."));setNotice(tt("Saved activation evidence reopened and verified.","Evidencia de activación guardada reabierta y verificada."));receipt.current=null;}
  setIntake(savedId);setData(result);history.replaceState(history.state,"",`/edt-activation?projectId=${Number(project)}&intakeId=${encodeURIComponent(savedId)}&review=1`);return result;};
 const run=async(work:(current:number)=>Promise<unknown>,resolveIntake=false)=>{if(lock.current)return;if(!token||!/^\d+$/.test(project)||!Number.isSafeInteger(Number(project))||Number(project)<1||(!resolveIntake&&!intake.trim())){setError(tt("Enter an authorized project and saved Intake ID.","Ingrese un proyecto autorizado y un ID de Ingreso guardado."));return;}lock.current=true;setBusy(true);setError("");setNotice("");const current=++generation.current;abort.current=new AbortController();try{await work(current);}catch(cause){if(current===generation.current)setError(cause instanceof Error?cause.message:String(cause));}finally{if(current===generation.current){lock.current=false;setBusy(false);}}};
 const load=()=>run(async current=>{
  setData(null);setConfirmed(false);setReason("");
  if(intake.trim()){await read(current);return;}
  const response=await fetch(`/api/v1/projects/${Number(project)}/operations`,{
   headers:{Authorization:`Bearer ${token}`},signal:abort.current!.signal
  });
  if(current!==generation.current)return;
  if(!response.ok)throw Error(tt("Could not open Job Operations. Check project access and retry.","No se pudo abrir Operaciones. Revise el acceso y vuelva a intentarlo."));
  const workspace=await response.json();
  if(current!==generation.current)return;
  if(workspace.project?.id!==Number(project)||typeof workspace.intakeId!=="string"||!workspace.intakeId.trim())
   throw Error(tt("No saved Intake was found for this project. Open Job Intake & Setup.","No se encontró un ingreso guardado para este proyecto. Abra Ingreso y Configuración."));
  await read(current,workspace.intakeId.trim());
 },true);
 useEffect(()=>{if(token&&project&&(!intake||params.get("review")==="1"))void load();},[token]);
 const mutate=(request?:RequestRow)=>run(async current=>{if(receipt.current){await read(current);return;}if(!data||!confirmed||!reason.trim())throw new Error(tt("Review the saved plan, enter a reason and confirm the action.","Revise el plan guardado, ingrese un motivo y confirme la acción."));
  const result=await api(request?`activation-requests/${encodeURIComponent(request.id)}/approve`:"activation-requests",request?{expectedFingerprint:request.fingerprint,reason:reason.trim()}:{intakeId:data.intakeId,expectedFingerprint:data.requestFingerprint,reason:reason.trim(),idempotencyKey:key.current});if(current!==generation.current)return;
  if(request?typeof result.decisionId!=="string"||result.requestId!==request.id:typeof result.id!=="string"||result.fingerprint!==data.requestFingerprint)throw new Error(tt("The write receipt is incomplete. Refresh saved evidence before retrying.","El recibo está incompleto. Actualice evidencia guardada antes de reintentar."));
  receipt.current={requestId:request?request.id:result.id,...(request?{decisionId:result.decisionId}:{})};setConfirmed(false);setReason("");setData(null);await read(current);
 });
 return <main className="edt-activation" style={{maxWidth:1100,margin:"24px auto",padding:18,overflowWrap:"anywhere"}}><style>{`.edt-activation h1{font-size:28px;font-weight:750;margin:16px 0}.edt-activation h2{font-size:21px;font-weight:700;margin:16px 0}.edt-activation p{margin:10px 0;line-height:1.5}.edt-activation input:not([type=checkbox]),.edt-activation textarea{display:block;width:100%;border:1px solid #94a3b8;border-radius:6px;padding:9px;background:white}.edt-activation button{padding:9px 12px;border:1px solid #94a3b8;border-radius:7px;margin:10px 8px 10px 0;background:white;font-weight:650}.edt-activation button:disabled{opacity:.5}.edt-activation section,.edt-activation article{padding:14px;border:1px solid #cbd5e1;border-radius:9px;margin:16px 0;background:white}.edt-activation a{color:#1d4ed8;text-decoration:underline}.edt-activation [role=alert]{color:#991b1b}`}</style>
  <Link href="/all-tools">{tt("All Tools","Todas las herramientas")}</Link><h1>{tt("Governed EDT Activation","Activación EDT controlada")}</h1>
  <p>{tt("Review the saved Job Intake plan. Project leaders, managers and PMO can request approval. An assigned Operations Director can request and approve their own plan. Approval unlocks execution without changing approved hours or funding.","Revise el plan guardado en Job Intake. Los líderes, gerentes de proyecto y la PMO pueden solicitar la aprobación. El director de operaciones asignado puede solicitar y aprobar su propio plan. La aprobación habilita la ejecución sin cambiar las horas ni el presupuesto aprobados.")}</p>
  {!params.get("projectId")&&<ProjectReviewPicker/>}<details open={Boolean(params.get("projectId")&&params.get("intakeId")&&!params.get("review"))}><summary>{tt("Advanced · saved references","Avanzado · referencias guardadas")}</summary><label>{tt("Project ID","ID de proyecto")}<input inputMode="numeric" value={project} onChange={event=>{reset();setProject(event.target.value);}}/></label><label>{tt("Saved Intake ID","ID de Ingreso guardado")}<input value={intake} onChange={event=>{reset();setIntake(event.target.value);}}/></label><button disabled={busy} onClick={()=>void load()}>{tt("Reopen saved activation evidence","Reabrir evidencia de activación guardada")}</button></details>
  {Number.isSafeInteger(Number(project)) && Number(project)>0 && <p><Link href={`/projects/${Number(project)}/operations`}>{tt("Open Operations and approval authority assignments","Abrir Operaciones y asignaciones de autoridad de aprobación")}</Link></p>}
  {busy&&<p role="status">{tt("Verifying saved records…","Verificando registros guardados…")}</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {data&&<><section><h2>{tt("Server-derived candidate","Candidato derivado por el servidor")}</h2><p>{data.intakeId} · {tt("Revision","Revisión")} {data.intakeRevision}</p><p>{tt("Candidate fingerprint","Huella del candidato")}: {data.requestFingerprint}</p><p>{tt("Governance version","Versión de gobernanza")}: {data.governanceVersionId}</p><p>{tt("Pricing version","Versión de precios")}: {data.pricingVersionId}</p><p>{tt("Workflow versions","Versiones de flujos")}: {data.workflowVersionIds.join(", ")}</p>
   <h2>{tt("EDT hierarchy","Jerarquía EDT")} · {data.plan.nodes.length}</h2>{data.plan.nodes.map(row=><p key={row.sourceIdentity}>{row.kind} · {row.code} · {row.name}</p>)}<h2>{tt("Work Item identities","Identidades de trabajo")} · {data.plan.workItems.length}</h2>{data.plan.workItems.map(row=><p key={row.id}>{[data.workItemNames?.[row.id] || row.id,row.locationSnapshot?.dimensionValue,row.tradeSnapshot?.code,row.displayCode].filter(Boolean).join(" · ")}</p>)}
  </section><section><h2>{tt("Review and decision","Revisión y decisión")}</h2><label>{tt("Audit reason","Motivo de auditoría")}<textarea maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)}/></label><label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> {tt("I reviewed this saved version and confirm this action.","Revisé esta versión guardada y confirmo esta acción.")}</label>
  {data.canRequest?<button disabled={busy||!confirmed||!reason.trim()||data.requests.some(row=>["pending","approved"].includes(row.state))} onClick={()=>void mutate()}>{tt("Request director review","Solicitar revisión del director")}</button>:<p>{tt("Your current role cannot request activation.","Su rol actual no puede solicitar activación.")}</p>}
  {data.requests.length===0&&<p>{tt("No activation request is saved for this Intake.","No hay una solicitud de activación guardada para este Ingreso.")}</p>}{data.requests.map(row=><article key={row.id}><h2>{row.state} · {row.id}</h2><p>{row.fingerprint}</p><p>{tt("Requested by","Solicitado por")}: {row.requestedById} · {row.reason}</p>{row.decisionId&&<p>{tt("Immutable approval decision","Decisión de aprobación inmutable")}: {row.decisionId} · {row.decidedById} · {row.decisionReason}</p>}
   {row.state==="pending"&&(data.canApprove?<button disabled={busy||!confirmed||!reason.trim()||row.fingerprint!==data.requestFingerprint} onClick={()=>void mutate(row)}>{row.requestedById===data.actorUserId?tt("Approve my own EDT request","Aprobar mi propia solicitud de EDT"):tt("Approve saved EDT candidate","Aprobar candidato EDT guardado")}</button>:<p>{tt("An assigned Operations Director must approve this request.","Un Director de Operaciones asignado debe aprobar esta solicitud.")}</p>)}
  </article>)}</section></>}
 </main>;
}
