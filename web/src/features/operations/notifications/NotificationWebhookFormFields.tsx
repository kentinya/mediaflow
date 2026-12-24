/**
 * The one Webhook form presented by the create, edit and editable copy cards.
 *
 * Every field of the design's form lives here: the identifier, the secret
 * environment reference, the HTTPS endpoint, the enablement switch, the four
 * subscription events and the collapsible timeout/retry block. The three cards
 * differ only in which fields may change and which commands their footer
 * offers, so they share this presentation and never fork the form markup.
 */

import { Icon } from "../../../shared/ui/Icons";
import {
  notificationEventLabel,
  type WebhookFormField,
  type WebhookFormValues,
} from "./notification-presentation";

const fieldSuffix: Record<WebhookFormField, string> = {
  secretEnv: "secret",
  url: "url",
  events: "events",
  timeoutSeconds: "timeout",
  maxAttempts: "attempts",
  baseRetrySeconds: "base-retry",
  maxRetrySeconds: "max-retry",
};

export function webhookFormFieldId(prefix: string, field: WebhookFormField) {
  return `${prefix}-${fieldSuffix[field]}`;
}

export interface WebhookFormFieldsProps {
  /** Prefix of every field id, so two cards never share one input. */
  readonly idPrefix: string;
  readonly form: WebhookFormValues;
  readonly events: readonly string[];
  readonly locked: boolean;
  /** Shown issue per field; a field without a message renders no error line. */
  readonly fieldIssue: (field: WebhookFormField) => string | null;
  /**
   * Identifier rules for this card. The edit card never offers the input;
   * the copy card offers it because a new identity is chosen there.
   */
  readonly identifier:
    | {
        readonly kind: "editable";
        readonly value: string;
        readonly issue: string | null;
      }
    | {
        readonly kind: "fixed";
        readonly value: string;
        readonly issue: string | null;
      }
    | { readonly kind: "hidden" };
  readonly onChange: (patch: Partial<WebhookFormValues>) => void;
  readonly onIdentifier: (value: string) => void;
  readonly onTouched: (field: WebhookFormField | "id") => void;
  /**
   * The id of the card's own "copy is always disabled" statement. The switch
   * points at it so the fixed result is announced without a second copy of the
   * sentence inside the form.
   */
  readonly disabledNoteId?: string;
  /**
   * This card opened for copy: the switch shows the fixed disabled result and
   * cannot be turned on before the copy is saved.
   */
  readonly enablementLocked?: boolean;
  readonly advancedOpen: boolean;
  readonly onAdvanced: (open: boolean) => void;
}

export function NotificationWebhookFormFields({
  idPrefix,
  form,
  events,
  locked,
  fieldIssue,
  identifier,
  onChange,
  onIdentifier,
  onTouched,
  disabledNoteId,
  enablementLocked = false,
  advancedOpen,
  onAdvanced,
}: WebhookFormFieldsProps) {
  const fieldId = (name: string) => `${idPrefix}-${name}`;
  const controlId = (field: WebhookFormField) =>
    webhookFormFieldId(idPrefix, field);
  const issueId = (field: WebhookFormField) => `${controlId(field)}-error`;
  const fieldError = (field: WebhookFormField) => {
    const issue = fieldIssue(field);
    return issue === null ? null : (
      <p id={issueId(field)} className="mf-notification-field-error">
        {issue}
      </p>
    );
  };
  const issueAttributes = (field: WebhookFormField) => {
    const invalid = fieldIssue(field) !== null;
    return {
      "aria-invalid": invalid,
      "aria-describedby": invalid ? issueId(field) : undefined,
    };
  };
  return (
    <div className="mf-notification-form-fields">
      <div className="mf-notification-form-grid">
        {identifier.kind !== "hidden" && (
          <div className="mf-notification-field">
            <label htmlFor={fieldId("id")}>标识符</label>
            <input
              id={fieldId("id")}
              value={identifier.value}
              disabled={identifier.kind === "fixed" || locked}
              readOnly={identifier.kind === "fixed"}
              maxLength={64}
              autoCapitalize="off"
              spellCheck={false}
              placeholder="例如 media-events"
              aria-invalid={identifier.issue !== null}
              onChange={
                identifier.kind === "editable"
                  ? (event) => onIdentifier(event.target.value)
                  : undefined
              }
              onBlur={() => {
                if (identifier.kind === "editable") onTouched("id");
              }}
            />
            {identifier.issue !== null && (
              <p className="mf-notification-field-error">{identifier.issue}</p>
            )}
          </div>
        )}
        <div className="mf-notification-field">
          <label htmlFor={controlId("secretEnv")}>密钥环境变量</label>
          <input
            id={controlId("secretEnv")}
            value={form.secretEnv}
            disabled={locked}
            maxLength={128}
            autoCapitalize="off"
            spellCheck={false}
            placeholder="如 WEBHOOK_SECRET"
            {...issueAttributes("secretEnv")}
            onChange={(event) => onChange({ secretEnv: event.target.value })}
            onBlur={() => onTouched("secretEnv")}
          />
          {fieldError("secretEnv")}
        </div>
      </div>
      <div className="mf-notification-field">
        <label htmlFor={controlId("url")}>HTTPS 接收地址</label>
        <input
          id={controlId("url")}
          value={form.url}
          disabled={locked}
          maxLength={2048}
          inputMode="url"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="https://notify.example.invalid/media"
          {...issueAttributes("url")}
          onChange={(event) => onChange({ url: event.target.value })}
          onBlur={() => onTouched("url")}
        />
        {fieldError("url")}
      </div>

      <fieldset
        id={controlId("events")}
        className="mf-notification-event-fieldset"
        tabIndex={-1}
        {...issueAttributes("events")}
      >
        <legend>订阅事件</legend>
        <div className="mf-notification-form-events">
          {events.map((event) => (
            <label key={event} className="mf-notification-form-event">
              <input
                type="checkbox"
                disabled={locked}
                checked={form.events.includes(event)}
                onChange={(changeEvent) => {
                  const next = changeEvent.target.checked
                    ? [...form.events, event]
                    : form.events.filter((item) => item !== event);
                  onChange({ events: next });
                  onTouched("events");
                }}
              />
              <span>{notificationEventLabel(event)}</span>
            </label>
          ))}
        </div>
        {fieldError("events")}
      </fieldset>

      <label
        className="mf-notification-switch-row"
        htmlFor={fieldId("enabled")}
      >
        <span>启用 Webhook</span>
        <input
          id={fieldId("enabled")}
          className="mf-notification-switch"
          type="checkbox"
          role="switch"
          disabled={locked || enablementLocked}
          checked={form.enabled}
          aria-describedby={disabledNoteId}
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
      </label>
      <details
        className="mf-notification-advanced"
        id={fieldId("advanced")}
        open={advancedOpen}
        onToggle={(event) => onAdvanced(event.currentTarget.open)}
      >
        <summary
          onClick={locked ? (event) => event.preventDefault() : undefined}
        >
          <span className="mf-notification-advanced-label">超时与重试</span>
          <span className="mf-notification-advanced-values">
            {form.timeoutSeconds} 秒 · 最多 {form.maxAttempts} 次
          </span>
          <Icon name="chevron-down" />
        </summary>
        <div className="mf-notification-form-grid">
          <div className="mf-notification-field">
            <label htmlFor={controlId("timeoutSeconds")}>请求超时（秒）</label>
            <input
              id={controlId("timeoutSeconds")}
              value={form.timeoutSeconds}
              disabled={locked}
              inputMode="decimal"
              {...issueAttributes("timeoutSeconds")}
              onChange={(event) =>
                onChange({ timeoutSeconds: event.target.value })
              }
              onBlur={() => onTouched("timeoutSeconds")}
            />
            {fieldError("timeoutSeconds")}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={controlId("maxAttempts")}>最大尝试次数</label>
            <input
              id={controlId("maxAttempts")}
              value={form.maxAttempts}
              disabled={locked}
              inputMode="numeric"
              {...issueAttributes("maxAttempts")}
              onChange={(event) =>
                onChange({ maxAttempts: event.target.value })
              }
              onBlur={() => onTouched("maxAttempts")}
            />
            {fieldError("maxAttempts")}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={controlId("baseRetrySeconds")}>
              基础重试间隔（秒）
            </label>
            <input
              id={controlId("baseRetrySeconds")}
              value={form.baseRetrySeconds}
              disabled={locked}
              inputMode="decimal"
              {...issueAttributes("baseRetrySeconds")}
              onChange={(event) =>
                onChange({ baseRetrySeconds: event.target.value })
              }
              onBlur={() => onTouched("baseRetrySeconds")}
            />
            {fieldError("baseRetrySeconds")}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={controlId("maxRetrySeconds")}>
              最大重试间隔（秒）
            </label>
            <input
              id={controlId("maxRetrySeconds")}
              value={form.maxRetrySeconds}
              disabled={locked}
              inputMode="decimal"
              {...issueAttributes("maxRetrySeconds")}
              onChange={(event) =>
                onChange({ maxRetrySeconds: event.target.value })
              }
              onBlur={() => onTouched("maxRetrySeconds")}
            />
            {fieldError("maxRetrySeconds")}
          </div>
        </div>
      </details>
    </div>
  );
}
