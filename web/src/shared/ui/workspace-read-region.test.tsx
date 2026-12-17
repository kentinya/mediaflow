import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReadRegion } from "./workspace-read-region";

const cancel = vi.fn();
const animate = vi.fn(() => ({ cancel }));
const originalAnimate = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "animate",
);

function List({
  pending = false,
  scope = "inventory",
  rows = 0,
  slide = 0,
}: {
  pending?: boolean;
  scope?: string;
  rows?: number;
  slide?: number;
}) {
  return (
    <div
      className="mf-page-surface"
      data-page-transition="slide"
      style={{ insetBlockStart: `${slide}px` }}
    >
      <WorkspaceReadRegion
        pending={pending}
        scope={scope}
        title="正在读取清单"
        description="正在读取。"
      >
        {rows > 0 && (
          <div className="mf-workspace-list-surface">
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: rows }, (_, id) => (
                  <tr key={id}>
                    <td>{id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </WorkspaceReadRegion>
    </div>
  );
}

beforeEach(() => {
  animate.mockClear();
  cancel.mockClear();
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: animate,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalAnimate) {
    Object.defineProperty(Element.prototype, "animate", originalAnimate);
  } else {
    Reflect.deleteProperty(Element.prototype, "animate");
  }
});

describe("workspace list entrance", () => {
  it("slides the shared table frame on the first read and does not replay on append or reread", () => {
    const { rerender, container } = render(<List pending />);
    rerender(<List rows={2} />);
    expect(animate).toHaveBeenCalledOnce();
    const surface = container.querySelector(".mf-workspace-list-surface");
    expect(animate.mock.contexts[0]).toBe(surface);
    expect(surface?.querySelector("thead")).toBeInTheDocument();
    expect(surface?.querySelector("tbody")).toBeInTheDocument();
    expect(animate).toHaveBeenCalledWith(
      [{ insetBlockStart: "8px" }, { insetBlockStart: "0px" }],
      expect.objectContaining({ duration: 150 }),
    );
    rerender(<List rows={3} />);
    rerender(<List pending />);
    rerender(<List rows={2} />);
    expect(animate).toHaveBeenCalledOnce();
  });

  it("skips cached rows, but a different cold scope can enter once", () => {
    const { rerender } = render(<List rows={1} />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<List scope="other" pending />);
    rerender(<List scope="other" rows={1} />);
    expect(animate).toHaveBeenCalledOnce();
    rerender(<List scope="inventory" rows={1} />);
    expect(animate).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not start a second animation during the page slide", () => {
    const { rerender } = render(<List pending slide={16} />);
    rerender(<List rows={1} slide={6} />);
    rerender(<List rows={1} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it("does not animate an empty result or reduced motion", () => {
    const { rerender } = render(<List pending />);
    rerender(<List />);
    expect(animate).not.toHaveBeenCalled();
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
    rerender(<List scope="other" pending />);
    rerender(<List scope="other" rows={1} />);
    expect(animate).not.toHaveBeenCalled();
  });
});
