import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";
import { ScrollCue, useScrollMetrics } from "../../shared/ui/scroll-area";

/**
 * The configuration textarea stays the real native editor: selection, typing,
 * keyboard movement and manual resize keep working. The shared measured rails
 * follow the textarea's own scroll box instead of adding a second viewport.
 */
export function SettingsJsonTextarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const metrics = useScrollMetrics(ref, "both");
  useLayoutEffect(() => {
    // A programmatic value replacement can change overflow without a scroll
    // event; re-measure the same textarea after the commit.
    ref.current?.dispatchEvent(new Event("scroll"));
  }, [rest.value]);
  return (
    <div className="mf-settings-json-frame">
      <textarea
        {...rest}
        ref={ref}
        className={[className ?? "", "mf-scroll-native-hidden"]
          .filter((value) => value !== "")
          .join(" ")}
      />
      <ScrollCue metrics={metrics.x} axis="x" />
      <ScrollCue metrics={metrics.y} axis="y" />
    </div>
  );
}
