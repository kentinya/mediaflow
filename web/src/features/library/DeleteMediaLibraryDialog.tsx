import { Link, useNavigate } from "@tanstack/react-router";
import type { MediaLibraryRemovalPreviewModel } from "../../entities/library/media-library";
import { Icon } from "../../shared/ui/Icons";
import { rememberRulesDirectCard } from "../rules/rules-card-session";
import { LibraryRemovalDialog } from "./LibraryRemovalDialog";

/**
 * The MediaLibrary-worded safety note: removal only drops the MediaFlow
 * configuration entry.  No physical media file or folder in Storage is ever
 * deleted by removing a MediaLibrary.
 */
const MEDIA_SAFETY_NOTE =
  "只会移除 MediaFlow 中的媒体库配置。不会删除 Storage 中的任何媒体文件或文件夹。";

/**
 * The explicit MediaLibrary removal confirmation, bound to the selected library
 * and the exact previewed Active revision.  It names the library, Storage and
 * relative root, reports managed-configuration references that block removal,
 * and makes unmistakable that only the MediaFlow configuration is removed while
 * every physical media file in Storage is preserved.
 */
export function DeleteMediaLibraryDialog({
  preview,
  loading,
  error,
  mismatched,
  removing,
  onCancel,
  onConfirm,
  onRefreshPreview,
}: {
  readonly preview: MediaLibraryRemovalPreviewModel | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly mismatched: boolean;
  readonly removing: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRefreshPreview: () => void;
}) {
  const navigate = useNavigate();
  const referenced = (preview?.references.total ?? 0) > 0;
  const disabledLibrary = preview !== null && !preview.mediaLibrary.enabled;
  const blocked =
    loading || preview === null || referenced || mismatched || disabledLibrary;
  const libraryName = preview?.mediaLibrary.name ?? "";
  return (
    <LibraryRemovalDialog
      title="移除媒体库"
      onClose={onCancel}
      busy={removing}
      footer={
        <>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onCancel}
            disabled={removing}
          >
            取消
          </button>
          <button
            type="button"
            className="mf-button mf-button-danger"
            onClick={onConfirm}
            disabled={blocked || removing}
            aria-busy={removing}
          >
            {removing ? "移除中…" : "移除媒体库"}
          </button>
        </>
      }
    >
      {error !== null && (
        <p className="mf-dialog-error" role="alert">
          {error}
        </p>
      )}
      {loading && <p className="mf-dialog-hint">正在读取媒体库信息…</p>}
      {mismatched && (
        <p className="mf-dialog-error" role="alert">
          当前预览与所选媒体库不一致，已阻止移除；请重新获取预览后再确认。
        </p>
      )}
      {preview !== null && (
        <>
          <div className="mf-removal-heading">
            <span className="mf-removal-warning-icon" aria-hidden="true">
              !
            </span>
            <h4>确定移除“{libraryName}”吗？</h4>
          </div>
          <dl className="mf-removal-summary">
            <div>
              <dt>媒体库</dt>
              <dd>{libraryName}</dd>
            </div>
            <div>
              <dt>存储</dt>
              <dd>{preview.storage?.name ?? preview.mediaLibrary.storageId}</dd>
            </div>
            <div>
              <dt>路径</dt>
              <dd>
                {preview.mediaLibrary.rootPath === ""
                  ? "/"
                  : "/" + preview.mediaLibrary.rootPath}
              </dd>
            </div>
          </dl>
          {disabledLibrary && (
            <p className="mf-dialog-error" role="alert">
              该媒体库当前处于停用状态，不能移除；请刷新后选择已启用的媒体库。
            </p>
          )}
          {referenced ? (
            <div className="mf-removal-references" role="alert">
              <p>
                该媒体库仍被 {preview.references.total}{" "}
                个托管配置对象引用，不能移除：
              </p>
              <ul>
                {preview.references.items.map((item) => (
                  <li key={`${item.section}:${item.id}`}>
                    <Link
                      to="/rules"
                      onClick={() => {
                        rememberRulesDirectCard({
                          kind: "recognition-view",
                          id: item.id,
                        });
                        onCancel();
                      }}
                    >
                      识别配置 · {item.id}
                    </Link>
                  </li>
                ))}
                {preview.references.truncated && <li>… 更多引用已省略</li>}
              </ul>
              <button
                type="button"
                className="mf-link-button"
                onClick={() => {
                  onCancel();
                  navigate({ to: "/rules" });
                }}
              >
                前往整理规则查看引用
              </button>
            </div>
          ) : (
            <p className="mf-removal-unreferenced" role="status">
              <Icon name="info" /> 未发现自动化任务或整理规则引用
            </p>
          )}
          <div className="mf-removal-safety" role="note">
            {MEDIA_SAFETY_NOTE}
          </div>
        </>
      )}
      {error !== null && !removing && (
        <p className="mf-dialog-hint">
          <button
            type="button"
            className="mf-link-button"
            onClick={onRefreshPreview}
          >
            重新获取预览并重审
          </button>
        </p>
      )}
    </LibraryRemovalDialog>
  );
}
