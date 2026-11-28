import type { ReactNode } from "react";

/**
 * One title-card composition for every titled main page.
 *
 * The page keeps its established semantic heading level and legacy surface
 * class (Files, Rules, task center or System Settings); this component only
 * supplies the shared copy/actions arrangement. The action wrapper uses the
 * caller's existing class names so current selectors and button focus order do
 * not change.
 */
export function PageHeader({
  title,
  titleId,
  tabIndex,
  description,
  headingLevel = 2,
  className,
  actionsClassName,
  actions,
}: {
  readonly title: string;
  readonly titleId?: string;
  readonly tabIndex?: number;
  readonly description?: string;
  readonly headingLevel?: 1 | 2;
  readonly className: string;
  readonly actionsClassName?: string;
  readonly actions?: ReactNode;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const actionClasses = ["mf-page-header-actions", actionsClassName ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <header className={`${className} mf-page-header`}>
      <div className="mf-page-header-copy">
        <Heading id={titleId} tabIndex={tabIndex}>
          {title}
        </Heading>
        {description === undefined ? null : <p>{description}</p>}
      </div>
      {actions === undefined ? null : (
        <div className={actionClasses}>{actions}</div>
      )}
    </header>
  );
}
