/**
 * The single shared browser-local appearance state.
 *
 * One store owns the current scheme, scene and the one retained local image so
 * the entry, the shared shell and System Settings always present the same
 * appearance. Every user action is applied immediately and then persisted as
 * one bounded record; a failed write is reported as "applied for this page",
 * never as saved. Late decodes and the startup read are fenced by an intent
 * generation, so an older image can never replace a newer image, scene switch
 * or reset. No API, upload or server state is involved.
 */

import {
  applyAppearanceDocument,
  DEFAULT_APPEARANCE_SCENE,
  DEFAULT_APPEARANCE_SCHEME,
  APPEARANCE_STORAGE_KEY,
  parseStoredAppearance,
  serializeStoredAppearance,
  type AppearanceScene,
  type AppearanceScheme,
  type BuiltInScene,
  type RetainedLocalImage,
} from "./appearance-model";
import {
  decodeRetainedImage,
  prepareLocalImage,
  type LocalImageFailure,
  type PrepareLocalImageResult,
} from "./appearance-image";

export type AppearanceNoticeTone = "success" | "info" | "warning" | "error";

export interface AppearanceNotice {
  readonly tone: AppearanceNoticeTone;
  readonly text: string;
}

export type LocalImageStatus = "none" | "loading" | "ready" | "unreadable";

export interface AppearanceState {
  readonly scheme: AppearanceScheme;
  readonly scene: AppearanceScene;
  readonly retainedImage: RetainedLocalImage | null;
  readonly image: CanvasImageSource | null;
  readonly imageStatus: LocalImageStatus;
  readonly busy: boolean;
  readonly notice: AppearanceNotice | null;
}

export interface AppearanceStore {
  getSnapshot(): AppearanceState;
  subscribe(listener: () => void): () => void;
  ensureInitialized(): void;
  /** Select one of the two schemes; the background is untouched. */
  selectScheme(scheme: AppearanceScheme): void;
  /** Select one built-in background; the scheme is untouched. */
  selectScene(scene: BuiltInScene): void;
  /** Re-select the retained local image as the visible background. */
  selectRetainedScene(): void;
  /** Decode, bound and retain one selected file. */
  chooseFile(file: File): Promise<void>;
  /** Restore both defaults and remove the retained image. */
  reset(): void;
}

export interface AppearanceStoreOptions {
  readonly storage?: () => Storage | null;
  readonly prepare?: (file: File) => Promise<PrepareLocalImageResult>;
  readonly decode?: (data: string) => Promise<CanvasImageSource | null>;
  readonly applyDocument?: (
    scheme: AppearanceScheme,
    scene: AppearanceScene,
  ) => void;
}

const NOTICE_STORAGE_READ_FAILURE: AppearanceNotice = {
  tone: "warning",
  text: "当前浏览器无法读取已保存的外观，已使用默认外观。你仍可在此选择；如果浏览器继续拒绝保存，刷新后会恢复默认。",
};

const NOTICE_RECORD_UNREADABLE: AppearanceNotice = {
  tone: "warning",
  text: "已保存的外观无法识别，已使用默认外观。请重新选择主题和背景。",
};

const NOTICE_SAVE_FAILURE: AppearanceNotice = {
  tone: "warning",
  text: "已立即应用，但当前浏览器未能保存外观；刷新后可能恢复为之前的外观。你可以再次选择，或恢复默认外观后重试。",
};

const NOTICE_IMAGE_SAVED: AppearanceNotice = {
  tone: "success",
  text: "本地背景已保存在当前浏览器，仅在此浏览器生效，不会上传。",
};

const NOTICE_IMAGE_NOT_SAVED: AppearanceNotice = {
  tone: "warning",
  text: "图片已在本页应用，但当前浏览器未能保存；刷新后可能恢复之前的外观。请缩小图片后重新选择，或恢复默认外观。",
};

const NOTICE_LOCAL_UNREADABLE: AppearanceNotice = {
  tone: "warning",
  text: "已保存的本机背景无法读取，当前显示主题底色。你可以重新选择本地图片，或恢复默认外观。",
};

const NOTICE_RESET_DONE: AppearanceNotice = {
  tone: "success",
  text: "已恢复默认外观，并移除本浏览器保存的本地背景图片。",
};

const NOTICE_RESET_NOT_SAVED: AppearanceNotice = {
  tone: "warning",
  text: "已在本页恢复默认外观，但当前浏览器未能保存该更改或移除已保存的图片；刷新后可能恢复旧外观。可再次恢复默认重试。",
};

const NOTICE_DECODING: AppearanceNotice = {
  tone: "info",
  text: "正在读取本地图片…期间仍使用当前主题的底色，登录和页面操作可继续。",
};

function failureNotice(reason: LocalImageFailure): AppearanceNotice {
  switch (reason) {
    case "type":
      return {
        tone: "error",
        text: "背景未更改。请选择 15 MB 以内的 JPG、PNG 或 WebP 图片；SVG、动图或其他格式不受支持。",
      };
    case "size":
      return {
        tone: "error",
        text: "背景未更改。图片超过 15 MB，请缩小文件后重新选择。",
      };
    case "resolution":
      return {
        tone: "error",
        text: "背景未更改。图片分辨率超过 4000 万像素，请缩小尺寸后重新选择。",
      };
    case "unavailable":
      return {
        tone: "error",
        text: "背景未更改。当前浏览器无法在此设备读取本地图片，请换用支持图片解码的浏览器。",
      };
    case "encode":
      return {
        tone: "error",
        text: "背景未更改。图片压缩后仍然过大，请缩小图片尺寸后再选。",
      };
    default:
      return {
        tone: "error",
        text: "背景未更改。无法读取这张图片，请换一张 JPG、PNG 或 WebP 图片再试。",
      };
  }
}

function initialState(): AppearanceState {
  return {
    scheme: DEFAULT_APPEARANCE_SCHEME,
    scene: DEFAULT_APPEARANCE_SCENE,
    retainedImage: null,
    image: null,
    imageStatus: "none",
    busy: false,
    notice: null,
  };
}

export function createAppearanceStore(
  options: AppearanceStoreOptions = {},
): AppearanceStore {
  const readStorage =
    options.storage ??
    (() => {
      try {
        return typeof window === "undefined" ? null : window.localStorage;
      } catch {
        return null;
      }
    });
  const prepare = options.prepare ?? prepareLocalImage;
  const decode = options.decode ?? decodeRetainedImage;
  const applyDocument = options.applyDocument ?? applyAppearanceDocument;

  let state = initialState();
  const listeners = new Set<() => void>();
  let initialized = false;
  // Any image intent (file choice, reset) advances this fence; a decode that
  // started against an older value may never publish its result.
  let imageGeneration = 0;
  // Any scene choice advances this fence; a file decode that completes after
  // the operator switched scenes must keep the newer scene.
  let sceneGeneration = 0;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const update = (patch: Partial<AppearanceState>) => {
    state = { ...state, ...patch };
    notify();
  };

  const persist = (value: {
    scheme: AppearanceScheme;
    scene: AppearanceScene;
    image: RetainedLocalImage | null;
  }): boolean => {
    const storage = readStorage();
    if (storage === null) return false;
    try {
      storage.setItem(APPEARANCE_STORAGE_KEY, serializeStoredAppearance(value));
      return true;
    } catch {
      return false;
    }
  };

  const publish = (scheme: AppearanceScheme, scene: AppearanceScene) => {
    applyDocument(scheme, scene);
  };

  const loadRetained = async (
    retained: RetainedLocalImage,
    generation: number,
  ) => {
    update({ imageStatus: "loading", busy: true });
    const source = await decode(retained.data);
    if (generation !== imageGeneration) return;
    if (source === null) {
      update({
        image: null,
        imageStatus: "unreadable",
        busy: false,
        notice: NOTICE_LOCAL_UNREADABLE,
      });
      return;
    }
    update({ image: source, imageStatus: "ready", busy: false });
  };

  const ensureInitialized = () => {
    if (initialized) return;
    initialized = true;
    const storage = readStorage();
    let raw: string | null = null;
    let readFailed = storage === null;
    if (storage !== null) {
      try {
        raw = storage.getItem(APPEARANCE_STORAGE_KEY);
      } catch {
        readFailed = true;
      }
    }
    const parsed = raw === null ? null : parseStoredAppearance(raw);
    if (raw !== null && parsed === null) {
      try {
        storage?.removeItem(APPEARANCE_STORAGE_KEY);
      } catch {
        // A record that cannot be removed is still never adopted below.
      }
    }
    const scheme = parsed?.scheme ?? DEFAULT_APPEARANCE_SCHEME;
    const scene = parsed?.scene ?? DEFAULT_APPEARANCE_SCENE;
    const retained = parsed?.image ?? null;
    state = {
      ...initialState(),
      scheme,
      scene,
      retainedImage: retained,
      imageStatus: retained === null ? "none" : "loading",
      busy: retained !== null,
      notice: readFailed
        ? NOTICE_STORAGE_READ_FAILURE
        : raw !== null && parsed === null
          ? NOTICE_RECORD_UNREADABLE
          : null,
    };
    publish(scheme, scene);
    notify();
    if (retained !== null) {
      void loadRetained(retained, imageGeneration);
    }
  };

  const selectScheme = (scheme: AppearanceScheme) => {
    ensureInitialized();
    if (scheme === state.scheme) return;
    const scene = state.scene;
    const saved = persist({ scheme, scene, image: state.retainedImage });
    publish(scheme, scene);
    update({
      scheme,
      notice: saved ? null : NOTICE_SAVE_FAILURE,
    });
  };

  const selectScene = (scene: BuiltInScene) => {
    ensureInitialized();
    sceneGeneration += 1;
    const scheme = state.scheme;
    const saved = persist({ scheme, scene, image: state.retainedImage });
    publish(scheme, scene);
    update({
      scene,
      notice: saved ? null : NOTICE_SAVE_FAILURE,
    });
  };

  const selectRetainedScene = () => {
    ensureInitialized();
    const retained = state.retainedImage;
    if (retained === null) return;
    sceneGeneration += 1;
    const scheme = state.scheme;
    const saved = persist({ scheme, scene: "local", image: retained });
    publish(scheme, "local");
    update({
      scene: "local",
      notice: saved ? null : NOTICE_SAVE_FAILURE,
    });
    if (state.image === null) {
      void loadRetained(retained, imageGeneration);
    }
  };

  const chooseFile = async (file: File) => {
    ensureInitialized();
    const generation = (imageGeneration += 1);
    const sceneAtStart = sceneGeneration;
    update({ busy: true, notice: NOTICE_DECODING });
    const prepared = await prepare(file);
    if (generation !== imageGeneration) return;
    if (!prepared.ok) {
      update({ busy: false, notice: failureNotice(prepared.reason) });
      return;
    }
    const retained: RetainedLocalImage = {
      data: prepared.value.data,
      name: prepared.value.name,
    };
    // A scene switch while the file was decoding keeps the operator's newer
    // scene; the image itself is still retained so it can be selected again.
    const scene = sceneGeneration === sceneAtStart ? "local" : state.scene;
    const saved = persist({ scheme: state.scheme, scene, image: retained });
    publish(state.scheme, scene);
    update({
      scene,
      retainedImage: retained,
      image: prepared.value.source,
      imageStatus: "ready",
      busy: false,
      notice: saved ? NOTICE_IMAGE_SAVED : NOTICE_IMAGE_NOT_SAVED,
    });
  };

  const reset = () => {
    ensureInitialized();
    imageGeneration += 1;
    sceneGeneration += 1;
    const saved = persist({
      scheme: DEFAULT_APPEARANCE_SCHEME,
      scene: DEFAULT_APPEARANCE_SCENE,
      image: null,
    });
    publish(DEFAULT_APPEARANCE_SCHEME, DEFAULT_APPEARANCE_SCENE);
    state = {
      ...state,
      scheme: DEFAULT_APPEARANCE_SCHEME,
      scene: DEFAULT_APPEARANCE_SCENE,
      retainedImage: null,
      image: null,
      imageStatus: "none",
      busy: false,
      notice: saved ? NOTICE_RESET_DONE : NOTICE_RESET_NOT_SAVED,
    };
    notify();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ensureInitialized,
    selectScheme,
    selectScene,
    selectRetainedScene,
    chooseFile,
    reset,
  };
}

/** The one application-wide store consumed by the shared appearance layer. */
export const appearanceStore: AppearanceStore = createAppearanceStore();
