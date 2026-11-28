import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppearancePanel } from "./AppearancePanel";
import { AppearanceProvider } from "./AppearanceProvider";
import { APPEARANCE_STORAGE_KEY } from "./appearance-model";
import { createAppearanceStore } from "./appearance-store";
import type { PrepareLocalImageResult } from "./appearance-image";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    storage: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => void values.delete(key),
      setItem: (key: string, value: string) => void values.set(key, value),
    } as unknown as Storage,
  };
}

const prepared: PrepareLocalImageResult = {
  ok: true,
  value: {
    data: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    source: { width: 640, height: 360 } as unknown as CanvasImageSource,
    name: "coast.jpg",
  },
};

function renderPanel(options?: {
  readonly storage?: () => Storage;
  readonly prepare?: () => Promise<PrepareLocalImageResult>;
}) {
  const { values, storage } = memoryStorage();
  const store = createAppearanceStore({
    storage: options?.storage ?? (() => storage),
    prepare: options?.prepare ?? (async () => prepared),
    decode: async () =>
      ({ width: 640, height: 360 }) as unknown as CanvasImageSource,
  });
  render(
    <AppearanceProvider store={store}>
      <AppearancePanel />
    </AppearanceProvider>,
  );
  return { store, values, storage };
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-appearance-scheme");
  document.documentElement.removeAttribute("data-appearance-scene");
});

describe("AppearancePanel", () => {
  it("shows both schemes, the four built-in backgrounds and the current pair", () => {
    renderPanel();
    expect(screen.getByRole("heading", { name: "外观设置" })).toBeVisible();
    for (const name of ["影院深色", "通透浅色"]) {
      expect(
        screen.getByRole("radio", { name: new RegExp(name) }),
      ).toBeVisible();
    }
    for (const name of ["雪山星空", "极光蓝湾", "暮色海岸", "无图纯色"]) {
      expect(
        screen.getByRole("radio", { name: new RegExp(name) }),
      ).toBeVisible();
    }
    expect(screen.getByRole("radio", { name: /影院深色/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /雪山星空/ })).toBeChecked();
    expect(screen.getByText("影院深色 · 雪山星空")).toBeVisible();
    expect(document.documentElement.dataset["appearanceScheme"]).toBe("dark");
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("snow");
  });

  it("applies scheme and background independently and persists them", async () => {
    const user = userEvent.setup();
    const { values } = renderPanel();
    await user.click(screen.getByRole("radio", { name: /通透浅色/ }));
    expect(document.documentElement.dataset["appearanceScheme"]).toBe("light");
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("snow");
    await user.click(screen.getByRole("radio", { name: /极光蓝湾/ }));
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("aurora");
    expect(document.documentElement.dataset["appearanceScheme"]).toBe("light");
    await waitFor(() =>
      expect(JSON.parse(values.get(APPEARANCE_STORAGE_KEY) ?? "null")).toEqual({
        v: 1,
        scheme: "light",
        scene: "aurora",
        image: null,
      }),
    );
  });

  it("retains one selected file and lets it be re-selected after a built-in", async () => {
    const user = userEvent.setup();
    const { values } = renderPanel();
    fireEvent.change(screen.getByLabelText("本地背景图片"), {
      target: {
        files: [new File(["x"], "coast.jpg", { type: "image/jpeg" })],
      },
    });
    expect(
      await screen.findByRole("radio", { name: /本地背景/ }),
    ).toBeChecked();
    expect(
      screen.getByText(
        "本地背景已保存在当前浏览器，仅在此浏览器生效，不会上传。",
      ),
    ).toBeVisible();
    expect(
      JSON.parse(values.get(APPEARANCE_STORAGE_KEY) ?? "null").image,
    ).toMatchObject({ name: "coast.jpg" });

    await user.click(screen.getByRole("radio", { name: /雪山星空/ }));
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("snow");
    await user.click(screen.getByRole("radio", { name: /本地背景/ }));
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("local");
    // Re-selecting never asks for a new file: the same retained image returns.
    expect(
      JSON.parse(values.get(APPEARANCE_STORAGE_KEY) ?? "null").image,
    ).toMatchObject({ name: "coast.jpg" });
  });

  it("keeps the current appearance and explains a rejected file", async () => {
    const user = userEvent.setup();
    renderPanel({
      prepare: async () => ({ ok: false, reason: "decode" }),
    });
    await user.click(screen.getByRole("radio", { name: /暮色海岸/ }));
    fireEvent.change(screen.getByLabelText("本地背景图片"), {
      target: {
        files: [new File(["x"], "broken.png", { type: "image/png" })],
      },
    });
    expect(
      await screen.findByText(
        "背景未更改。无法读取这张图片，请换一张 JPG、PNG 或 WebP 图片再试。",
      ),
    ).toBeVisible();
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("dusk");
    expect(screen.queryByRole("radio", { name: /本地背景/ })).toBeNull();
  });

  it("reports a storage write failure and still applies immediately", async () => {
    const user = userEvent.setup();
    const { storage } = memoryStorage();
    storage.setItem = () => {
      throw new Error("quota");
    };
    renderPanel({ storage: () => storage });
    await user.click(screen.getByRole("radio", { name: /极光蓝湾/ }));
    expect(
      await screen.findByText(/已立即应用，但当前浏览器未能保存外观/),
    ).toBeVisible();
    expect(
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene"),
    ).toBe("aurora");
  });

  it("restores both defaults and removes the retained local image", async () => {
    const user = userEvent.setup();
    const { values } = renderPanel();
    await user.click(screen.getByRole("radio", { name: /通透浅色/ }));
    fireEvent.change(screen.getByLabelText("本地背景图片"), {
      target: {
        files: [new File(["x"], "coast.jpg", { type: "image/jpeg" })],
      },
    });
    await screen.findByRole("radio", { name: /本地背景/ });
    await user.click(screen.getByRole("button", { name: "恢复默认外观" }));
    expect(
      screen.getByText("已恢复默认外观，并移除本浏览器保存的本地背景图片。"),
    ).toBeVisible();
    expect(screen.getByRole("radio", { name: /影院深色/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /雪山星空/ })).toBeChecked();
    expect(screen.queryByRole("radio", { name: /本地背景/ })).toBeNull();
    expect(document.documentElement.dataset["appearanceScheme"]).toBe("dark");
    expect(JSON.parse(values.get(APPEARANCE_STORAGE_KEY) ?? "null")).toEqual({
      v: 1,
      scheme: "dark",
      scene: "snow",
      image: null,
    });
  });
});
