import { useRef, useState, type ReactNode } from "react";
import { namingTemplateValue } from "../../entities/rules/rules-form";
import {
  FIELD_LABELS,
  RuleField,
  RuleFormSection,
  policyFormFields,
  type PolicyFormProps,
} from "./rules-policy-form-fields";

const EPISODE_TEMPLATE_VARIABLES = new Set([
  "season",
  "episode",
  "episodes",
  "episode_range",
  "episode_title",
]);
const TECHNICAL_TEMPLATE_VARIABLES = new Set([
  "provider",
  "provider_id",
  "resolution",
  "source",
  "video_codec",
  "audio",
  "audio_codec",
  "audio_channels",
  "hdr",
  "version",
  "release_group",
  "ext",
]);
const IDENTITY_TEMPLATE_VARIABLES = new Set([
  "title",
  "year",
  "original_title",
]);

function templateVariableTone(name: string): string {
  if (EPISODE_TEMPLATE_VARIABLES.has(name)) return "number";
  if (TECHNICAL_TEMPLATE_VARIABLES.has(name)) return "tech";
  if (IDENTITY_TEMPLATE_VARIABLES.has(name)) return "identity";
  return "other";
}

/**
 * One naming-template editor with in-place variable highlighting.
 *
 * The real editable control stays a textarea: selection, cursor movement,
 * copy/paste, IME composition, multiline input and long-template scrolling are
 * the platform's own behavior. A synchronized read-only mirror renders the
 * supported placeholders as coloured tokens underneath the transparent text.
 * During IME composition the mirror is hidden and the textarea shows its normal
 * text, so composition never renders against a hidden control.
 */
function NamingTemplateEditor({
  id,
  label,
  hint,
  error,
  required,
  disabled,
  value,
  variables,
  onChange,
  onFocusChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly required: boolean;
  readonly disabled: boolean;
  readonly value: string;
  readonly variables: readonly string[];
  readonly onChange: (next: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const [composing, setComposing] = useState(false);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const supported = new Set(variables);
  const tokens: ReactNode[] = [];
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)(?::([^{}]*))?\}/g;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push(value.slice(cursor, index));
    if (supported.has(match[1])) {
      tokens.push(
        <mark
          key={`${index}-${match[0]}`}
          className="mf-template-token"
          data-tone={templateVariableTone(match[1])}
          title={`可用变量 {${match[1]}}`}
        >
          {match[0]}
        </mark>,
      );
    } else {
      tokens.push(match[0]);
    }
    cursor = index + match[0].length;
  }
  if (cursor < value.length) tokens.push(value.slice(cursor));
  return (
    <RuleField
      id={id}
      label={label}
      hint={hint}
      error={error}
      required={required}
      disabled={disabled}
    >
      <div
        className="mf-template-editor"
        data-composing={composing ? "true" : undefined}
      >
        <div
          className="mf-template-mirror"
          aria-hidden="true"
          ref={mirrorRef}
          data-hidden={composing ? "true" : undefined}
        >
          {tokens.length > 0 ? tokens : <span>&nbsp;</span>}
        </div>
        <textarea
          id={id}
          rows={3}
          value={value}
          className="mf-template-input"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-required={required || undefined}
          onScroll={(event) => {
            const mirror = mirrorRef.current;
            if (mirror === null) return;
            mirror.scrollTop = event.currentTarget.scrollTop;
            mirror.scrollLeft = event.currentTarget.scrollLeft;
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => onFocusChange(true)}
          onBlur={() => onFocusChange(false)}
        />
      </div>
    </RuleField>
  );
}

const MOVIE_TEMPLATE_FIELDS = new Set([
  "directoryTemplate",
  "filenameTemplate",
]);
const TV_TEMPLATE_FIELDS = new Set([
  "seriesDirectoryTemplate",
  "seasonDirectoryTemplate",
  "episodeFilenameTemplate",
  "multiEpisodeFileTemplate",
]);

export function NamingPolicyFields(props: PolicyFormProps) {
  const { authority, values, disabled, onChange } = props;
  const [editingTemplate, setEditingTemplate] = useState<string | null>(null);
  const useMovieDirectory = values.useMovieDirectory !== false;
  const usesMovieTemplates = values.mediaTypeMode !== "tv";
  const usesTvTemplates = values.mediaTypeMode !== "movie";
  const {
    limits,
    id,
    issue,
    text,
    number,
    select,
    enableSwitch,
    enabledHint,
    requiredHint,
  } = policyFormFields(props);
  const templates = authority.enums.namingTemplates;
  // All templates still pass the same save validation. Keep an inactive
  // template reachable when it needs correction and until editing ends.
  const needsCorrection = (field: string) =>
    issue(field) !== undefined || editingTemplate === field;
  const movieTemplates = templates.filter(
    (field) =>
      MOVIE_TEMPLATE_FIELDS.has(field) &&
      ((usesMovieTemplates &&
        (field !== "directoryTemplate" || useMovieDirectory)) ||
        needsCorrection(field)),
  );
  const tvTemplates = templates.filter(
    (field) =>
      TV_TEMPLATE_FIELDS.has(field) &&
      (usesTvTemplates || needsCorrection(field)),
  );
  const otherTemplates = templates.filter(
    (item) => !MOVIE_TEMPLATE_FIELDS.has(item) && !TV_TEMPLATE_FIELDS.has(item),
  );
  const showMovieSection = usesMovieTemplates || movieTemplates.length > 0;
  const showTvSection = usesTvTemplates || tvTemplates.length > 0;
  const tvStep = 3 + Number(showMovieSection);
  const otherStep = tvStep + Number(showTvSection);
  // One central variable reference below; repeating the whole variable list
  // under every template made long templates unreadable (Slice54 RO-2).
  const template = (field: string, hint?: string, required = false) => (
    <NamingTemplateEditor
      key={field}
      id={id(field)}
      label={FIELD_LABELS[field] ?? field}
      hint={hint}
      error={issue(field)}
      required={required}
      disabled={disabled}
      value={namingTemplateValue(field, values, authority)}
      variables={authority.enums.namingVariables}
      onChange={(next) => onChange(field, next)}
      onFocusChange={(focused) => setEditingTemplate(focused ? field : null)}
    />
  );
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
        {text("description", requiredHint("description"), false, true)}
        {enabledHint}
      </RuleFormSection>
      <RuleFormSection key="apply" title="模板应用" step={2}>
        {select("mediaTypeMode", authority.enums.namingMediaTypeModes, {
          auto: "自动 (按媒体类型)",
          movie: "电影模板",
          tv: "电视剧模板",
        })}
      </RuleFormSection>
      {showMovieSection && (
        <RuleFormSection key="movie" title="电影模板" step={3}>
          {usesMovieTemplates && (
            <label className="mf-rules-switch mf-rules-field-full">
              <input
                type="checkbox"
                checked={useMovieDirectory}
                disabled={disabled}
                onChange={(event) =>
                  onChange("useMovieDirectory", event.target.checked)
                }
              />
              <span>为每部电影创建子目录</span>
            </label>
          )}
          {movieTemplates.map((field) => template(field, undefined, true))}
        </RuleFormSection>
      )}
      {showTvSection && (
        <RuleFormSection key="tv" title="剧集模板" step={tvStep}>
          {tvTemplates.map((field) => template(field, undefined, true))}
        </RuleFormSection>
      )}
      {otherTemplates.length > 0 && (
        <RuleFormSection key="other" title="其他模板" step={otherStep}>
          {otherTemplates.map((field) => template(field, undefined, true))}
        </RuleFormSection>
      )}
      <RuleFormSection
        key="variables"
        title="变量与缺失处理"
        step={otherStep + Number(otherTemplates.length > 0)}
      >
        <p className="mf-rules-variable-list mf-rules-field-full">
          可用变量:
          {authority.enums.namingVariables.map((item) => (
            <code key={item}>{`{${item}}`}</code>
          ))}
        </p>
        {select(
          "missingVariableStrategy",
          authority.enums.missingVariableStrategies,
          {
            omit_token: "省略该片段",
            empty: "替换为空",
            error: "保存时失败",
          },
        )}
        {number(
          "maxComponentLength",
          limits.maxComponentLength.minimum,
          limits.maxComponentLength.maximum,
          `允许 ${limits.maxComponentLength.minimum}–${limits.maxComponentLength.maximum} 个字符`,
        )}
      </RuleFormSection>
    </>
  );
}
