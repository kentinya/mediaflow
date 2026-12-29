import { CONDITION_LABELS } from "./classification-condition-options";
import type { FormValues } from "./rules-policy-form-fields";

export type RuleRow = Record<string, unknown>;
export const CATALOG_MATCH_LABEL = "已识别到有效番号的电影";

export function classificationModeLabel(grouped: boolean): string {
  return grouped ? "按番号归档" : "固定目录";
}

export function readRules(values: FormValues): readonly RuleRow[] {
  return Array.isArray(values.rules)
    ? (values.rules as readonly RuleRow[])
    : [];
}

export function resultOfRule(rule: RuleRow): Record<string, unknown> {
  const result = rule.result;
  return result && typeof result === "object" && !Array.isArray(result)
    ? { ...(result as Record<string, unknown>) }
    : {};
}

export function conditionsOfRule(rule: RuleRow): Record<string, unknown> {
  const conditions = rule.conditions;
  return conditions &&
    typeof conditions === "object" &&
    !Array.isArray(conditions)
    ? { ...(conditions as Record<string, unknown>) }
    : {};
}

/** One bounded, business-language summary of a rule's real conditions. */
export function conditionSummary(
  conditions: Record<string, unknown>,
  emptyLabel = "无条件（默认匹配）",
): string {
  const parts: string[] = [];
  for (const [field, raw] of Object.entries(conditions)) {
    const label = CONDITION_LABELS[field] ?? field;
    if (Array.isArray(raw)) {
      const values = raw.map((item) => String(item)).filter(Boolean);
      if (values.length === 0) continue;
      parts.push(`${label} = ${values.join(", ")}`);
    } else if (typeof raw === "number" || typeof raw === "string") {
      if (String(raw) === "") continue;
      parts.push(`${label} = ${raw}`);
    }
  }
  return parts.length > 0 ? parts.join("；") : emptyLabel;
}

export function relativePathText(
  result: Readonly<Record<string, unknown>>,
): string {
  return Array.isArray(result.path)
    ? result.path.join("/")
    : typeof result.path === "string"
      ? result.path
      : "";
}

interface ClassificationTemplate {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly mediaTypes: readonly string[];
  readonly conditions: Readonly<Record<string, readonly string[]>>;
  readonly priority: number;
  readonly path: string;
}

/** The eight operator templates, in the order the Task fixes them. */
export const TEMPLATES: readonly ClassificationTemplate[] = [
  {
    id: "animation-movie",
    name: "动画电影",
    summary: "电影 · 动画",
    mediaTypes: ["movie"],
    conditions: { genres: ["Animation"] },
    priority: 110,
    path: "动画电影",
  },
  {
    id: "mainland-tv",
    name: "国产剧",
    summary: "剧集 · 中国大陆",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"] },
    priority: 100,
    path: "国产剧",
  },
  {
    id: "mainland-animation",
    name: "国漫",
    summary: "剧集 · 中国大陆 · 动画",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"], genres: ["Animation"] },
    priority: 120,
    path: "国漫",
  },
  {
    id: "chinese-movie",
    name: "华语电影",
    summary: "电影 · 中国大陆/香港/台湾",
    mediaTypes: ["movie"],
    conditions: { countries: ["CN", "HK", "TW"] },
    priority: 90,
    path: "华语电影",
  },
  {
    id: "documentary",
    name: "纪录片",
    summary: "电影与剧集 · 纪录片",
    mediaTypes: ["movie", "tv"],
    conditions: { genres: ["Documentary"] },
    priority: 130,
    path: "纪录片",
  },
  {
    id: "western-tv",
    name: "欧美剧",
    summary: "剧集 · 美国/英国/法国",
    mediaTypes: ["tv"],
    conditions: { countries: ["US", "GB", "FR"] },
    priority: 70,
    path: "欧美剧",
  },
  {
    id: "jp-kr-tv",
    name: "日韩剧",
    summary: "剧集 · 日本/韩国",
    mediaTypes: ["tv"],
    conditions: { countries: ["JP", "KR"] },
    priority: 90,
    path: "日韩剧",
  },
  {
    id: "foreign-movie",
    name: "外语电影",
    summary: "电影 · 英语/日语/韩语/法语",
    mediaTypes: ["movie"],
    conditions: { languages: ["en", "ja", "ko", "fr"] },
    priority: 50,
    path: "外语电影",
  },
];

function makeUniqueRuleId(base: string, rules: readonly RuleRow[]): string {
  const ids = new Set(rules.map((rule) => String(rule.id ?? "")));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function buildClassificationRule(
  presetId: string,
  rules: readonly RuleRow[],
): RuleRow | null {
  const template = TEMPLATES.find((item) => item.id === presetId) ?? null;
  if (presetId !== "blank" && template === null) return null;
  const baseId = template?.id ?? `rule-${rules.length + 1}`;
  const id = makeUniqueRuleId(baseId, rules);
  return template
    ? {
        id,
        name: template.name,
        priority: template.priority,
        confidence: 100,
        description: "",
        enabled: true,
        conditions: {
          mediaType: [...template.mediaTypes],
          ...template.conditions,
        },
        result: {
          path: template.path.split("/").filter((part) => part !== ""),
        },
      }
    : {
        id,
        name: `规则 ${rules.length + 1}`,
        priority: (rules.length + 1) * 10,
        confidence: 100,
        description: "",
        enabled: true,
        conditions: { mediaType: [] },
        result: {
          path: [],
        },
      };
}

export function cloneRule(rule: RuleRow): RuleRow {
  return JSON.parse(JSON.stringify(rule)) as RuleRow;
}
