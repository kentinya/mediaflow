import { useEffect, useId } from "react";
import { Button } from "./Button";
import { ModalCardShell, useModalCardExit, useModalLayer } from "./modal-card";

export function ReadFailureCard({
  onClose,
  fallbackFocusId,
  scrollLock,
}: {
  readonly onClose: () => void;
  readonly fallbackFocusId?: string;
  readonly scrollLock?: boolean;
}) {
  const titleId = useId();
  const exit = useModalCardExit();
  const close = () => exit.beginClose(onClose);
  const layer = useModalLayer({
    onEscape: close,
    fallbackFocusId,
    scrollLock,
  });
  useEffect(() => {
    layer.layerRef.current
      ?.querySelector("button")
      ?.focus({ preventScroll: true });
  }, [layer.layerRef]);

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={false}
      title="读取失败"
      titleId={titleId}
      description={null}
      closeLabel={null}
      closeDisabled={exit.closing}
      onRequestClose={close}
      cardClassName="mf-read-failure-card"
      footer={
        <Button type="button" disabled={exit.closing} onClick={close}>
          关闭
        </Button>
      }
    />
  );
}
