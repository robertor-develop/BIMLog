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

type Review = {
  importId: string;
  status: string;
  preview: {
    project: {code: string; name: string; revision: number};
    generatedAt: string;
    modules: ModuleRow[];
    warnings: {code: string; message: string}[];
  };
  review: {
    mappings: {sourceUserId: string; roles: string[]; targetUserId: number | null}[];
    destinationConflict: boolean;
    missingRequiredModules: string[];
    draft: {hourChanges?: {id:string;name:string;before:string;after:string}[]; revision: number | null; locked: boolean; repair?: boolean; added: string[]; preserved: string[]; pricedItems: number; newItems: number};
  };
  modules: Record<string, unknown>;
  filename: string;
};

type Section = [string, string, string, string];
const fields: Record<keyof typeof moduleLabels, Section[]> = {
  project: [["record","Project","Proyecto","code name lifecycle_status revision scope_summary"]],
  client: [["record","Client","Cliente","legal_name display_name"]],
  contract: [["record","Contract","Contrato","contract_code title currency_code effective_date planned_completion_date retention_terms"]],
  scope: [
    ["locations","Locations","Ubicaciones","code label location_kind"],
    ["trades","Trades","Disciplinas","code label"],
    ["deliverableTypes","Deliverables","Entregables","code label"],
  ],
  estimate: [["versions","Estimate versions","Versiones de estimación","version_number source_estimate_identity known_source_hours approval_date approval_verification"]],
  executionPlan: [
    ["version","Execution totals","Totales de ejecución","plan_number work_item_count stage_count task_count productive_hours administrative_hours unmapped_hours"],
    ["nodes","Work breakdown","Desglose del trabajo","node_kind display_name budget_hours mapped_hours mapping_status"],
  ],
  financialBaseline: [
    ["version","Financial baseline","Línea base financiera","baseline_number currency_code contract_revenue productive_value administrative_value approved_at"],
    ["workPackages","Work packages","Paquetes de trabajo","source_work_package_name productive_hours administrative_hours productive_value administrative_value"],
    ["rateLines","Rate snapshot","Tarifas registradas","currency_code rate_mode effective_rate original_value effective_value"],
  ],
  controlReference: [
    ["governanceDefinitions.versions","Governance","Gobernanza","template.name version.version_number"],
    ["governanceDefinitions.versions.rules","Approval rules","Reglas de aprobación","decision_code authority_level threshold_operator threshold_value currency_code prevent_self_approval"],
    ["roles.definitions","Roles","Roles","name category description"],
    ["deliveryWorkflowDefinitions.versions","Delivery workflows","Flujos de entrega","template.name template.description version.version_number"],
    ["deliveryWorkflowDefinitions.versions.stages","Delivery stages","Etapas de entrega","sequence name completion_outcome"],
  ],
  team: [["assignments","Source assignments","Asignaciones de origen","role_name state starts_on ends_on"]],
  folderRouting: [
    ["binding","Routing template","Plantilla de rutas","template_name version_number version_status unresolved_count"],
    ["resolvedPaths","Folder destinations","Destinos de carpetas","trade_code deliverable_type_code path outcome"],
  ],
};

function readField(input: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value,key) =>
    value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined, input);
}

const spanishColumns: Record<string,string> = {
  "code": "Código",
  "name": "Nombre",
  "lifecycle_status": "Estado del ciclo",
  "revision": "Revisión",
  "scope_summary": "Resumen del alcance",
  "legal_name": "Razón social",
  "display_name": "Nombre visible",
  "contract_code": "Código del contrato",
  "title": "Título",
  "currency_code": "Moneda",
  "effective_date": "Fecha de vigencia",
  "planned_completion_date": "Fin previsto",
  "retention_terms": "Condiciones de retención",
  "label": "Etiqueta",
  "location_kind": "Tipo de ubicación",
  "version_number": "Versión",
  "source_estimate_identity": "Estimación de origen",
  "known_source_hours": "Horas de origen",
  "approval_date": "Fecha de aprobación",
  "approval_verification": "Verificación",
  "plan_number": "Plan",
  "work_item_count": "Partidas",
  "stage_count": "Etapas",
  "task_count": "Tareas",
  "productive_hours": "Horas productivas",
  "administrative_hours": "Horas administrativas",
  "unmapped_hours": "Horas sin asignar",
  "node_kind": "Tipo de elemento",
  "budget_hours": "Horas presupuestadas",
  "mapped_hours": "Horas asignadas",
  "mapping_status": "Estado de asignación",
  "baseline_number": "Línea base",
  "contract_revenue": "Ingreso contractual",
  "productive_value": "Valor productivo",
  "administrative_value": "Valor administrativo",
  "approved_at": "Aprobado el",
  "source_work_package_name": "Paquete de trabajo",
  "rate_mode": "Tipo de tarifa",
  "effective_rate": "Tarifa vigente",
  "original_value": "Valor original",
  "effective_value": "Valor vigente",
  "decision_code": "Decisión",
  "authority_level": "Nivel de autoridad",
  "threshold_operator": "Operador",
  "threshold_value": "Umbral",
  "prevent_self_approval": "Impedir autoaprobación",
  "category": "Categoría",
  "description": "Descripción",
  "sequence": "Secuencia",
  "completion_outcome": "Resultado",
  "role_name": "Rol",
  "state": "Estado",
  "starts_on": "Inicio",
  "ends_on": "Fin",
  "template_name": "Plantilla",
  "version_status": "Estado de versión",
  "unresolved_count": "Pendientes",
  "trade_code": "Disciplina",
  "deliverable_type_code": "Entregable",
  "path": "Ruta",
  "outcome": "Resultado"
};
const spanishValues: Record<string,string> = {
  ACTIVE:"Activo", APPROVED:"Aprobado", READY:"Listo", INCLUDED:"Incluido", PENDING:"Pendiente",
  PROJECT:"Proyecto", LOCATION:"Ubicación", TRADE:"Disciplina", DELIVERABLE_TYPE:"Entregable",
  WORK_ITEM:"Partida", DELIVERY_STAGE:"Etapa de entrega", DELIVERY_TASK:"Tarea de entrega",
  CONFIRMED:"Confirmado", COMPLETED:"Completado", VERIFIED:"Verificado", DRAFT:"Borrador",
};
function DetailTable({source, section}: {source: unknown; section: Section}) {
  const {tt} = useI18n();
  const [path,en,es,columns] = section;
  const [limit,setLimit] = useState(8);
  const rows = path.split(".").reduce<unknown[]>((list, key) =>
    list.flatMap(row => readField(row,key) ?? []), [source]);
  if (!rows.length) return null;
  const keys = columns.split(" ");
  return <div className="setup-package__table">
    <table><caption>{tt(en,es)} · {rows.length}</caption>
      <thead><tr>{keys.map(key => <th key={key} scope="col">{tt(key.split(".").pop()!.replaceAll("_"," "), spanishColumns[key.split(".").pop()!] ?? "Dato")}</th>)}</tr></thead>
      <tbody>{rows.slice(0,limit).map((row,index) => <tr key={index}>{keys.map(key => {
        const value = readField(row,key);
        return <td key={key}>{typeof value === "boolean" ? (value ? tt("Yes","Sí") : "No") :
          typeof value === "number" || typeof value === "string" ? tt(String(value), spanishValues[String(value)] ?? String(value)) : "—"}</td>;
      })}</tr>)}</tbody>
    </table>
    {rows.length > limit && <button type="button" onClick={() => setLimit(limit + 50)}>{tt("Show more","Mostrar más")} · {rows.length-limit}</button>}
  </div>;
}

function SetupPackageReview({result}: {result: Review}) {
  const {tt} = useI18n();
  return <div className="setup-package__review">
    {reviewSections.map(({title,keys},index) => <details className="setup-package__review-section" key={title[0]} open>
      <summary>{String(index+1).padStart(2,"0")} — {tt(title[0],title[1])}</summary>
      <ul>{keys.map(key => {
        const entry = result.preview.modules.find(row => row.key === key);
        if (!entry) return null;
        return <li key={key}>
          <span>{tt(moduleLabels[key][0],moduleLabels[key][1])}</span>
          <span>{tt(entry.status,entry.status === "INCLUDED" ? "INCLUIDO" : entry.status === "UNAVAILABLE" ? "NO DISPONIBLE" : "EXCLUIDO")} · {entry.recordCount} {entry.recordCount === 1 ? tt("record","registro") : tt("records","registros")} {entry.reason}
            {entry.redacted && tt(" · Redacted"," · Redactado")}</span>
          {!entry.redacted && entry.status !== "UNAVAILABLE" && fields[key].map(section =>
            <DetailTable key={section[0]} source={result.modules[key]} section={section} />)}
        </li>;
      })}</ul>
    </details>)}
  </div>;
}
type Props = {
  destinationProjectId?: number;
  destinationName?: string;
  disabled?: boolean;
  onReview?: (open: boolean) => void;
  onApplied?: () => Promise<unknown>;
};

export function BimtechSetupPackageImport({destinationProjectId, destinationName, disabled, onReview, onApplied}: Props) {
  const {token} = useAuthStore();
  const {tt} = useI18n();
  const [profile,setProfile] = useState<AccessProfile|null>(null);
  const [selection,setSelection] = useState(() => new URLSearchParams(location.search).get("projectId") ?? "");
  const [result,setResult] = useState<Review|null>(null);
  const [error,setError] = useState("");
  const [acceptHours,setAcceptHours] = useState(false);
  const [busy,setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController|null>(null);
  const projectId = destinationProjectId ?? Number(selection);
  const valid = !!token && !!projectId && (!!destinationProjectId || !!profile && resolveProjectContext(profile,projectId).allow);
  const base = `/api/v1/projects/${projectId}/bimtech-setup-packages`;
  useEffect(() => {
    const controller = new AbortController();
    if (!destinationProjectId && token) void loadAccessProfile(token,controller.signal).then(value => {
      if (!controller.signal.aborted) setProfile(value);
    }).catch(() => { if (!controller.signal.aborted) setError(tt("Unable to load projects.","No se pudieron cargar los proyectos.")); });
    return () => { controller.abort(); request.current?.abort(); };
  },[token,destinationProjectId]);
  const clear = () => { setAcceptHours(false); setResult(null); setError(""); onReview?.(false); };
  async function post(path: string,body: unknown, signal: AbortSignal) {
    const response = await fetch(path,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify(body),signal});
    const data = await response.json().catch(() => {
      throw new Error(tt(
        `BIMLog returned an unreadable response (HTTP ${response.status}). Upload the file again to check its import status.`,
        `BIMLog devolvió una respuesta ilegible (HTTP ${response.status}). Vuelva a cargar el archivo para comprobar su estado.`,
      ));
    });
    if (!response.ok || !data?.importId) {
      if (response.status === 403) throw new Error(tt("A project administrator or authorized manager must import this package.","Un administrador o gerente autorizado del proyecto debe importar el paquete."));
      throw new Error(data?.error?.en ? tt(data.error.en,data.error.es ?? data.error.en) : tt("Import failed. Check the connection and retry.","Error de importación. Revise la conexión y vuelva a intentarlo."));
    }
    return data;
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (!valid || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError("");
    try { await task(controller.signal); }
    catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof SyntaxError ? tt("Choose a valid JSON file.","Elija un archivo JSON válido.") : String(reason instanceof Error ? reason.message : reason));
    } finally { request.current = null; setBusy(false); }
  }
  function reviewFile(file: File) {
    void run(async signal => {
      setAcceptHours(false); setResult(null); onReview?.(true);
      if (!/\.json$/i.test(file.name) || file.size > 5 * 1024 * 1024) throw new Error(tt("Choose a .json file up to 5 MB.","Elija un archivo .json de hasta 5 MB."));
      const pkg = JSON.parse(await file.text());
      const value = await post(base,pkg,signal);
      if (!value.review?.draft || !value.preview?.modules) throw new Error(tt("Review unavailable. Please refresh.","Revisión no disponible. Actualice la página."));
      if (signal.aborted) return;
      fileInput.current?.parentElement?.scrollIntoView({block:"nearest"});
      setResult({...value, modules:pkg.modules, filename:file.name});
      onReview?.(true);
    });
  }
  const review = result?.review;
  const acceptDeferred = result?.status === "applied" && !review?.draft.locked && !review?.destinationConflict && !!review?.draft.hourChanges?.length;
  const applied = result?.status === "applied" && !acceptDeferred;
  const external = review?.mappings.filter(row => row.targetUserId === null) ?? [];
  const blocked = (acceptDeferred && !acceptHours) || review?.destinationConflict || review?.draft.locked || !!review?.missingRequiredModules.length;
  function approve() {
    if (!result || !review || blocked || applied) return;
    void run(async signal => {
      const receipt = await post(`${base}/${result.importId}/apply`,{
        confirmed:true, acceptHourChanges:acceptHours && !!review.draft.hourChanges?.length, reviewedRevision:review.draft.revision, reviewedUsers:review.mappings, keepExternalReferences:external.length > 0,
      },signal);
      if (signal.aborted) return;
      if (receipt.status !== "applied" || receipt.importId !== result.importId) throw new Error(tt("Import not confirmed.","Importación sin confirmar."));
      setResult({...result,status:"applied",review:{...review,draft:{...review.draft,hourChanges:[]}}});
      await onApplied?.();
    });
  }
  return <section className={`setup-package${destinationProjectId ? " setup-package--embedded" : ""}`} aria-label={tt("Import from BIMTECH","Importar desde BIMTECH")}>
    {!destinationProjectId && <header className="setup-package__hero">
      <Link href="/all-tools">{tt("All Tools","Herramientas")}</Link>
      <h1>{tt("BIMTECH Setup Package","Paquete de configuración BIMTECH")}</h1>
      <label>{tt("Destination project","Proyecto de destino")}
        <select value={selection} disabled={busy} onChange={event => {clear();setSelection(event.target.value);}}>
          <option value="">{tt("Select a project","Seleccione un proyecto")}</option>
          {profile?.facts.activeProjects.map(project => <option key={project.id} value={project.id}>{[project.code, project.name].filter(Boolean).join(" - ") || tt("Project","Proyecto")+" #"+project.id} · {project.role}</option>)}
        </select>
      </label>
    </header>}
    <div className="setup-package__drop" onDragOver={event=>event.preventDefault()} onDrop={event=>{
      event.preventDefault(); const file=event.dataTransfer.files[0]; if(file) reviewFile(file);
    }}>
      <div><strong>{tt("Import from BIMTECH","Importar desde BIMTECH")}</strong>
        <p>{destinationName || (projectId ? "#" + projectId : "")} · {tt("Drop a Setup Package V1 here or choose a file. Up to 5 MB.","Arrastre un paquete V1 aquí o elija un archivo. Hasta 5 MB.")}</p>
      </div>
      <input type="file" ref={fileInput} hidden accept=".json,application/json" onChange={event=>{
        const file=event.target.files?.[0]; event.target.value=""; if(file) reviewFile(file);
      }}/>
      <button type="button" className="setup-package__primary" disabled={!valid || busy || disabled} onClick={()=>fileInput.current?.click()}>
        {result ? tt("Replace file","Cambiar archivo") : tt("Upload BIMTECH Setup Package (.json)","Cargar paquete de configuración BIMTECH (.json)")}
      </button>
    </div>
    {disabled && !busy && <p role="status">{tt("Save your pending changes before uploading.","Guarde los cambios pendientes antes de cargar el archivo.")}</p>}
    {busy && <p role="status">{tt("Processing package…","Procesando paquete…")}</p>}
    {error && <div className="setup-package__message setup-package__message--error" role="alert">{error}
      {!result && <button type="button" onClick={clear}>{tt("Dismiss","Cerrar")}</button>}</div>}
    {result && review && <section className="setup-package__card setup-package__card--preview">
      <div className="setup-package__card-heading">
        <div><span>{tt("Project Setup Review","Revisión de configuración")} · V1 · Rev. {result.preview.project.revision}</span>
          <h2>{result.preview.project.code} — {result.preview.project.name}</h2>
          <small>{result.filename} · {result.preview.generatedAt}</small>
        </div>
        {!applied && <button type="button" className="setup-package__primary" disabled={blocked || disabled || busy} onClick={approve}>{tt("Approve & Import","Aprobar e importar")}</button>}
      </div>
      {applied ? <div className="setup-package__message setup-package__message--success" role="status">{tt("Package imported into Job Intake. No project activation.","Paquete importado en Ingreso. El proyecto no se activó.")}</div> :
      <div role="status">
        <b>{result.preview.modules.filter(row=>row.status==="INCLUDED").length}/10 {tt("modules included","módulos incluidos")} · {review.draft.newItems} {tt("new contract items","partidas nuevas")} · {review.draft.pricedItems} {tt("approved rates applied to items","tarifas aprobadas para las partidas")} · {tt("Integrity verified","Integridad verificada")}</b>
        {!applied && !!review.draft.hourChanges?.length && <section>
          <h3>{tt("Revised hours","Horas revisadas")}</h3>
          <ul>{review.draft.hourChanges.map(change => <li key={change.id}>{change.name} · {change.before} → {change.after} h</li>)}</ul>
          <label><input type="checkbox" checked={acceptHours} onChange={event=>setAcceptHours(event.target.checked)} /> {tt("Apply the listed hour changes on approval","Aplicar los cambios de horas indicados al aprobar")}</label>
        </section>}
        <p>{tt("Existing values stay unchanged unless you accept revised hours. This does not activate the project.","Se conservan los valores existentes salvo que aceptes las horas revisadas. El proyecto no se activará.")}</p>
        {!!review.draft.preserved.length && <p>{tt("Existing values kept","Valores que se conservan")} · {review.draft.preserved.map(field => field.replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase()).join(", ")}</p>}
        {review.destinationConflict && <p role="alert">{tt("Different source project or newer revision already imported.","Ya se importó otro proyecto de origen o una revisión posterior.")}</p>}
        {review.draft.repair && <p role="status">{tt("Repair missing EDT locations. Existing hours, assignments and workflows stay unchanged. Director approval is still required.","Completar las ubicaciones faltantes de la EDT. Se mantienen las horas, asignaciones y flujos actuales. Aún se requiere la aprobación del director.")}</p>}
        {review.draft.locked && <p role="alert">{tt("Activated Intake is locked.","El ingreso activado está bloqueado.")}</p>}
        {!!review.missingRequiredModules.length && <p role="alert">{tt("Missing required modules","Faltan módulos obligatorios")} · {review.missingRequiredModules.join(", ")}</p>}
      </div>}
      {!!external.length && <p className="setup-package__warning">{external.length} {tt("unlinked BIMTECH users retained as source references only. No access granted.","usuarios BIMTECH sin vínculo se conservan solo como referencias. No se otorgan permisos.")} {external.map(row=>row.roles.join(", ")).join(" · ")}</p>}
      {result.preview.warnings.map((warning,index)=><p className="setup-package__warning" key={index}>{warning.code} · {tt(warning.message,"Revisa la información del módulo indicado antes de aprobar.")}</p>)}
      <button type="button" disabled={busy} onClick={clear}>{applied && !destinationProjectId ? tt("Close","Cerrar") : applied ? tt("Return to Job Intake","Volver a Ingreso") : tt("Cancel review","Cancelar revisión")}</button>
      {applied && !destinationProjectId && <Link href={`/projects/${projectId}/intake`}>{tt("Open Job Intake","Abrir Ingreso")}</Link>}
      <SetupPackageReview key={result.importId} result={result}/>
      {!applied && <div className="setup-package__apply">
        <p>{tt("Destination","Destino")} · {destinationName || "#" + projectId}</p>
        <button type="button" className="setup-package__primary" disabled={blocked || disabled || busy} onClick={()=>{
          fileInput.current?.parentElement?.scrollIntoView({block:"start"}); approve();
        }}>{tt("Approve & Import","Aprobar e importar")}</button>
      </div>}
    </section>}
  </section>;
}
export default BimtechSetupPackageImport;
