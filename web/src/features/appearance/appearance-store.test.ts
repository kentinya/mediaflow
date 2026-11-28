import { describe, expect, it, vi } from "vitest";
import { APPEARANCE_STORAGE_KEY } from "./appearance-model";
import { createAppearanceStore } from "./appearance-store";
import type { PrepareLocalImageResult } from "./appearance-image";

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(APPEARANCE_STORAGE_KEY, initial);
  const storage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, value),
  } as unknown as Storage;
  return { storage, values };
}

const prepared: PrepareLocalImageResult = {
  ok: true,
  value: {
    data: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    source: { width: 1920, height: 1080 } as unknown as CanvasImageSource,
    name: "coast.jpg",
  },
};

function canvasSource() {
  return { width: 1920, height: 1080 } as unknown as CanvasImageSource;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function storedRecord(values: Map<string, string>) {
  const raw = values.get(APPEARANCE_STORAGE_KEY);
  return raw === undefined ? null : JSON.parse(raw);
}

describe("appearance store", () => {
  it("applies the documented default and persists scheme independently", () => {
    const { storage, values } = memoryStorage();
    const apply = vi.fn();
    const store = createAppearanceStore({
      storage: () => storage,
      applyDocument: apply,
    });
    store.ensureInitialized();
    expect(store.getSnapshot()).toMatchObject({
      scheme: "dark",
      scene: "snow",
      imageStatus: "none",
      notice: null,
    });
    expect(apply).toHaveBeenLastCalledWith("dark", "snow");

    store.selectScheme("light");
    expect(apply).toHaveBeenLastCalledWith("light", "snow");
    expect(storedRecord(values)).toEqual({
      v: 1,
      scheme: "light",
      scene: "snow",
      image: null,
    });
  });

  it("changes the background without changing the scheme", () => {
    const { storage, values } = memoryStorage();
    const store = createAppearanceStore({ storage: () => storage });
    store.ensureInitialized();
    store.selectScheme("light");
    store.selectScene("dusk");
    expect(store.getSnapshot()).toMatchObject({
      scheme: "light",
      scene: "dusk",
    });
    expect(storedRecord(values)).toMatchObject({
      scheme: "light",
      scene: "dusk",
    });
  });

  it("reports a write failure as applied-only, never as saved", () => {
    const { storage } = memoryStorage();
    storage.setItem = () => {
      throw new Error("quota");
    };
    const store = createAppearanceStore({ storage: () => storage });
    store.ensureInitialized();
    store.selectScene("aurora");
    expect(store.getSnapshot().scene).toBe("aurora");
    expect(store.getSnapshot().notice?.tone).toBe("warning");
    expect(store.getSnapshot().notice?.text).toContain("刷新后可能");
  });

  it("falls back to the default when the stored record cannot be read", () => {
    const { storage } = memoryStorage();
    storage.getItem = () => {
      throw new Error("denied");
    };
    const store = createAppearanceStore({ storage: () => storage });
    store.ensureInitialized();
    expect(store.getSnapshot()).toMatchObject({
      scheme: "dark",
      scene: "snow",
    });
    expect(store.getSnapshot().notice?.text).toContain("无法读取");
  });

  it("never adopts an unreadable record", () => {
    const { storage, values } = memoryStorage(
      JSON.stringify({ v: 1, scheme: "light", scene: "forest" }),
    );
    const store = createAppearanceStore({ storage: () => storage });
    store.ensureInitialized();
    expect(store.getSnapshot()).toMatchObject({
      scheme: "dark",
      scene: "snow",
    });
    expect(store.getSnapshot().notice?.text).toContain("无法识别");
    expect(values.has(APPEARANCE_STORAGE_KEY)).toBe(false);
  });

  it("retains one file, switches to it and resets both defaults", async () => {
    const { storage, values } = memoryStorage();
    const store = createAppearanceStore({
      storage: () => storage,
      prepare: async () => prepared,
      decode: async () => canvasSource(),
    });
    store.ensureInitialized();
    await store.chooseFile(
      new File(["x"], "coast.jpg", { type: "image/jpeg" }),
    );
    expect(store.getSnapshot()).toMatchObject({
      scene: "local",
      imageStatus: "ready",
      retainedImage: { name: "coast.jpg" },
    });
    expect(store.getSnapshot().notice?.tone).toBe("success");
    expect(storedRecord(values).image).toMatchObject({ name: "coast.jpg" });

    store.selectScene("plain");
    expect(store.getSnapshot().scene).toBe("plain");
    expect(store.getSnapshot().retainedImage).not.toBeNull();
    store.selectRetainedScene();
    expect(store.getSnapshot().scene).toBe("local");

    store.reset();
    expect(store.getSnapshot()).toMatchObject({
      scheme: "dark",
      scene: "snow",
      retainedImage: null,
      image: null,
    });
    expect(store.getSnapshot().notice?.tone).toBe("success");
    expect(storedRecord(values)).toMatchObject({
      scheme: "dark",
      scene: "snow",
      image: null,
    });
  });

  it("reports a rejected file without changing the current appearance", async () => {
    const { storage } = memoryStorage();
    const store = createAppearanceStore({
      storage: () => storage,
      prepare: async () => ({ ok: false, reason: "size" }),
    });
    store.ensureInitialized();
    store.selectScene("aurora");
    await store.chooseFile(new File(["x"], "huge.jpg", { type: "image/jpeg" }));
    expect(store.getSnapshot().scene).toBe("aurora");
    expect(store.getSnapshot().notice).toMatchObject({
      tone: "error",
    });
    expect(store.getSnapshot().notice?.text).toContain("15 MB");
  });

  it("discards a file decode that finishes after a reset", async () => {
    const { storage, values } = memoryStorage();
    const pending = deferred<PrepareLocalImageResult>();
    const store = createAppearanceStore({
      storage: () => storage,
      prepare: () => pending.promise,
    });
    store.ensureInitialized();
    const choosing = store.chooseFile(
      new File(["x"], "slow.jpg", { type: "image/jpeg" }),
    );
    store.reset();
    pending.resolve(prepared);
    await choosing;
    expect(store.getSnapshot()).toMatchObject({
      scene: "snow",
      retainedImage: null,
      image: null,
    });
    expect(storedRecord(values).image).toBeNull();
  });

  it("keeps the newer file when an older decode finishes late", async () => {
    const { storage } = memoryStorage();
    const older = deferred<PrepareLocalImageResult>();
    const newer = deferred<PrepareLocalImageResult>();
    const queue = [older.promise, newer.promise];
    const store = createAppearanceStore({
      storage: () => storage,
      prepare: () => queue.shift() as Promise<PrepareLocalImageResult>,
    });
    store.ensureInitialized();
    const first = store.chooseFile(
      new File(["a"], "old.jpg", { type: "image/jpeg" }),
    );
    const second = store.chooseFile(
      new File(["b"], "new.jpg", { type: "image/jpeg" }),
    );
    newer.resolve({
      ok: true,
      value: {
        data: "data:image/jpeg;base64,/9j/NEW=",
        source: canvasSource(),
        name: "new.jpg",
      },
    });
    await second;
    older.resolve({
      ok: true,
      value: {
        data: "data:image/jpeg;base64,/9j/OLD=",
        source: canvasSource(),
        name: "old.jpg",
      },
    });
    await first;
    expect(store.getSnapshot().retainedImage?.name).toBe("new.jpg");
  });

  it("keeps a newer built-in scene chosen while the file was decoding", async () => {
    const { storage, values } = memoryStorage();
    const pending = deferred<PrepareLocalImageResult>();
    const store = createAppearanceStore({
      storage: () => storage,
      prepare: () => pending.promise,
      decode: async () => canvasSource(),
    });
    store.ensureInitialized();
    const choosing = store.chooseFile(
      new File(["x"], "coast.jpg", { type: "image/jpeg" }),
    );
    store.selectScene("dusk");
    pending.resolve(prepared);
    await choosing;
    expect(store.getSnapshot()).toMatchObject({
      scene: "dusk",
      imageStatus: "ready",
      retainedImage: { name: "coast.jpg" },
    });
    expect(storedRecord(values)).toMatchObject({ scene: "dusk" });
    expect(storedRecord(values).image).toMatchObject({ name: "coast.jpg" });
  });

  it("reads a built-in scene together with the retained local image", async () => {
    const { storage, values } = memoryStorage(
      JSON.stringify({
        v: 1,
        scheme: "light",
        scene: "aurora",
        image: { data: "data:image/jpeg;base64,/9j/KEPT=", name: "kept.jpg" },
      }),
    );
    const store = createAppearanceStore({
      storage: () => storage,
      decode: async () => canvasSource(),
    });
    store.ensureInitialized();
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({
        scheme: "light",
        scene: "aurora",
        imageStatus: "ready",
        retainedImage: { name: "kept.jpg" },
      }),
    );
    expect(store.getSnapshot().notice).toBeNull();
    store.selectRetainedScene();
    expect(store.getSnapshot().scene).toBe("local");
    expect(storedRecord(values)).toMatchObject({
      scheme: "light",
      scene: "local",
      image: { name: "kept.jpg" },
    });
  });

  it("falls back readably when the retained image cannot be decoded", async () => {
    const { storage } = memoryStorage(
      JSON.stringify({
        v: 1,
        scheme: "light",
        scene: "local",
        image: { data: "data:image/jpeg;base64,/9j/BROKEN=", name: "x.jpg" },
      }),
    );
    const store = createAppearanceStore({
      storage: () => storage,
      decode: async () => null,
    });
    store.ensureInitialized();
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({
        scheme: "light",
        scene: "local",
        imageStatus: "unreadable",
        image: null,
      }),
    );
    expect(store.getSnapshot().notice?.text).toContain("无法读取");
    store.reset();
    expect(store.getSnapshot()).toMatchObject({
      scheme: "dark",
      scene: "snow",
    });
  });

  it("ignores a startup decode that resolves after the operator resets", async () => {
    const { storage } = memoryStorage(
      JSON.stringify({
        v: 1,
        scheme: "dark",
        scene: "local",
        image: { data: "data:image/jpeg;base64,/9j/SLOW=", name: "x.jpg" },
      }),
    );
    const pending = deferred<CanvasImageSource | null>();
    const store = createAppearanceStore({
      storage: () => storage,
      decode: () => pending.promise,
    });
    store.ensureInitialized();
    store.reset();
    pending.resolve(canvasSource());
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({
      scene: "snow",
      image: null,
    });
  });
});
