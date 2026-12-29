import {
  libreDmmFallbackId,
  libreDmmProviderId,
  metadataCatalogLabel,
  metadataProviderLabel,
  multiCatalogProviderId,
} from "../../entities/shared/metadata-catalogs";
import {
  RuleFormSection,
  policyFormFields,
  textOf,
  type PolicyFormProps,
} from "./rules-policy-form-fields";

export function MetadataPolicyFields(props: PolicyFormProps) {
  const { authority, values } = props;
  const { text, number, select, enableSwitch, enabledHint, requiredHint } =
    policyFormFields(props);
  const isLibreDmmOnly = values.providerId === libreDmmProviderId;
  const usesJavinfoBackup = values.providerId === libreDmmFallbackId;
  const catalog = metadataCatalogLabel(values.providerId);
  const providerLabels = Object.fromEntries(
    authority.providers.map(({ providerId }) => [
      providerId,
      metadataProviderLabel(providerId),
    ]),
  );
  const providerHint = usesJavinfoBackup
    ? "LibreDMM 明确查无结果才调用 javinfo；补查可能计费。"
    : isLibreDmmOnly
      ? "按完整番号查部署指定的 LibreDMM 站点，不调用 javinfo。"
      : values.providerId === multiCatalogProviderId
        ? "普通番号查 FANZA、JavBus、JavDB；FC2 查 JavDB、Javarch。每个番号合并查询，成功可能计费。"
        : catalog
          ? `仅按番号查询 ${catalog}。选择「仅电影」；成功查询可能消耗账户余额。`
          : "凭据由部署环境配置。";
  const readiness = authority.providers.find(
    (item) => item.providerId === textOf(values.providerId),
  );
  const readinessState =
    readiness && readiness.readiness.length > 0 ? (
      <div
        className="mf-rules-secret-readiness mf-rules-field-full"
        key="secretReadiness"
        role="status"
      >
        <span>Provider 凭据状态</span>
        <ul>
          {readiness.readiness.map((entry) => (
            <li key={entry.field}>
              <code>{entry.field}</code>
              <span
                className={
                  entry.state === "SET" ? "mf-rule-enabled" : "mf-rule-disabled"
                }
              >
                {entry.state === "SET" ? "已配置" : "未配置"}
              </span>
            </li>
          ))}
        </ul>
        {readiness.readiness.some((entry) => entry.state === "UNSET") ? (
          <small>在线测试需要在部署环境中配置凭据。</small>
        ) : null}
      </div>
    ) : null;
  return (
    <>
      <RuleFormSection
        key="basic"
        title="基本信息"
        step={1}
        action={enableSwitch()}
      >
        {text("name", requiredHint("name"), true)}
        {text("id", requiredHint("id"), true)}
        {enabledHint}
      </RuleFormSection>
      <RuleFormSection key="provider" title="元数据服务与查询类型" step={2}>
        {select(
          "providerId",
          authority.providers.map((item) => item.providerId),
          providerLabels,
          providerHint,
          true,
        )}
        {select("mediaQueryType", authority.enums.mediaQueryTypes, {
          movie: "仅电影",
          tv: "仅电视剧",
          auto: "自动",
          none: "不查询",
        })}
        {readinessState}
      </RuleFormSection>
      {!isLibreDmmOnly && (
        <RuleFormSection
          key="locale"
          title={usesJavinfoBackup ? "补查语言" : "语言与地区"}
          step={3}
        >
          {text(
            "language",
            usesJavinfoBackup
              ? "仅用于 javinfo 补查：ja 优先日文，en 优先英文。"
              : "例如 zh-CN",
          )}
          {!usesJavinfoBackup && text("region", "例如 CN")}
        </RuleFormSection>
      )}
      <RuleFormSection
        key="matching"
        title="候选接受与匹配"
        step={isLibreDmmOnly ? 3 : 4}
      >
        {number("automaticThreshold", 0, 100, "达到该分数自动接受")}
        {number("confirmationThreshold", 0, 100, "低于该分数直接拒绝")}
        {number(
          "minimumScoreGap",
          0,
          100,
          "第一与第二候选的最小分差,单位为分数",
        )}
      </RuleFormSection>
      <RuleFormSection
        key="limits"
        title="请求限制"
        step={isLibreDmmOnly ? 4 : 5}
      >
        {number("timeout", 1, 120, "单次 Provider 请求超时,单位为秒")}
        {number("retryCount", 0, 10, "单次请求的最大重试次数")}
        {number("maxSearchPages", 1, 10, "最大搜索页数")}
        {number("maxCandidates", 1, 100, "返回的候选上限")}
        {number(
          "maxProviderRequests",
          1,
          100,
          "单次查询的最大 Provider 请求数",
        )}
        {number("maxCandidateEnrichments", 0, 100, "最大候选补全数")}
      </RuleFormSection>
    </>
  );
}
