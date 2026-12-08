/**
 * The one Webhook form presented by the create, edit and editable copy cards.
 *
 * Every field of the design's form lives here: the identifier, the secret
 * environment reference, the HTTPS endpoint, the enablement switch, the four
 * subscription events and the collapsible timeout/retry block. The three cards
 * differ only in which fields may change and which commands their footer
 * offers, so they share this presentation and never fork the form markup.
 */

import { Icon } from "../../shared/ui/Icons";
import {
  notificationEventLabel,
  type WebhookFormField,
  type WebhookFormValues,
} from "./notification-presentation";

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
  return (
    <div className="mf-notification-form-fields">
      <div className="mf-notification-form-grid">
        {identifier.kind !== "hidden" && (
          <div className="mf-notification-field">
            <label htmlFor={fieldId("id")}>标识符</label>
            <input
              id={fieldId("id")}
              value={identifier.value}
              disabled={locked}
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
          <label htmlFor={fieldId("secret")}>密钥环境变量</label>
          <input
            id={fieldId("secret")}
            value={form.secretEnv}
            disabled={locked}
            maxLength={128}
            autoCapitalize="off"
            spellCheck={false}
            placeholder="如 WEBHOOK_SECRET"
            aria-invalid={fieldIssue("secretEnv") !== null}
            onChange={(event) => onChange({ secretEnv: event.target.value })}
            onBlur={() => onTouched("secretEnv")}
          />
          {fieldIssue("secretEnv") !== null && (
            <p className="mf-notification-field-error">
              {fieldIssue("secretEnv")}
            </p>
          )}
        </div>
      </div>
      <div className="mf-notification-field">
        <label htmlFor={fieldId("url")}>HTTPS 接收地址</label>
        <input
          id={fieldId("url")}
          value={form.url}
          disabled={locked}
          maxLength={2048}
          inputMode="url"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="https://notify.example.invalid/media"
          aria-invalid={fieldIssue("url") !== null}
          onChange={(event) => onChange({ url: event.target.value })}
          onBlur={() => onTouched("url")}
        />
        {fieldIssue("url") !== null && (
          <p className="mf-notification-field-error">{fieldIssue("url")}</p>
        )}
      </div>

      <fieldset className="mf-notification-event-fieldset">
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
        {fieldIssue("events") !== null && (
          <p className="mf-notification-field-error">{fieldIssue("events")}</p>
        )}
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
            <label htmlFor={fieldId("timeout")}>请求超时（秒）</label>
            <input
              id={fieldId("timeout")}
              value={form.timeoutSeconds}
              disabled={locked}
              inputMode="decimal"
              aria-invalid={fieldIssue("timeoutSeconds") !== null}
              onChange={(event) =>
                onChange({ timeoutSeconds: event.target.value })
              }
              onBlur={() => onTouched("timeoutSeconds")}
            />
            {fieldIssue("timeoutSeconds") !== null && (
              <p className="mf-notification-field-error">
                {fieldIssue("timeoutSeconds")}
              </p>
            )}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={fieldId("attempts")}>最大尝试次数</label>
            <input
              id={fieldId("attempts")}
              value={form.maxAttempts}
              disabled={locked}
              inputMode="numeric"
              aria-invalid={fieldIssue("maxAttempts") !== null}
              onChange={(event) =>
                onChange({ maxAttempts: event.target.value })
              }
              onBlur={() => onTouched("maxAttempts")}
            />
            {fieldIssue("maxAttempts") !== null && (
              <p className="mf-notification-field-error">
                {fieldIssue("maxAttempts")}
              </p>
            )}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={fieldId("base-retry")}>基础重试间隔（秒）</label>
            <input
              id={fieldId("base-retry")}
              value={form.baseRetrySeconds}
              disabled={locked}
              inputMode="decimal"
              aria-invalid={fieldIssue("baseRetrySeconds") !== null}
              onChange={(event) =>
                onChange({ baseRetrySeconds: event.target.value })
              }
              onBlur={() => onTouched("baseRetrySeconds")}
            />
            {fieldIssue("baseRetrySeconds") !== null && (
              <p className="mf-notification-field-error">
                {fieldIssue("baseRetrySeconds")}
              </p>
            )}
          </div>
          <div className="mf-notification-field">
            <label htmlFor={fieldId("max-retry")}>最大重试间隔（秒）</label>
            <input
              id={fieldId("max-retry")}
              value={form.maxRetrySeconds}
              disabled={locked}
              inputMode="decimal"
              aria-invalid={fieldIssue("maxRetrySeconds") !== null}
              onChange={(event) =>
                onChange({ maxRetrySeconds: event.target.value })
              }
              onBlur={() => onTouched("maxRetrySeconds")}
            />
            {fieldIssue("maxRetrySeconds") !== null && (
              <p className="mf-notification-field-error">
                {fieldIssue("maxRetrySeconds")}
              </p>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
