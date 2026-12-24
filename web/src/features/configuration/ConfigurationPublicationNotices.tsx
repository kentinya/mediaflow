import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  reconciledActiveText,
  type ApplyReconciliation,
  type BusyState,
  type Notice,
} from "./use-configuration-publication";

export function ConfigurationPublicationNotices({
  awaitingVerification,
  busy,
  verifyConfigurationState,
  displayedNotice,
  reconciliation,
  readNotice,
}: {
  readonly awaitingVerification: boolean;
  readonly busy: BusyState | null;
  readonly verifyConfigurationState: () => Promise<void>;
  readonly displayedNotice: Notice | null;
  readonly reconciliation: ApplyReconciliation | null;
  readonly readNotice: string | null;
}) {
  return (
    <>
      {awaitingVerification && (
        <StatusBanner variant="error" title="操作结果待核实">
          <p>正在确认上次更改是否已保存。确认后才能再次保存。</p>
          <div className="mf-actions">
            <Button
              variant="secondary"
              type="button"
              disabled={busy !== null}
              onClick={() => void verifyConfigurationState()}
            >
              {busy?.kind === "verify" ? "核实中…" : "核实当前状态"}
            </Button>
          </div>
        </StatusBanner>
      )}
      {displayedNotice !== null && (
        <StatusBanner
          variant={displayedNotice.tone}
          title={displayedNotice.title}
        >
          <p>{displayedNotice.text}</p>
        </StatusBanner>
      )}
      {reconciliation !== null && (
        <StatusBanner
          variant={
            reconciliation.state === "COMMITTED"
              ? "success"
              : reconciliation.state === "UNRESOLVED"
                ? "warning"
                : "info"
          }
          title="本次应用结果"
        >
          <p>
            {reconciliation.state === "COMMITTED"
              ? "已通过同一请求身份的持久证据确认：本次发布是当前生效值。"
              : reconciliation.state === "SUPERSEDED"
                ? "已确认本次请求曾发布，但之后有新的生效值替代了它。"
                : reconciliation.state === "PUBLISHED"
                  ? "已确认本次请求曾发布。"
                  : reconciliation.state === "NOT_COMMITTED"
                    ? "已确认本次请求没有发布；当前生效值保持原样。"
                    : "尚不能证明本次请求的持久结果；系统不会重新发布。"}
          </p>
          <p>
            本次请求身份
            {reconciliation.committedRevisionId !== null
              ? ` 发布的配置为 ${reconciliation.committedRevisionId}`
              : " 没有已知的已发布修订"}
            ；{reconciledActiveText(reconciliation)}
            。表单已按核实结果更新。
          </p>
          {reconciliation.nextAction !== null && (
            <p>{reconciliation.nextAction}</p>
          )}
        </StatusBanner>
      )}
      {readNotice !== null && (
        <StatusBanner variant="warning" title="读取提示">
          <p>{readNotice}</p>
        </StatusBanner>
      )}
    </>
  );
}
