import { useQuery } from "@tanstack/react-query";
import { fetchAutomationFormAuthority } from "../../../shared/api/automation-api";
import { readOpeningCard } from "../../../shared/ui/card-opening-read";

export function useAutomationCopyAuthority(token: string | null) {
  const copyAuthorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority", token],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationFormAuthority(token, read),
        signal,
      ),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const copyAuthorityResult = copyAuthorityQuery.data;
  const copyAuthority =
    copyAuthorityResult !== undefined && copyAuthorityResult.ok
      ? copyAuthorityResult.model
      : null;
  const copyAuthorityFailed =
    copyAuthorityResult !== undefined && !copyAuthorityResult.ok;
  const copyActionAvailable =
    copyAuthority !== null && copyAuthority.actions.copy;

  return {
    available: copyActionAvailable,
    unavailableReason:
      copyAuthorityFailed || copyAuthorityQuery.isError
        ? "复制暂不可用：无法读取当前配置授权；请刷新后重试。"
        : copyAuthority !== null && !copyAuthority.actions.copy
          ? "复制暂不可用：当前身份没有配置管理或配置激活权限。"
          : null,
  };
}
