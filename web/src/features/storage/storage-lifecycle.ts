export type StorageLifecycleConfirmationAction = "toggle" | "remove";

export type StorageLifecycleTarget = "enable" | "disable" | "remove";

export function lifecycleTarget(
  action: StorageLifecycleConfirmationAction,
  item: { readonly enabled: boolean },
): StorageLifecycleTarget {
  if (action === "remove") return "remove";
  return item.enabled ? "disable" : "enable";
}

export const LIFECYCLE_LABELS = {
  enable: "启用",
  disable: "停用",
  remove: "移除",
} as const;

export function lifecycleFailureMessage(
  target: StorageLifecycleTarget,
  code: string,
): string {
  const label = LIFECYCLE_LABELS[target];
  switch (code) {
    case "storage_disable_referenced":
      return "未停用：仍有启用的库引用此存储。请先改绑或停用对应库，再重新确认。";
    case "configuration_object_referenced":
      return "未移除：仍有库引用此存储。请先解除全部引用，再重新确认。";
    case "storage_not_found":
      return `${label}未完成：清单中已没有该存储，请查看更新后的清单。`;
    case "forbidden":
      return `未${label}：当前账号没有管理并激活存储配置的权限。`;
    case "configuration_unavailable":
      return `未${label}：当前配置不可用。请在系统设置中检查后再操作。`;
    case "storage_validation_failed":
      return `未${label}：配置校验未通过。请修正当前配置后再操作。`;
    case "storage_persistence_failed":
      return `${label}未完成：配置写入失败，本次未生效。请检查配置存储状态。`;
    case "storage_runtime_failed":
      return `未${label}：运行配置无法切换。请检查系统设置后再操作。`;
    case "configuration_version_conflict":
    case "storage_enable_stale":
    case "storage_disable_stale":
    case "storage_remove_stale":
      return `${label}未完成：生效配置已变化，本次未生效。请核对更新后的清单再操作。`;
    default:
      return `未${label}：命令未生效。请从清单重新打开确认。`;
  }
}
