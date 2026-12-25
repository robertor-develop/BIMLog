import { useMemo, useState } from "react";
import { Link } from "wouter";
import { AlertCircle, ArrowLeft, BookOpen, Calculator, CheckCircle2, ChevronRight, CircleHelp, Compass, Database, Download, FileOutput, History, Info, KeyRound, Lightbulb, Search, ShieldCheck, Wrench } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { downloadPdfResponse, PrintPdfButton } from "@/components/PrintPdfButton";
import { useAuthStore } from "@/store/auth";
import { WORKFLOW_LESSONS, HELP_CATEGORIES, HELP_RELEASES, HELP_TOPICS, HELP_TROUBLESHOOTING, helpTopicForContext, type HelpText } from "@/lib/help-content";
import { BIMLOG_RELEASE_VERSION } from "@workspace/api-zod";
import { TaskJourneyGuide } from "@/components/TaskJourneyGuide";
import { safeHelpReturn } from "@/lib/task-journeys";

type View = "academy" | "manual" | "guides" | "troubleshooting" | "releases";

const HELP_VIEWS: View[] = ["manual", "academy", "guides", "troubleshooting", "releases"];
const HELP_RELEASE_VERSION = BIMLOG_RELEASE_VERSION;

function queryValue(name: string) {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get(name) ?? "";
}

function safeBackPath() {
  return safeHelpReturn(queryValue("from"));
}

function returnWorkspaceLabel(path: string, language: "en" | "es") {
  if (path === "/dashboard") return language === "es" ? "Sede" : "Headquarters";
  const segment = path.split("?")[0].split("/").filter(Boolean).at(-1) ?? "project";
  const labels: Record<string, [string, string]> = {
    intake: ["Job Intake & Setup", "Ingreso y configuración"], operations: ["Job Operations", "Operaciones del trabajo"],
    files: ["Files", "Archivos"], rfis: ["RFIs", "RFIs"], submittals: ["Submittals", "Entregables"],
    meetings: ["Meetings", "Reuniones"], reports: ["Reports", "Informes"], team: ["Team", "Equipo"],
    integrations: ["Integrations", "Integraciones"], convention: ["Convention Builder", "Constructor de convención"],
    "command-center": ["Coordinator Command Center", "Centro de mando del coordinador"],
  };
  const pair = labels[segment] ?? ["Project workspace", "Espacio del proyecto"];
  return language === "es" ? pair[1] : pair[0];
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function requestedView(): View {
  const value = queryValue("view");
  return HELP_VIEWS.includes(value as View) ? (value as View) : "manual";
}

function manualSections(topics: typeof HELP_TOPICS, language: "en" | "es") {
  const tx = (value: HelpText) => value[language];
  return topics.map((topic) => ({
    title: tx(topic.title),
    body: [
      tx(topic.summary),
      `${language === "es" ? "Propósito" : "Purpose"}: ${tx(topic.purpose)}`,
      `${language === "es" ? "Dónde abrir" : "Entry point"}: ${tx(topic.entryPoint)}`,
      ...topic.beforeYouBegin.map((item) => tx(item)),
      ...topic.keyConcepts.map((item) => `${tx(item.name)}: ${tx(item.meaning)}`),
      ...topic.controls.map((item) => `${tx(item.name)}: ${tx(item.meaning)}`),
      ...topic.validationRules.map((item) => tx(item)),
      ...topic.steps.map((step, index) => `${index + 1}. ${tx(step.title)} - ${tx(step.body)}`),
      `${language === "es" ? "Resultado" : "Result"}: ${tx(topic.result)}`,
      ...topic.outputs.map((item) => tx(item)),
      ...topic.troubleshooting.map((item) => tx(item)),
    ].join("\n\n"),
  }));
}

export function HelpCenter() {
  const { token } = useAuthStore();
  const { lang, setLanguage } = useI18n();
  const text = (value: HelpText) => value[lang === "es" ? "es" : "en"];
  const label = (en: string, es: string) => (lang === "es" ? es : en);
  const requested = queryValue("topic") || queryValue("context");
  const initialTopic = helpTopicForContext(requested);
  const [view, setView] = useState<View>(requestedView);
  const [topicId, setTopicId] = useState(initialTopic.id);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [pdfScope, setPdfScope] = useState<"complete" | "filtered" | "section">("complete");
  const [pdfError, setPdfError] = useState("");
  const backPath = safeBackPath();
  const backLabel = returnWorkspaceLabel(backPath, lang === "es" ? "es" : "en");

  const filteredTopics = useMemo(() => {
    const needle = normalize(query.trim());
    return HELP_TOPICS.filter((topic) => {
      if (category !== "all" && topic.category !== category) return false;
      if (!needle) return true;
      return normalize([
        topic.title.en, topic.title.es, topic.summary.en, topic.summary.es,
        ...topic.keywords, ...topic.steps.flatMap((step) => [step.title.en, step.title.es, step.body.en, step.body.es]),
        topic.purpose.en, topic.purpose.es, topic.entryPoint.en, topic.entryPoint.es,
        ...topic.beforeYouBegin.flatMap((item) => [item.en, item.es]),
        ...topic.keyConcepts.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
        ...topic.controls.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
        ...topic.statusLifecycle.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
        ...topic.validationRules.flatMap((item) => [item.en, item.es]),
        ...topic.fields.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
        ...topic.calculations.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
        ...topic.auditTrail.flatMap((item) => [item.en, item.es]),
        ...topic.boundaries.flatMap((item) => [item.en, item.es]),
        ...topic.relatedWorkspaces.flatMap((item) => [item.name.en, item.name.es, item.meaning.en, item.meaning.es]),
      ].join(" ")).includes(needle);
    });
  }, [category, query]);
  const topic = HELP_TOPICS.find((candidate) => candidate.id === topicId) ?? filteredTopics[0] ?? HELP_TOPICS[0];

  async function exportManualPdf() {
    if (!token) return;
    setExportingPdf(true); setPdfError("");
    try {
      const language = lang === "es" ? "es" : "en";
      const topics = pdfScope === "complete" ? HELP_TOPICS : pdfScope === "filtered" ? filteredTopics : [topic];
      const title = label(pdfScope === "section" ? `BIMLog User Manual - ${topic.title.en}` : "BIMLog User Manual", pdfScope === "section" ? `Manual de BIMLog - ${topic.title.es}` : "Manual del usuario de BIMLog");
      const response = await fetch("/api/v1/help/manual/pdf", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ language, lang: language, title, sections: manualSections(topics, language) }) });
      await downloadPdfResponse(response, pdfScope === "section" ? `BIMLog-${topic.id}-${language}.pdf` : `BIMLog-user-manual-${language}.pdf`);
    } catch (cause) { setPdfError(cause instanceof Error ? cause.message : label("The User Manual PDF could not be generated.", "No se pudo generar el PDF del Manual.")); }
    finally { setExportingPdf(false); }
  }

  function selectTopic(nextTopicId: string, nextView: View = "manual") {
    setTopicId(nextTopicId);
    setView(nextView);
    setQuery("");
    setCategory("all");
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("topic", nextTopicId);
      params.set("view", nextView);
      window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  const tabs: Array<{ id: View; icon: typeof BookOpen; en: string; es: string }> = [
    { id: "manual", icon: BookOpen, en: "User Manual", es: "Manual del usuario" },
    { id: "academy", icon: BookOpen, en: "Academy", es: "Academia" },
    { id: "guides", icon: Compass, en: "Task guides", es: "Guías de trabajo" },
    { id: "troubleshooting", icon: Wrench, en: "Troubleshooting", es: "Solución de problemas" },
    { id: "releases", icon: History, en: "What's New", es: "Novedades" },
  ];
  const roleJourneys = [
    { id: "getting-started", en: "Project user", es: "Usuario de proyecto", detailEn: "Projects, records, files and everyday actions", detailEs: "Proyectos, registros, archivos y acciones diarias" },
    { id: "command-center", en: "Coordinator", es: "Coordinador", detailEn: "Command center, coordination, meetings and reports", detailEs: "Centro de mando, coordinación, reuniones e informes" },
    { id: "directory-administration", en: "Project administrator", es: "Administrador de proyecto", detailEn: "Team, permissions, workflows and project setup", detailEs: "Equipo, permisos, flujos y configuración del proyecto" },
    { id: "integrations", en: "Company administrator", es: "Administrador de empresa", detailEn: "Catalogs, governance, connections and integrations", detailEs: "Catálogos, gobierno, conexiones e integraciones" },
    { id: "commercial-overview", en: "Finance user", es: "Usuario financiero", detailEn: "Budgets, contracts, APU and verified evidence", detailEs: "Presupuestos, contratos, APU y evidencia verificada" },
  ];

  return (
    <div className="hc-page">
      <style>{`
        .hc-hero h1{color:#fff}
        .hc-page{min-height:100vh;background:#f6f8fb;color:#172033}.hc-shell{max-width:1280px;margin:0 auto;padding:24px}.hc-back{display:inline-flex;align-items:center;gap:6px;color:#526178;text-decoration:none;font-size:13px;font-weight:650;margin-bottom:8px}.hc-return-context{font-size:12px;color:#68758a;margin:0 0 18px}.hc-hero{background:linear-gradient(135deg,#13233f,#244b96);color:#fff;border-radius:16px;padding:24px;box-shadow:0 18px 40px rgba(17,39,78,.16)}.hc-hero-row{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap}.hc-kicker{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#bcd2ff}.hc-hero h1{font-size:28px;margin:5px 0 7px}.hc-hero p{max-width:760px;margin:0;color:#e2ebff;line-height:1.6;font-size:14px}.hc-version{font-size:11px;border:1px solid rgba(255,255,255,.28);padding:7px 10px;border-radius:999px;white-space:nowrap}.hc-search{position:relative;margin-top:18px;max-width:760px}.hc-search svg{position:absolute;left:13px;top:12px;width:17px}.hc-search input{width:100%;height:42px;border:0;border-radius:10px;padding:0 14px 0 40px;font-size:14px;outline:2px solid transparent}.hc-search input:focus{outline-color:#8cb3ff}.hc-tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;background:#fff;border:1px solid #dce3ed;border-radius:13px;padding:7px;margin:16px 0}.hc-tab{border:0;background:transparent;border-radius:8px;padding:10px;display:flex;align-items:center;justify-content:center;gap:7px;font-weight:750;color:#526178;cursor:pointer}.hc-tab.active{background:#eaf1ff;color:#174da8}.hc-tab svg{width:16px}.hc-layout{display:grid;grid-template-columns:290px minmax(0,1fr);gap:18px;align-items:start}.hc-nav,.hc-article,.hc-card{background:#fff;border:1px solid #dce3ed;border-radius:14px}.hc-nav{padding:14px;position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto}.hc-filter{width:100%;height:36px;border:1px solid #cdd6e4;border-radius:8px;padding:0 9px;margin-bottom:12px;background:#fff}.hc-category{margin:13px 0 6px;font-size:10px;color:#758197;font-weight:800;text-transform:uppercase;letter-spacing:.08em}.hc-topic-button{width:100%;border:0;background:transparent;text-align:left;padding:9px 10px;border-radius:8px;font-size:12px;line-height:1.35;color:#3d4b61;cursor:pointer;display:flex;justify-content:space-between;gap:8px}.hc-topic-button:hover{background:#f3f6fa}.hc-topic-button.active{background:#eaf1ff;color:#174da8;font-weight:750}.hc-topic-button svg{width:13px;flex:none}.hc-empty{padding:18px 8px;text-align:center;color:#758197;font-size:12px}.hc-article{padding:26px}.hc-article h2{font-size:25px;margin:0 0 7px}.hc-summary{color:#526178;line-height:1.65;font-size:14px;margin:0 0 16px}.hc-article-actions{display:flex;justify-content:flex-end;margin:-4px 0 8px}.hc-print{display:inline-flex;gap:6px;align-items:center;border:1px solid #cdd6e4;background:#fff;border-radius:8px;padding:7px 10px;color:#40506a;font-size:11px;font-weight:750;cursor:pointer}.hc-badges{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px}.hc-badge{font-size:11px;font-weight:700;padding:5px 8px;border-radius:999px;background:#f0f4f9;color:#40506a}.hc-tip{border-left:4px solid #2563eb;background:#eff5ff;border-radius:8px;padding:13px 15px;margin:18px 0;color:#233d68;font-size:13px;line-height:1.55}.hc-purpose{background:#f8fafc;border:1px solid #dce3ed;border-radius:10px;padding:14px;font-size:13px;line-height:1.6}.hc-section-title{font-size:15px;margin:24px 0 12px;display:flex;align-items:center;gap:7px}.hc-section-title svg{width:17px;color:#2563eb}.hc-definitions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.hc-definition{border:1px solid #e2e7ef;border-radius:9px;padding:12px}.hc-definition dt{font-size:12px;font-weight:800;color:#263650;margin-bottom:5px}.hc-definition dd{margin:0;color:#526178;font-size:12px;line-height:1.55}.hc-list{margin:0;padding-left:21px;color:#526178;font-size:12px;line-height:1.75}.hc-example{background:#f5f3ff;border:1px solid #ddd6fe;border-radius:10px;padding:14px;color:#4c3d75;font-size:12px;line-height:1.6}.hc-example strong{display:block;color:#392a68;margin-bottom:4px}.hc-steps{display:flex;flex-direction:column;gap:10px}.hc-step{display:grid;grid-template-columns:28px minmax(0,1fr);gap:11px;padding:13px;border:1px solid #e2e7ef;border-radius:10px}.hc-step-number{width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#eaf1ff;color:#174da8;font-size:11px;font-weight:850}.hc-step h3{font-size:13px;margin:1px 0 4px}.hc-step p{font-size:12px;color:#526178;line-height:1.6;margin:0}.hc-result{background:#edf9f2;border:1px solid #bfe7cf;border-radius:10px;padding:14px;color:#195d37;font-size:13px;line-height:1.55}.hc-issues{display:grid;gap:8px}.hc-issue{display:flex;gap:9px;background:#fff8eb;border:1px solid #f5deb3;border-radius:9px;padding:11px;font-size:12px;color:#65491d;line-height:1.55}.hc-issue svg{width:16px;flex:none;margin-top:1px}.hc-card-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.hc-card{padding:17px}.hc-card h3{font-size:14px;margin:0 0 6px}.hc-card p{font-size:12px;color:#526178;line-height:1.6;margin:0 0 12px}.hc-link-button{border:0;background:#eaf1ff;color:#174da8;padding:8px 10px;border-radius:7px;font-size:11px;font-weight:750;cursor:pointer}.hc-guide-list{display:grid;gap:12px}.hc-guide{background:#fff;border:1px solid #dce3ed;border-radius:13px;padding:18px}.hc-guide h3{margin:0 0 6px;font-size:16px}.hc-guide p{color:#526178;font-size:12px;line-height:1.55}.hc-guide ol{padding-left:20px;color:#3d4b61;font-size:12px;line-height:1.7}.hc-guide-actions{display:flex;justify-content:flex-end}.hc-note{font-size:12px;color:#68758a;margin:0 0 14px;line-height:1.6}.hc-count{font-weight:800;color:#174da8}.hc-footer-note{margin-top:16px;text-align:center;font-size:11px;color:#758197}.hc-footer-note strong{color:#40506a}
        .hc-downloads{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.hc-download{display:inline-flex;align-items:center;gap:7px;border-radius:9px;background:#fff;color:#174da8;padding:9px 12px;text-decoration:none;font-size:12px;font-weight:800;box-shadow:0 1px 3px rgba(20,40,70,.15)}.hc-download:hover{background:#eff5ff}.hc-download svg{width:16px}.hc-role-section{margin:16px 0;background:#fff;border:1px solid #dce3ed;border-radius:14px;padding:18px}.hc-role-head{display:flex;justify-content:space-between;gap:12px;align-items:end;flex-wrap:wrap}.hc-role-head h2{font-size:18px;margin:0}.hc-role-head p{font-size:12px;color:#68758a;margin:0}.hc-role-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-top:13px}.hc-role{border:1px solid #dce3ed;background:#f9fbfd;border-radius:10px;padding:13px;text-align:left;cursor:pointer}.hc-role:hover{border-color:#8cb3ff;background:#f1f6ff}.hc-role strong{display:block;font-size:12px;color:#243650;margin-bottom:5px}.hc-role span{font-size:11px;line-height:1.45;color:#68758a}.hc-help-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:13px}.hc-help-actions a{font-size:11px;font-weight:800;text-decoration:none;color:#174da8;background:#eaf1ff;border-radius:8px;padding:8px 10px}
        @media(max-width:850px){.hc-shell{padding:14px}.hc-tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.hc-layout{grid-template-columns:1fr}.hc-nav{position:static;max-height:360px}.hc-article{padding:18px}.hc-card-grid,.hc-definitions{grid-template-columns:1fr}.hc-role-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.hc-hero h1{font-size:23px}}
        @media(max-width:480px){.hc-tab{font-size:11px;padding:9px 5px}.hc-hero{padding:19px}.hc-step{grid-template-columns:24px minmax(0,1fr);padding:11px}.hc-step-number{width:24px;height:24px}}
        @media print{.hc-page{background:#fff}.hc-back,.hc-hero,.hc-tabs,.hc-nav,.hc-article-actions,.hc-footer-note{display:none!important}.hc-shell{max-width:none;padding:0}.hc-layout{display:block}.hc-article{border:0;padding:0}.hc-definition,.hc-step,.hc-result,.hc-example,.hc-issue{break-inside:avoid}.hc-article h2{font-size:22pt}}
      `}</style>
      <main className="hc-shell">
        <Link href={backPath} className="hc-back"><ArrowLeft size={15}/>{label(`Return to ${backLabel}`, `Volver a ${backLabel}`)}</Link>
        <p className="hc-return-context">{label("This returns to the exact page where you opened Help.", "Esto regresa a la página exacta donde abrió Ayuda.")}</p>
        <header className="hc-hero">
            <div className="hc-hero-row">
            <div><div className="hc-kicker">BIMLog {label("Support", "Soporte")}</div><h1>{label("Help Center", "Centro de ayuda")}</h1><p>{label("One place for quick reminders, guided workflows, the complete user manual, troubleshooting, and release information.", "Un solo lugar para recordatorios, flujos guiados, el manual completo, solución de problemas e información de versiones.")}</p><div className="hc-downloads"><a className="hc-download" href="/docs/BIMLog-Manual-de-Usuario-ES.pdf" target="_blank" rel="noreferrer" download><Download/>{label("Illustrated manual in Spanish", "Manual ilustrado en español")}</a><a className="hc-download" href="/docs/BIMLog-User-Manual-EN.pdf" target="_blank" rel="noreferrer" download><Download/>{label("Illustrated manual in English", "Manual ilustrado en inglés")}</a><a className="hc-download" href="/docs/BIMLog-Quick-Start-ES-EN.pdf" target="_blank" rel="noreferrer" download><Download/>{label("Bilingual quick start", "Inicio rápido bilingüe")}</a></div></div>
            <div className="hc-article-actions"><PrintPdfButton lang={lang} selectionMode loading={exportingPdf} disabled={!token} options={<div style={{display:"grid",gap:8}}>{([['complete',label('Complete manual','Manual completo')],['filtered',label('Current category and search','Categoría y búsqueda actuales')],['section',label('Current manual section','Sección actual')]] as const).map(([value,text])=><label key={value} style={{display:"flex",alignItems:"center",gap:8,fontSize:13}}><input type="radio" name="help-pdf-scope" value={value} checked={pdfScope===value} onChange={()=>setPdfScope(value)}/><span>{text}</span></label>)}</div>} currentViewSummary={[`${label("Language","Idioma")}: ${lang === "es" ? "ES" : "EN"}`, `${label("Release","Versión")}: ${HELP_RELEASE_VERSION}`]} onClick={() => void exportManualPdf()}/><div className="hc-version">{HELP_RELEASE_VERSION} · {label("Full operational reference", "Referencia operativa completa")}</div></div>
          </div>
          <div className="hc-search"><Search/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={label("Search features, actions, errors, or terms", "Buscar funciones, acciones, errores o términos")} aria-label={label("Search Help Center", "Buscar en Centro de ayuda")}/></div>
        </header>

        <section className="hc-role-section" aria-labelledby="role-guides-title"><div className="hc-role-head"><div><h2 id="role-guides-title">{label("Start with your role", "Comience con su rol")}</h2><p>{label("Choose a guided starting point. Every authorized capability remains available through the full manual and All Tools.", "Elija un punto de inicio guiado. Toda capacidad autorizada permanece disponible en el manual completo y Todas las herramientas.")}</p></div></div><div className="hc-role-grid">{roleJourneys.map((role)=><button className="hc-role" key={role.id} onClick={()=>selectTopic(role.id,"guides")}><strong>{label(role.en,role.es)}</strong><span>{label(role.detailEn,role.detailEs)}</span></button>)}</div><div className="hc-help-actions"><Link href="/all-tools">{label("Open All Tools", "Abrir Todas las herramientas")}</Link><Link href={`/feedback?from=${encodeURIComponent(backPath)}`}>{label("Report a problem or suggestion", "Reportar un problema o sugerencia")}</Link></div></section>

        <nav className="hc-tabs" aria-label={label("Help Center sections", "Secciones del Centro de ayuda")}>
          {tabs.map((tab) => { const Icon = tab.icon; return <button key={tab.id} className={`hc-tab${view === tab.id ? " active" : ""}`} aria-pressed={view === tab.id} onClick={() => selectTopic(topic.id, tab.id)}><Icon/>{label(tab.en, tab.es)}</button>; })}
        </nav>

        {view === "manual" && <div className="hc-layout">
          <aside className="hc-nav">
            <select className="hc-filter" value={category} onChange={(event) => setCategory(event.target.value)} aria-label={label("Filter manual category", "Filtrar categoría del manual")}>
              <option value="all">{label("All manual sections", "Todas las secciones")}</option>
              {HELP_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{text(item.label)}</option>)}
            </select>
            {HELP_CATEGORIES.map((item) => { const topics = filteredTopics.filter((candidate) => candidate.category === item.id); if (!topics.length) return null; return <div key={item.id}><div className="hc-category">{text(item.label)}</div>{topics.map((candidate) => <button key={candidate.id} className={`hc-topic-button${topic.id === candidate.id ? " active" : ""}`} onClick={() => selectTopic(candidate.id)}><span>{text(candidate.title)}</span><ChevronRight/></button>)}</div>; })}
            {filteredTopics.length === 0 && <div className="hc-empty">{label("No manual section matches this search.", "Ninguna sección coincide con la búsqueda.")}</div>}
          </aside>
          <article className="hc-article">
            {pdfError && <div className="hc-issue" role="alert"><AlertCircle/>{pdfError}</div>}
            <h2>{text(topic.title)}</h2><p className="hc-summary">{text(topic.summary)}</p>
            <div className="hc-badges"><span className="hc-badge">{label("Audience", "Usuarios")}: {text(topic.audience)}</span><span className="hc-badge">{text(topic.availability)}</span></div>
            <h3 className="hc-section-title"><Info/>{label("Purpose and when to use it", "Propósito y cuándo usarlo")}</h3><div className="hc-purpose">{text(topic.purpose)}</div>
            <h3 className="hc-section-title"><Compass/>{label("Where to find it", "Dónde encontrarlo")}</h3><div className="hc-purpose">{text(topic.entryPoint)}</div>
            {topic.beforeYouBegin.length > 0 && <><h3 className="hc-section-title"><CheckCircle2/>{label("Before you begin", "Antes de comenzar")}</h3><ul className="hc-list">{topic.beforeYouBegin.map((item,index)=><li key={index}>{text(item)}</li>)}</ul></>}
            {topic.keyConcepts.length > 0 && <><h3 className="hc-section-title"><BookOpen/>{label("Key concepts and terminology", "Conceptos y terminología")}</h3><dl className="hc-definitions">{topic.keyConcepts.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            {topic.permissions.length > 0 && <><h3 className="hc-section-title"><KeyRound/>{label("Access and permissions", "Acceso y permisos")}</h3><ul className="hc-list">{topic.permissions.map((item,index)=><li key={index}>{text(item)}</li>)}</ul></>}
            {topic.controls.length > 0 && <><h3 className="hc-section-title"><Compass/>{label("Controls and actions", "Controles y acciones")}</h3><dl className="hc-definitions">{topic.controls.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            {topic.statusLifecycle.length > 0 && <><h3 className="hc-section-title"><History/>{label("Statuses and lifecycle", "Estados y ciclo de vida")}</h3><dl className="hc-definitions">{topic.statusLifecycle.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            {topic.validationRules.length > 0 && <><h3 className="hc-section-title"><ShieldCheck/>{label("Validation rules", "Reglas de validación")}</h3><ul className="hc-list">{topic.validationRules.map((item,index)=><li key={index}>{text(item)}</li>)}</ul></>}
            {topic.fields.length > 0 && <><h3 className="hc-section-title"><Compass/>{label("Fields and what they mean", "Campos y su significado")}</h3><dl className="hc-definitions">{topic.fields.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            {topic.calculations.length > 0 && <><h3 className="hc-section-title"><Calculator/>{label("Calculations and formulas", "Cálculos y fórmulas")}</h3><dl className="hc-definitions">{topic.calculations.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            <div className="hc-tip"><strong>{label("Quick help:", "Ayuda rápida:")}</strong> {text(topic.quickTip)}</div>
            <h3 className="hc-section-title"><Compass/>{label("Detailed workflow", "Flujo detallado")}</h3>
            <div className="hc-steps">{topic.steps.map((step, index) => <section className="hc-step" key={`${topic.id}-${index}`}><div className="hc-step-number">{index + 1}</div><div><h3>{text(step.title)}</h3><p>{text(step.body)}</p></div></section>)}</div>
            <h3 className="hc-section-title"><CheckCircle2/>{label("Expected result", "Resultado esperado")}</h3><div className="hc-result">{text(topic.result)}</div>
            <h3 className="hc-section-title"><Database/>{label("What BIMLog saves", "Qué guarda BIMLog")}</h3><ul className="hc-list">{topic.savedRecords.map((item,index)=><li key={index}>{text(item)}</li>)}</ul>
            {topic.auditTrail.length > 0 && <><h3 className="hc-section-title"><History/>{label("Audit trail and history", "Auditoría e historial")}</h3><ul className="hc-list">{topic.auditTrail.map((item,index)=><li key={index}>{text(item)}</li>)}</ul></>}
            {topic.boundaries.length > 0 && <><h3 className="hc-section-title"><ShieldCheck/>{label("Important boundaries", "Límites importantes")}</h3><ul className="hc-list">{topic.boundaries.map((item,index)=><li key={index}>{text(item)}</li>)}</ul></>}
            {topic.relatedWorkspaces.length > 0 && <><h3 className="hc-section-title"><ChevronRight/>{label("Related workspaces and handoffs", "Espacios relacionados y entregas")}</h3><dl className="hc-definitions">{topic.relatedWorkspaces.map((item,index)=><div className="hc-definition" key={index}><dt>{text(item.name)}</dt><dd>{text(item.meaning)}</dd></div>)}</dl></>}
            <h3 className="hc-section-title"><FileOutput/>{label("Outputs and exports", "Resultados y exportaciones")}</h3><ul className="hc-list">{topic.outputs.map((item,index)=><li key={index}>{text(item)}</li>)}</ul>
            <h3 className="hc-section-title"><Lightbulb/>{label("Worked example", "Ejemplo práctico")}</h3><div className="hc-example"><strong>{label("Scenario", "Escenario")}</strong>{text(topic.example.scenario)}<strong style={{marginTop:8}}>{label("What happens", "Qué sucede")}</strong>{text(topic.example.outcome)}</div>
            <h3 className="hc-section-title"><AlertCircle/>{label("Common problems", "Problemas comunes")}</h3><div className="hc-issues">{topic.troubleshooting.map((item, index) => <div className="hc-issue" key={index}><AlertCircle/>{text(item)}</div>)}</div>
          </article>
        </div>}

        {view === "academy" && <section aria-labelledby="academy-title">
          <button type="button" className="hc-link-button" onClick={() => setLanguage(lang === "es" ? "en" : "es")}>{label("Escuchar en español", "Listen in English")}</button>
          <h2 id="academy-title">{label("Practice in your training project","Practique en su proyecto de formación")}</h2>
          <p>{label("Use sample records only. Open each question to check your answer.","Use solo datos de práctica. Abra cada pregunta para comprobar su respuesta.")}</p>
          <div className="hc-card-grid">{WORKFLOW_LESSONS.map((lesson,index)=>{
            const project = /^\/projects\/(\d+)(?:[/?#]|$)/.exec(backPath)?.[1];
            const destination = lesson.topic === "job-intake" ? "intake" : "operations";
            return <article className="hc-card" key={lesson.title.en}>
              <h3>{index+1}. {text(lesson.title)}</h3>
              <audio controls preload="none" style={{width:"100%"}} aria-label={text(lesson.title)}
                src={`/academy/${lesson.recording}-${lang === "es" ? "es" : "en"}.mp3`}
                onPlay={event => event.currentTarget.closest("section")?.querySelectorAll("audio").forEach(player => {
                  if (player !== event.currentTarget) player.pause();
                })} />
              <details><summary>{label("Audio transcript","Transcripción del audio")}</summary>
                <p style={{whiteSpace:"pre-line"}}>{text(lesson.transcript)}</p>
              </details>
              <p>{text(lesson.body)}</p>
              <details><summary>{text(lesson.check)}</summary><p>{text(lesson.answer)}</p></details>
              <div className="hc-guide-actions">
                <button className="hc-link-button" onClick={()=>selectTopic(lesson.topic)}>{label("Open manual","Abrir manual")}</button>
                {project && <Link href={`/projects/${project}/${destination}`}>{destination==="intake" ? label("Open Job Intake","Abrir Ingreso") : label("Open Job Operations","Abrir Operaciones")}</Link>}
              </div>
            </article>;
          })}</div>
        </section>}
        {view === "guides" && <section><TaskJourneyGuide language={lang === "es" ? "es" : "en"} from={backPath}/><p className="hc-note">{label("Quick Guides condense each complete manual section into an executable checklist. Open the manual when you need definitions, permissions, calculations, or troubleshooting.", "Las Guías rápidas condensan cada sección en una lista ejecutable. Abra el manual cuando necesite definiciones, permisos, cálculos o solución de problemas.")}</p><div className="hc-guide-list">{filteredTopics.map((item) => <article className="hc-guide" key={item.id}><h3>{text(item.title)}</h3><p>{text(item.quickTip)}</p><ol>{item.steps.map((step, index) => <li key={index}>{text(step.title)}</li>)}</ol><div className="hc-guide-actions"><button className="hc-link-button" onClick={() => selectTopic(item.id)}>{label("Open detailed manual", "Abrir manual detallado")}</button></div></article>)}</div></section>}

        {view === "troubleshooting" && <section><p className="hc-note"><span className="hc-count">{HELP_TROUBLESHOOTING.length}</span> {label("common situations with direct explanations and links to the governing workflow.", "situaciones comunes con explicación directa y vínculo al flujo correspondiente.")}</p><div className="hc-card-grid">{HELP_TROUBLESHOOTING.map((item, index) => <article className="hc-card" key={index}><h3>{text(item.title)}</h3><p>{text(item.body)}</p><button className="hc-link-button" onClick={() => selectTopic(item.topicId)}>{label("See complete instructions", "Ver instrucciones completas")}</button></article>)}</div></section>}

        {view === "releases" && <section><p className="hc-note">{label("This explains user-visible capabilities. It intentionally does not expose source code, credentials, security internals, or proprietary implementation details.", "Esto explica capacidades visibles. Intencionalmente no expone código fuente, credenciales, controles internos de seguridad ni detalles propietarios.")}</p><div className="hc-card-grid">{HELP_RELEASES.map((item, index) => <article className="hc-card" key={index}><h3>{text(item.title)}</h3><p>{text(item.body)}</p><button className="hc-link-button" onClick={() => selectTopic(item.topicId)}>{label("Read how it works", "Leer cómo funciona")}</button></article>)}</div></section>}
        <div className="hc-footer-note"><ShieldCheck size={13} style={{display:"inline",verticalAlign:"-2px",marginRight:5}}/><strong>{label("Documentation policy:", "Política de documentación:")}</strong> {label("Every future feature must update this Help Center in the same release.", "Cada función futura debe actualizar este Centro de ayuda en la misma versión.")}</div>
      </main>
    </div>
  );
}
