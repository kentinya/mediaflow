export const RUN_EFFECT_CERTAINTY_LABELS: Readonly<Record<string, string>> = {
  none: "无存储变更",
  verified_complete: "已验证完成",
  attempted_unverified: "已尝试,未验证",
  unknown: "未知",
};

/** Business names for the recorded executor steps; unknown tokens stay exact. */
const STORAGE_STEP_LABELS: Readonly<Record<string, string>> = {
  CREATE_DIRECTORY: "创建目录",
  MOVE: "移动",
  COPY: "复制",
  HARD_LINK: "硬链接",
  SOFT_LINK: "软链接",
  DELETE: "删除",
  copy_written: "写入副本",
  destination_verified: "核对目标",
  source_deletion: "删除来源",
};

export function storageStepName(step: string): string | undefined {
  return (
    STORAGE_STEP_LABELS[step] ??
    STORAGE_STEP_LABELS[step.toUpperCase()] ??
    STORAGE_STEP_LABELS[step.toLowerCase()]
  );
}

export function storageStepLabel(step: string): string {
  const label = storageStepName(step);
  return label === undefined ? step : `${label}（${step}）`;
}
