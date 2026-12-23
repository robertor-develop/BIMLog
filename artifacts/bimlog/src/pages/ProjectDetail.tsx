import { ProjectHome } from "@/components/layout/ProjectHome";
import { ProjectLocation } from "@/components/layout/ProjectLocation";
import { IntakeReturnBanner } from "@/components/layout/IntakeReturnBanner";
import { HelpReturnBanner } from "@/components/layout/HelpReturnBanner";
import React from "react";
import { Link, useRoute, useLocation } from "wouter";
import { useGetProject, useListMembers } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";
import { useConfig } from "@/lib/config-context";
import { useAuthStore } from "@/store/auth";
import { ProjectSidebar } from "@/components/layout/ProjectSidebar";
import { ChevronLeft, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ROLES, getRole, type RoleKey } from "@/lib/roles";
import { loadDeploymentModule } from "@/lib/deployment-module-recovery";
import { projectPageMembershipDenied, resolveProjectPageRole } from "@/lib/access-profile";

const namedProjectTab = (loader: () => Promise<object>, name: string) =>
  React.lazy(async () => ({ default: (await loadDeploymentModule(loader) as Record<string, React.ComponentType<any>>)[name] }));

const FilesTab = namedProjectTab(() => import("./project/FilesTab"), "FilesTab");
const RfisTab = namedProjectTab(() => import("./project/RfisTab"), "RfisTab");
const SubmittalsTab = namedProjectTab(() => import("./project/SubmittalsTab"), "SubmittalsTab");
const ActivityTab = namedProjectTab(() => import("./project/ActivityTab"), "ActivityTab");
const TeamTab = namedProjectTab(() => import("./project/TeamTab"), "TeamTab");
const ConventionBuilder = namedProjectTab(() => import("./project/ConventionBuilder"), "ConventionBuilder");
const NameGenerator = namedProjectTab(() => import("./project/NameGenerator"), "NameGenerator");
const AnalyticsTab = namedProjectTab(() => import("./project/AnalyticsTab"), "AnalyticsTab");
const IntegrationsTab = namedProjectTab(() => import("./project/IntegrationsTab"), "IntegrationsTab");
const ReportsTab = namedProjectTab(() => import("./project/ReportsTab"), "ReportsTab");
const DirectoryTab = namedProjectTab(() => import("./project/DirectoryTab"), "DirectoryTab");
const TransmittalsTab = namedProjectTab(() => import("./project/TransmittalsTab"), "TransmittalsTab");
const ChangeOrdersTab = namedProjectTab(() => import("./project/ChangeOrdersTab"), "ChangeOrdersTab");
const MeetingsTab = namedProjectTab(() => import("./project/MeetingsTab"), "MeetingsTab");
const ScheduleTab = namedProjectTab(() => import("./project/ScheduleTab"), "ScheduleTab");
const ClashReportsTab = namedProjectTab(() => import("./project/ClashReportsTab"), "ClashReportsTab");
const CoordinationHub = namedProjectTab(() => import("./project/CoordinationHub"), "CoordinationHub");
const CoordinatorCommandCenter = namedProjectTab(() => import("./project/CoordinatorCommandCenter"), "CoordinatorCommandCenter");

const PROJECT_TABS = new Set([
  "command-center",
  "coordination",
  "analytics",
  "files",
  "rfis",
  "submittals",
  "activity",
  "team",
  "generator",
  "convention",
  "reports",
  "integrations",
  "directory",
  "transmittals",
  "change-orders",
  "meetings",
  "schedule",
  "clash-reports",
]);

export function ProjectDetail() {
  const [, params] = useRoute("/projects/:id/:tab?");
  const projectId = params?.id ? parseInt(params.id) : 0;
  // Older project links use /dashboard for the analytics landing page.
  const tab = params?.tab === "dashboard" ? "analytics" : params?.tab || "home";
  const isKnownTab = tab === "home" || PROJECT_TABS.has(tab);

  const [, setLocation] = useLocation();
  const { lang, t } = useI18n();
  const tabLabels: Record<string, string> = {"analytics": t("project.tabs.analytics"), "coordination": t("project.tabs.coordination"), "files": t("project.tabs.files"), "rfis": t("project.tabs.rfis"), "submittals": t("project.tabs.submittals"), "activity": t("project.tabs.activity"), "team": t("project.tabs.team"), "generator": t("project.tabs.generator"), "convention": t("project.tabs.convention"), "reports": t("project.tabs.reports"), "integrations": t("project.tabs.integrations"), "directory": t("project.tabs.directory"), "transmittals": t("project.tabs.transmittals"), "meetings": t("project.tabs.meetings"), "schedule": t("project.tabs.schedule"), "command-center": t("project.tabs.commandCenter"), "change-orders": t("project.tabs.changeOrders"), "clash-reports": t("project.tabs.clashReports")};
  const { user } = useAuthStore();
  const { adminRoles, writeRoles } = useConfig();

  const {
    data: project,
    isLoading: projectLoading,
    isError: projectIsError,
    error: projectError,
    refetch: refetchProject,
  } = useGetProject(projectId);
  const {
    data: members,
    isLoading: membersLoading,
    isError: membersIsError,
    error: membersError,
    refetch: refetchMembers,
  } = useListMembers(projectId);

  const currentMember = members?.find(m => m.userId === user?.id);
  const elevatedUser = user as (typeof user & { isSuperAdmin?: boolean; is_super_admin?: boolean });
  const isSuperAdmin = elevatedUser?.isSuperAdmin === true || elevatedUser?.is_super_admin === true;
  const memberRole = resolveProjectPageRole(isSuperAdmin, currentMember?.role);
  const isAdmin = adminRoles.includes(memberRole);
  const canWrite = writeRoles.includes(memberRole);
  const canEditConvention = memberRole === "project_admin" || memberRole === "convention_manager";

  const adminMember = members?.find(m => m.role === "project_admin");
  const myRoleInfo = getRole(memberRole);
  const myRoleLabel = myRoleInfo ? (lang === "es" ? myRoleInfo.labelEs : myRoleInfo.label) : "";
  const myRoleDescription = myRoleInfo ? (lang === "es" ? myRoleInfo.descriptionEs : myRoleInfo.description) : "";

  if (projectLoading || membersLoading) {
    return (
      <div className="app-shell">
        <div className="sidebar" />
        <div className="main-area">
          <div
            className="page-content"
            role="status"
            aria-live="polite"
            aria-busy="true"
            aria-label={lang === "es" ? "Verificando acceso al proyecto" : "Verifying project access"}
          >
            <div className="skeleton" style={{ height: 20, width: 200, marginBottom: 12 }} />
            <div className="skeleton" style={{ height: 40, width: 320 }} />
            <span className="sr-only">{lang === "es" ? "Verificando acceso al proyecto…" : "Verifying project access…"}</span>
          </div>
        </div>
      </div>
    );
  }

  const loadError = projectError ?? membersError;
  const loadStatus = typeof loadError === "object" && loadError !== null && "status" in loadError
    ? Number((loadError as { status?: number }).status)
    : undefined;
  const membershipDenied = projectPageMembershipDenied(Boolean(project), Boolean(members), Boolean(currentMember), isSuperAdmin);
  if (projectIsError || membersIsError || !project || membershipDenied) {
    const denied = loadStatus === 403 || membershipDenied;
    const missing = loadStatus === 404 || (!project && !projectIsError);
    const heading = denied
      ? (lang === "es" ? "Acceso al proyecto denegado" : "Project access denied")
      : missing
        ? (lang === "es" ? "Proyecto no encontrado" : "Project not found")
        : (lang === "es" ? "No se pudo cargar el proyecto" : "Project could not be loaded");
    const detail = denied
      ? (lang === "es" ? "Tu cuenta no tiene una membresía autorizada para este proyecto." : "Your account does not have an authorized membership for this project.")
      : missing
        ? (lang === "es" ? "El proyecto no existe o ya no está disponible." : "The project does not exist or is no longer available.")
        : (lang === "es" ? "La solicitud falló. Puedes volver a intentarlo sin perder tu ubicación." : "The request failed. You can retry without losing your location.");
    return (
      <div className="app-shell">
        <div className="main-area">
          <div className="page-content" style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}>
            <div
              role={denied ? "alert" : "status"}
              aria-live={denied ? "assertive" : "polite"}
              aria-labelledby="project-load-state-title"
              style={{ textAlign: "center", maxWidth: 520 }}
            >
              <h1 id="project-load-state-title" tabIndex={-1} style={{ fontSize: 20, marginBottom: 8 }}>{heading}</h1>
              <p style={{ color: "hsl(var(--muted-foreground))", marginBottom: 16 }}>{detail}</p>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
                {!denied && !missing && (
                  <Button type="button" size="sm" onClick={() => { void refetchProject(); void refetchMembers(); }}>
                    {lang === "es" ? "Reintentar" : "Retry"}
                  </Button>
                )}
                <Link href="/dashboard"><Button type="button" variant="outline" size="sm">{lang === "es" ? "Volver a la sede" : "Back to Dashboard"}</Button></Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <ProjectSidebar
        projectId={projectId}
        projectCode={project.code}
        projectName={project.name}
        projectDesc={project.description ?? undefined}
        activeTab={tab}
        isAdmin={isAdmin}
        memberRole={memberRole}
      />

      <div className="main-area">
        <div className="project-context-bar">
          <ProjectLocation projectId={projectId} projectName={project.name} location={tab === "home" ? (lang === "es" ? "Inicio del proyecto" : "Project home") : tabLabels[tab] || (lang === "es" ? "Destino no disponible" : "Unavailable destination")} />

          <div className="project-context-actions">
            <span
              className="context-chip context-chip-mono"
              title={lang === "es" ? "Código del proyecto (usado en la nomenclatura de archivos)" : "Project Code (used in file naming)"}
            >
              <span className="context-chip-label">{lang === "es" ? "CÓDIGO" : "CODE"}</span>
              {project.code}
            </span>

            {myRoleInfo && (
              <span
                className="context-chip"
                title={myRoleDescription}
              >
                <Shield style={{ width: 12, height: 12 }} />
                {myRoleLabel}
              </span>
            )}

            {adminMember && (
              <details className="context-chip context-chip-wide" style={{ position: "relative" }}>
                <summary style={{ cursor: "pointer", fontWeight: 700 }}>
                  {lang === "es" ? "Administrador del proyecto" : "Project administrator"}
                </summary>
                <div style={{ position: "absolute", top: "calc(100% + 7px)", right: 0, zIndex: 30, minWidth: 250, maxWidth: "min(360px, calc(100vw - 24px))", padding: 12, border: "1px solid hsl(var(--border))", borderRadius: 9, background: "hsl(var(--card))", boxShadow: "0 12px 32px rgba(15,23,42,.16)", display: "grid", gap: 4 }}>
                  <span className="context-chip-strong">{adminMember.userFullName}</span>
                  {adminMember.userCompanyName && <span className="context-chip-muted">{adminMember.userCompanyName}</span>}
                  {adminMember.userEmail && <a href={`mailto:${adminMember.userEmail}`} className="context-chip-link">{adminMember.userEmail}</a>}
                </div>
              </details>
            )}
          </div>
        </div>

        {/* Tab content */}
        <div className="page-content">
          <IntakeReturnBanner projectId={projectId} />
          <HelpReturnBanner projectId={projectId} />
          <React.Suspense
            fallback={(
              <div className="route-loading" role="status" aria-live="polite">
                {lang === "es" ? "Cargando espacio de trabajo…" : "Loading workspace…"}
              </div>
            )}
          >
          {tab === "home" && <ProjectHome projectId={projectId} projectName={project.name} projectCode={project.code} />}
          {!isKnownTab && (
            <section
              role="alert"
              aria-labelledby="project-tab-not-found-title"
              style={{ display: "flex", minHeight: 240, alignItems: "center", justifyContent: "center", textAlign: "center" }}
            >
              <div>
                <h1 id="project-tab-not-found-title" style={{ marginBottom: 8 }}>
                  {t("notFound.title")}
                </h1>
                <p style={{ color: "hsl(var(--muted-foreground))", marginBottom: 16 }}>
                  {t("notFound.message")}
                </p>
                <Link href={`/projects/${projectId}`}>
                  <Button variant="outline" size="sm">{t("notFound.backHome")}</Button>
                </Link>
              </div>
            </section>
          )}
          {tab === "command-center" && <CoordinatorCommandCenter projectId={projectId} />}
          {tab === "coordination"   && <CoordinationHub  projectId={projectId} canWrite={canWrite} currentUserRole={memberRole} members={members ?? []} />}
          {tab === "analytics"      && <AnalyticsTab     projectId={projectId} />}
          {tab === "files"          && <FilesTab          projectId={projectId} canWrite={canWrite} />}
          {tab === "rfis"           && <RfisTab           projectId={projectId} canWrite={canWrite} />}
          {tab === "submittals"     && <SubmittalsTab     projectId={projectId} canWrite={canWrite} isAdmin={isAdmin} />}
          {tab === "activity"       && <ActivityTab       projectId={projectId} />}
          {tab === "team"           && <TeamTab           projectId={projectId} isAdmin={isAdmin} />}
          {tab === "generator"      && <NameGenerator     projectId={projectId} onGoToConvention={() => setLocation(`/projects/${projectId}/convention`)} />}
          {tab === "convention"     && (
            <ConventionBuilderErrorBoundary>
              <ConventionBuilder projectId={projectId} isAdmin={canEditConvention} currentUserRole={memberRole as RoleKey} />
            </ConventionBuilderErrorBoundary>
          )}
          {tab === "reports"        && <ReportsTab        projectId={projectId} isAdmin={isAdmin} />}
          {tab === "integrations"   && <IntegrationsTab   projectId={projectId} canWrite={canWrite} />}
          {tab === "directory"      && <DirectoryTab      projectId={projectId} canWrite={canWrite} />}
          {tab === "transmittals"   && <TransmittalsTab   projectId={projectId} canWrite={canWrite} />}
          {tab === "change-orders" && (memberRole === "sub_trade"
            ? <p role="status">{lang === "es" ? "Se requiere acceso comercial para ver las órdenes de cambio." : "Commercial access is required to view change orders."}</p>
            : <ChangeOrdersTab projectId={projectId} canWrite={canWrite} isAdmin={isAdmin} />)}
          {tab === "meetings"       && <MeetingsTab       projectId={projectId} canWrite={canWrite} />}
          {tab === "schedule"       && <ScheduleTab       projectId={projectId} canWrite={canWrite} />}
          {tab === "clash-reports"  && <ClashReportsTab    projectId={projectId} canWrite={canWrite} />}
          </React.Suspense>
        </div>
      </div>
    </div>
  );
}

class ConventionBuilderErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() { return { hasError: true }; }
  componentDidCatch() { setTimeout(() => this.setState({ hasError: false }), 100); }
  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}
