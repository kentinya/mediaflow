const FAILURE_COPY: Readonly<Record<string, string>> = {
  analysis_interrupted: "安全分析中断",
  execution_outcome_unknown: "执行结果尚未确认",
  storage_permission_denied: "目标存储拒绝操作",
  unsupported_capability: "存储不支持所需操作",
  denied_capability: "当前策略未允许所需操作",
  destination_collision: "目标文件已存在",
  destination_changed:
    "执行前发现目标文件已存在，且未获覆盖授权。本文件未执行整理",
  attachment_collision: "关联附件目标已存在",
  invalid_destination: "目标路径无效",
  storage_failure: "存储操作未完成",
  provider_failure: "元数据服务未完成查询",
  uncertain_effect: "存储变更结果尚未确认",
  partial_effect: "部分存储操作已完成",
  unattended_authority: "自动执行授权未满足",
  unstable_source: "来源文件仍在变化",
  source_changed: "已核查的来源已被替换",
  source_unavailable: "来源文件未通过校验",
  source_missing: "已核查的来源已不存在",
  source_unverified: "无法证明来源仍是原来源",
  source_already_organizing: "该文件已属于未结束的整理工作",
  recognition_failure: "未能完成媒体识别",
  metadata_failure: "未能确认媒体元数据",
  naming_failure: "未能生成安全的目标名称",
  classification_failure: "未能确定安全的目标位置",
  workflow_failure: "整理流程未完成",
  result_persistence: "整理结果写入失败",
};

/** Bounded Chinese reason for one persisted failure category. */
export function taskFailureReason(
  category: string | null | undefined,
): string | null {
  if (category === null || category === undefined || category === "") {
    return null;
  }
  return FAILURE_COPY[category] ?? null;
}
