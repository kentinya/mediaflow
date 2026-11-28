import { useRef } from "react";
import { Button } from "../../shared/ui/Button";
import { useAppearance } from "./AppearanceProvider";
import { LocalImageCanvas } from "./LocalImageCanvas";
import {
  SCENE_OPTIONS,
  SCHEME_OPTIONS,
  sceneOption,
  type BuiltInScene,
} from "./appearance-model";

/**
 * System Settings → Appearance.
 *
 * Every choice applies immediately through the shared appearance store and is
 * reported with the actual persistence result. The card only reads the local
 * store; it never calls a business API, uploads bytes or touches configuration
 * authority, so the section stays usable before the first Active exists and
 * while the configuration-status read is failing.
 */
export function AppearancePanel() {
  const { store, state } = useAppearance();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const schemeLabel =
    SCHEME_OPTIONS.find((option) => option.id === state.scheme)?.label ?? "";
  const sceneLabel =
    state.scene === "local"
      ? "本地背景"
      : sceneOption(state.scene as BuiltInScene).label;
  const notice = state.notice;
  const message = state.busy
    ? "正在读取本地图片…期间仍使用当前主题的底色，登录和页面操作可继续。"
    : (notice?.text ??
      "取消选择不会改变当前外观；图片超过 15 MB 或无法解码时，请换图或缩小后重试。");
  const messageIsProblem =
    !state.busy && (notice?.tone === "error" || notice?.tone === "warning");
  return (
    <section className="mf-look-section" aria-labelledby="appearance-heading">
      <header className="mf-look-heading">
        <h2 id="appearance-heading">外观设置</h2>
        <p>
          主题和背景会立即应用到登录入口、全部主页面和应用外框，仅保存在当前浏览器，
          不会上传，也不会改变业务配置。
        </p>
      </header>
      <div className="mf-look-grid">
        <div className="mf-look-options">
          <section
            className="mf-look-card"
            aria-labelledby="appearance-scheme-heading"
          >
            <h3 id="appearance-scheme-heading">主题</h3>
            <fieldset className="mf-look-schemes">
              <legend className="mf-look-visually-hidden">选择全站主题</legend>
              {SCHEME_OPTIONS.map((option) => (
                <label key={option.id}>
                  <input
                    type="radio"
                    name="appearance-scheme"
                    value={option.id}
                    checked={state.scheme === option.id}
                    onChange={() => store.selectScheme(option.id)}
                  />
                  <span>
                    <b>{option.label}</b>
                    <small>{option.description}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          </section>
          <section
            className="mf-look-card"
            aria-labelledby="appearance-scene-heading"
          >
            <h3 id="appearance-scene-heading">背景</h3>
            <fieldset className="mf-look-wallpapers">
              <legend className="mf-look-visually-hidden">选择全站背景</legend>
              {SCENE_OPTIONS.map((option) => (
                <label key={option.id} data-scene={option.id}>
                  <span className="mf-look-thumb" aria-hidden="true" />
                  <input
                    type="radio"
                    name="appearance-scene"
                    value={option.id}
                    checked={state.scene === option.id}
                    onChange={() => store.selectScene(option.id)}
                  />
                  <b>{option.label}</b>
                  <small>{option.description}</small>
                </label>
              ))}
              {state.retainedImage !== null ? (
                <label data-scene="local">
                  <span
                    className="mf-look-thumb mf-look-thumb-local"
                    aria-hidden="true"
                  >
                    <LocalImageCanvas image={state.image} />
                  </span>
                  <input
                    type="radio"
                    name="appearance-scene"
                    value="local"
                    checked={state.scene === "local"}
                    onChange={() => store.selectRetainedScene()}
                  />
                  <b>本地背景</b>
                  <small>{state.retainedImage.name}</small>
                </label>
              ) : null}
            </fieldset>
            <div className="mf-look-upload">
              <Button
                variant="secondary"
                type="button"
                disabled={state.busy}
                onClick={() => fileRef.current?.click()}
              >
                选本地图片
              </Button>
              <input
                ref={fileRef}
                type="file"
                aria-label="本地背景图片"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file !== undefined) void store.chooseFile(file);
                }}
              />
              <small>JPG、PNG 或 WebP，最大 15 MB；只在当前浏览器保存。</small>
            </div>
            <p
              className="mf-look-message"
              role="status"
              data-error={messageIsProblem ? "true" : undefined}
            >
              {message}
            </p>
          </section>
        </div>
        <section
          className="mf-look-card"
          aria-labelledby="appearance-preview-heading"
        >
          <h3 id="appearance-preview-heading">当前组合</h3>
          <div className="mf-look-preview" data-scene={state.scene}>
            <div className="mf-look-preview-image" aria-hidden="true" />
            {state.scene === "local" ? (
              <LocalImageCanvas
                image={state.image}
                className="mf-look-preview-local"
              />
            ) : null}
            <div className="mf-look-sample" aria-hidden="true">
              <span className="mf-look-mark">
                <svg viewBox="0 0 24 24">
                  <path d="m6 4 13 8-13 8z" fill="currentColor" />
                </svg>
              </span>
              <b>MediaFlow</b>
              <i />
              <i />
              <i />
            </div>
          </div>
          <p className="mf-look-active">
            {schemeLabel} · {sceneLabel}
          </p>
          <p className="mf-look-caption">
            背景衬在内容下方并压低对比度，保持文字和操作可辨认。本地背景在
            同一浏览器退出后仍会显示。
          </p>
          <Button
            variant="secondary"
            type="button"
            onClick={() => store.reset()}
          >
            恢复默认外观
          </Button>
        </section>
      </div>
    </section>
  );
}
