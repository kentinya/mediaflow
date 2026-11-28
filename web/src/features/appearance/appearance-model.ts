/**
 * The one browser-local appearance model.
 *
 * Appearance is a presentation preference of this browser profile and site
 * origin. It is not business configuration, Active state or account data: the
 * model only names the two schemes, the four built-in scenes and the one
 * retained local image, and parses/serializes the bounded stored record. The
 * model never reads Storage, provider or API state.
 */

export const APPEARANCE_SCHEMES = ["dark", "light"] as const;
export type AppearanceScheme = (typeof APPEARANCE_SCHEMES)[number];

export const APPEARANCE_SCENES = [
  "snow",
  "aurora",
  "dusk",
  "plain",
  "local",
] as const;
export type AppearanceScene = (typeof APPEARANCE_SCENES)[number];

/** The four built-in choices an operator may select without a local file. */
export type BuiltInScene = Exclude<AppearanceScene, "local">;

export interface SceneOption {
  readonly id: BuiltInScene;
  readonly label: string;
  readonly description: string;
  /** Same-origin production asset served with the built Web artifact. */
  readonly asset: string | null;
}

export const SCENE_OPTIONS: readonly SceneOption[] = [
  {
    id: "snow",
    label: "雪山星空",
    description: "星野与雪岭",
    asset: "/appearance/snow-mountain-night.svg",
  },
  {
    id: "aurora",
    label: "极光蓝湾",
    description: "极光与海湾",
    asset: "/appearance/aurora-bay.svg",
  },
  {
    id: "dusk",
    label: "暮色海岸",
    description: "暖暮色海面",
    asset: "/appearance/dusk-coast.svg",
  },
  {
    id: "plain",
    label: "无图纯色",
    description: "只用主题底色",
    asset: null,
  },
];

export const SCHEME_OPTIONS: ReadonlyArray<{
  readonly id: AppearanceScheme;
  readonly label: string;
  readonly description: string;
}> = [
  { id: "dark", label: "影院深色", description: "低亮度面板 · 紫色强调" },
  { id: "light", label: "通透浅色", description: "明亮玻璃面板 · 保留背景" },
];

export const DEFAULT_APPEARANCE_SCHEME: AppearanceScheme = "dark";
export const DEFAULT_APPEARANCE_SCENE: BuiltInScene = "snow";

export const APPEARANCE_STORAGE_KEY = "mediaflow.appearance:v1";
export const APPEARANCE_RECORD_VERSION = 1;

/** 15 MiB per the Slice contract. */
export const MAX_LOCAL_IMAGE_BYTES = 15 * 1024 * 1024;
/** A decoded image above this many pixels is rejected before scaling. */
export const MAX_LOCAL_IMAGE_PIXELS = 40_000_000;
/** The longest retained edge; larger images are scaled down before encoding. */
export const MAX_LOCAL_IMAGE_EDGE = 1920;
/** The retained record must stay inside the ordinary browser storage budget. */
export const MAX_LOCAL_IMAGE_DATA_LENGTH = 1_250_000;
export const LOCAL_IMAGE_MEDIA_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

export interface RetainedLocalImage {
  readonly data: string;
  readonly name: string;
}

export interface StoredAppearance {
  readonly scheme: AppearanceScheme;
  readonly scene: AppearanceScene;
  readonly image: RetainedLocalImage | null;
}

export function isAppearanceScheme(value: unknown): value is AppearanceScheme {
  return (
    typeof value === "string" &&
    (APPEARANCE_SCHEMES as readonly string[]).includes(value)
  );
}

export function sceneOption(scene: BuiltInScene): SceneOption {
  return (
    SCENE_OPTIONS.find((option) => option.id === scene) ?? SCENE_OPTIONS[0]
  );
}

function isRetainedImage(value: unknown): value is RetainedLocalImage {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const data = record["data"];
  const name = record["name"];
  return (
    typeof data === "string" &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(data) &&
    data.length <= MAX_LOCAL_IMAGE_DATA_LENGTH &&
    typeof name === "string" &&
    name.length <= 100
  );
}

/**
 * Parse the one stored record. A missing, malformed, foreign or oversized
 * record is rejected as a whole instead of being partly adopted.
 */
export function parseStoredAppearance(
  raw: string | null,
): StoredAppearance | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record["v"] !== APPEARANCE_RECORD_VERSION) return null;
  const scheme = record["scheme"];
  const scene = record["scene"];
  const image = record["image"] ?? null;
  if (!isAppearanceScheme(scheme)) return null;
  if (
    typeof scene !== "string" ||
    !(
      (SCENE_OPTIONS as readonly SceneOption[]).some(
        (option) => option.id === scene,
      ) || scene === "local"
    )
  ) {
    return null;
  }
  if (image !== null && !isRetainedImage(image)) return null;
  const retained = image as RetainedLocalImage | null;
  // A built-in scene (or "plain") may keep the one local image selectable;
  // only the "local" scene itself cannot be shown without that image.
  if (scene === "local" && retained === null) return null;
  return {
    scheme,
    scene: scene as AppearanceScene,
    image: retained,
  };
}

export function serializeStoredAppearance(value: StoredAppearance): string {
  return JSON.stringify({
    v: APPEARANCE_RECORD_VERSION,
    scheme: value.scheme,
    scene: value.scene,
    image: value.image,
  });
}

/** Apply the one scheme/scene pair to the document root (no writes). */
export function applyAppearanceDocument(
  scheme: AppearanceScheme,
  scene: AppearanceScene,
): void {
  const root = document.documentElement;
  root.dataset["appearanceScheme"] = scheme;
  root.dataset["appearanceScene"] = scene;
}
