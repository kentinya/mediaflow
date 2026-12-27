import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  Link,
  useBlocker,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { fetchAuthenticatedPrincipal } from "../../shared/api/principal-api";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import {
  readSettingsReturnContext,
  settingsReturnDestination,
} from "../../shared/navigation/settings-return";
import { Button } from "../../shared/ui/Button";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  useWorkspaceSwitchIntent,
  useWorkspaceSwitchWait,
} from "../../shared/ui/use-workspace-tab-switch";
import { WorkspaceTabWait } from "../../shared/ui/workspace-tab-wait";
import { WorkspaceReloadContext } from "../../shared/ui/workspace-reload";
import { AppearancePanel } from "../appearance/AppearancePanel";
import { AutomationSettingsPanel } from "../operations/automation/AutomationSettingsPanel";
import { ApiTokensPanel } from "./ApiTokensPanel";
import {
  ConfigurationImportPanel,
  ConfigurationReplacementPanel,
} from "./ConfigurationImportPanel";
import {
  ConfigurationPackageInspector,
  useConfigurationPackage,
} from "./ConfigurationPackageInspector";
import { ConfigurationPublicationNotices } from "./ConfigurationPublicationNotices";
import { readStatusModel } from "./configuration-revision-view";
import { writeRetainedSettingsSession } from "./configuration-draft-session";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel";
import {
  apiTokensOptions,
  configurationStatusOptions,
  engineSettingsOptions,
} from "./settings-queries";
import {
  useConfigurationImport,
  useConfigurationImportDraft,
} from "./use-configuration-import";
import { useConfigurationPublication } from "./use-configuration-publication";
import { useConfigurationRevision } from "./use-configuration-revision";
import { useConfigurationVerification } from "./use-configuration-verification";
import { useSettingsGroupEditor } from "./use-settings-group-editor";
export {
  configurationMutationFailure,
  type ConfigurationMutationFailureView,
} from "./configuration-mutation-failure";

import "./settings-page.css";
import "./settings-navigation.css";

/** The unsaved/in-flight decision shown before abandoning edits. */
function SettingsDecisionDialog({
  title,
  description,
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { layerRef } = useModalLayer({
    onEscape: onCancel,
    escapeDisabled: () => busy,
    fallbackFocusId: "settings-decision-continue",
  });
  return (
    <ModalCardShell
      layerRef={layerRef}
      closing={false}
      busy={busy}
      title={title}
      titleId="settings-decision-title"
      description={description}
      closeLabel="关闭未保存修改提示"
      closeDisabled={busy}
      onRequestClose={onCancel}
      size="detail"
      footer={
        <div className="mf-actions">
          <Button
            type="button"
            variant="secondary"
            id="settings-decision-continue"
            onClick={onCancel}
            disabled={busy}
          >
            继续编辑
          </Button>
          <Button type="button" onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <p>未保存的输入不会写入配置；已保存或已激活的状态保持不变。</p>
    </ModalCardShell>
  );
}

const SETTINGS_SECTIONS = [
  { id: "runtime", label: "运行设置" },
  { id: "general", label: "常规设置" },
  { id: "appearance", label: "外观设置" },
  { id: "tokens", label: "API 令牌" },
  { id: "tools", label: "配置工具" },
] as const;
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

export function ConfigurationPage() {
  const token = useAuthToken();
  const reloadPresentation = useContext(WorkspaceReloadContext);
  const [reloadSettled, setReloadSettled] = useState(false);
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const returnContext = readSettingsReturnContext(search);
  const navigate = useNavigate();
  const query = useQuery(configurationStatusOptions(token));
  const canReadSections = token !== null && query.isSuccess;
  const engineQuery = useQuery({
    ...engineSettingsOptions(token),
    enabled: canReadSections,
  });
  const tokensQuery = useQuery(apiTokensOptions(canReadSections));
  const {
    pending: pendingSection,
    requestTarget: requestSection,
    cancel: cancelSectionSwitch,
    isCurrentLocation,
  } = useWorkspaceSwitchIntent<SettingsSection>(token !== null);
  const showStatusWait = useReadReveal(
    query.data === undefined && !query.isError,
  );
  const authGeneration = useAuthGeneration();
  const principalQuery = useQuery({
    queryKey: ["authenticated-principal", authGeneration],
    queryFn: token === null ? skipToken : () => fetchAuthenticatedPrincipal(),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
  const principalId = principalQuery.data?.principalId ?? null;
  const data = query.data;
  const model = useMemo(() => readStatusModel(data), [data]);
  const publication = useConfigurationPublication();
  const revision = useConfigurationRevision({
    token,
    model,
    principalId,
    authGeneration,
    publication,
  });
  const { selectedView, selectedSequence, revisionReading, unsavedAnywhere } =
    revision;
  const { busy, busyRef, awaitingVerification, readNotice } = publication;

  const showManage = model.canManage;
  // The appearance section only needs a confirmed Web session: it is its own
  // browser-local surface and never depends on the configuration-status read,
  // an Active snapshot or configuration permission. The default section still
  // follows the business read once it arrives.
  const requestedSection = SETTINGS_SECTIONS.find(
    ({ id }) => id === search["panel"],
  )?.id;
  const section =
    requestedSection ??
    (data === undefined
      ? "runtime"
      : model.activeHealthy
        ? "runtime"
        : "tools");

  function sectionNeedsRead(target: SettingsSection) {
    if (target === "appearance" || query.isError) return false;
    if (query.isPending) return true;
    if (target === "runtime") return engineQuery.isPending;
    if (target === "tokens") return tokensQuery.isPending;
    return revisionReading;
  }
  const reloading =
    reloadPresentation !== null && token !== null && !reloadSettled;
  const reloadPending = reloading && sectionNeedsRead(section);
  if (reloading && !reloadPending) setReloadSettled(true);
  const showReloadWait = useWorkspaceSwitchWait(
    reloadPending ? "configuration" : null,
  );

  const switchSection = useCallback(
    (target: SettingsSection) =>
      navigate({
        to: "/configuration",
        search: (previous) => ({ ...previous, panel: target }),
        replace: true,
        // The mounted sections keep their form input across a tab change.
        ignoreBlocker: true,
      }),
    [navigate],
  );
  const sectionReadPending =
    pendingSection !== null && sectionNeedsRead(pendingSection);
  const showSectionWait = useWorkspaceSwitchWait(
    sectionReadPending ? pendingSection : null,
  );
  useEffect(() => {
    if (pendingSection === null || sectionReadPending || !isCurrentLocation())
      return;
    void switchSection(pendingSection);
  }, [pendingSection, sectionReadPending, isCurrentLocation, switchSection]);

  // Leaving with unsaved input or an in-flight command is one explicit
  // decision. The route blocker covers in-app links and browser Back; the
  // beforeunload handler covers closing/reloading the tab.
  useEffect(() => {
    if (!unsavedAnywhere && busy === null) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [busy, unsavedAnywhere]);

  const bypassBlockerRef = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () =>
      !bypassBlockerRef.current &&
      (busyRef.current !== null || unsavedAnywhere),
    withResolver: true,
  });
  const closeDecision = () => {
    if (busyRef.current !== null) return;
    if (blocker.status === "blocked") blocker.reset();
  };

  const proceedLeave = () => {
    if (blocker.status !== "blocked" || busyRef.current !== null) return;
    if (principalId !== null) {
      writeRetainedSettingsSession(principalId, null);
    }
    bypassBlockerRef.current = true;
    blocker.proceed();
  };

  const editor = useSettingsGroupEditor({
    token,
    principalId,
    model,
    query,
    revision,
    publication,
  });
  const importDraft = useConfigurationImportDraft(model, query);
  const importCommands = useConfigurationImport({
    token,
    principalId,
    model,
    query,
    revision,
    draft: importDraft,
    publication,
  });
  const { verifyConfigurationState, displayedNotice, reconciliation } =
    useConfigurationVerification({
      token,
      principalId,
      model,
      query,
      revision,
      draft: importDraft,
      publication,
    });
  const packageControls = useConfigurationPackage(token, revision, publication);

  // Appearance is browser-local, but it is still an authenticated operator
  // surface: without a confirmed session (including a rejected 401) the shared
  // authentication boundary owns the page and no section chrome is shown.
  if (token === null) {
    return (
      <div className="mf-page mf-settings-page">
        <AuthorizedReadBoundary query={query} unavailableTitle="配置状态不可用">
          {() => null}
        </AuthorizedReadBoundary>
      </div>
    );
  }

  const showJsonImportRecovery =
    section === "tools" &&
    importDraft.importMode === "json" &&
    importDraft.jsonImportNeedsReview &&
    !awaitingVerification &&
    showManage &&
    model.canActivate;
  const configurationImport = (
    <ConfigurationImportPanel
      draft={importDraft}
      canImport={showManage && model.canActivate}
      activeHealthy={model.activeHealthy}
      statusFailed={query.isError}
      awaitingVerification={awaitingVerification}
      busy={busy}
      applyConfigurationImport={importCommands.applyConfigurationImport}
    />
  );

  return (
    <div
      className="mf-page mf-settings-page"
      data-page-reload={
        reloadPresentation === "page" && reloadPending
          ? showReloadWait
            ? "waiting"
            : "pending"
          : undefined
      }
    >
      <PageHeader
        className="mf-settings-page-header"
        title="系统设置"
        headingLevel={1}
        description="管理系统运行参数、界面外观和 API 访问。"
        actions={
          returnContext === null ? undefined : (
            <Link
              className="mf-button mf-button-secondary"
              to={settingsReturnDestination(returnContext).to}
              search={settingsReturnDestination(returnContext).search}
            >
              返回上一页
            </Link>
          )
        }
      />
      <ScrollRegion
        className="mf-run-tabs mf-view-tabs mf-settings-sections"
        axis="x"
        role="navigation"
        label="设置分区"
      >
        {SETTINGS_SECTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="mf-workspace-tab-target"
            aria-current={section === id ? "page" : undefined}
            aria-controls={`settings-section-${id}`}
            data-tab-requested={pendingSection === id || undefined}
            onClick={() => {
              if (section === id) {
                cancelSectionSwitch();
                return;
              }
              if (pendingSection === id) return;
              if (token !== null && sectionNeedsRead(id)) {
                requestSection(id);
                return;
              }
              cancelSectionSwitch();
              void switchSection(id);
            }}
          >
            {label}
          </button>
        ))}
      </ScrollRegion>
      <div
        id="settings-section-appearance"
        className="mf-settings-tab-content"
        hidden={section !== "appearance"}
      >
        {section === "appearance" && showSectionWait && <WorkspaceTabWait />}
        <AppearancePanel />
      </div>
      <div
        className="mf-settings-tab-content"
        hidden={section === "appearance"}
      >
        {section !== "appearance" &&
          (reloadPending
            ? reloadPresentation === "tab" && showReloadWait
            : showSectionWait) && <WorkspaceTabWait />}
        <AuthorizedReadBoundary
          query={query}
          unavailableTitle="配置状态不可用"
          renderUnavailable={
            showJsonImportRecovery ? () => configurationImport : undefined
          }
        >
          {({ isPending }) => {
            if (reloadPending) return null;
            if (isPending || !data)
              return showStatusWait ? (
                <StatusBanner variant="info" title="正在读取配置状态">
                  <p>读取后端权威配置状态，不会写入配置或启动工作。</p>
                </StatusBanner>
              ) : null;
            return (
              <>
                <ConfigurationPublicationNotices
                  awaitingVerification={awaitingVerification}
                  busy={busy}
                  verifyConfigurationState={verifyConfigurationState}
                  displayedNotice={displayedNotice}
                  reconciliation={reconciliation}
                  readNotice={readNotice}
                />
                {model.setupRequired && (
                  <section aria-label="配置状态摘要">
                    <StatusBanner variant="info" title="默认配置未发布">
                      <p>请管理员检查 API 启动日志，修正问题后重启服务。</p>
                    </StatusBanner>
                  </section>
                )}
                {model.activeUnavailable && (
                  <ConfigurationReplacementPanel
                    busy={busy}
                    showManage={showManage}
                    awaitingVerification={awaitingVerification}
                    commands={importCommands}
                  />
                )}
                <div
                  id="settings-section-runtime"
                  hidden={section !== "runtime"}
                >
                  <AutomationSettingsPanel query={engineQuery} />
                </div>
                <div id="settings-section-tokens" hidden={section !== "tokens"}>
                  <ApiTokensPanel
                    active={section === "tokens"}
                    query={tokensQuery}
                  />
                </div>
                <SettingsGeneralPanel
                  active={section === "general"}
                  editor={editor}
                  revision={revision}
                  showManage={showManage}
                  busy={busy}
                />
                <div
                  className="mf-settings-tools"
                  id="settings-section-tools"
                  hidden={section !== "tools"}
                >
                  {selectedView !== null && (
                    <ConfigurationPackageInspector
                      selectedView={selectedView}
                      selectedSequence={selectedSequence}
                      busy={busy}
                      controls={packageControls}
                    />
                  )}
                  {(model.activeHealthy || showJsonImportRecovery) &&
                    configurationImport}
                </div>
              </>
            );
          }}
        </AuthorizedReadBoundary>
      </div>
      {blocker.status === "blocked" && (
        <SettingsDecisionDialog
          title={busy !== null ? "操作正在进行" : "有未保存修改"}
          description={
            busy !== null
              ? "应用或初始化仍在进行；完成前不能离开，以避免重复提交或结果未知。"
              : "当前修改尚未应用。离开会丢弃这些输入，已发布的生效配置保持不变。"
          }
          confirmLabel={busy !== null ? "请等待完成" : "放弃修改并离开"}
          busy={busy !== null}
          onConfirm={proceedLeave}
          onCancel={closeDecision}
        />
      )}
    </div>
  );
}
