import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  decodeRetainedImage,
  prepareLocalImage,
} from "../../features/appearance/appearance-image";

const AVATAR_CHANGE = "mediaflow:account-avatar-change";

function storageKey(accountId: string) {
  return `mediaflow.account-avatar.v1.${accountId}`;
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(AVATAR_CHANGE, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(AVATAR_CHANGE, notify);
  };
}

function readAvatar(accountId: string | undefined) {
  if (!accountId) return null;
  try {
    return window.localStorage.getItem(storageKey(accountId));
  } catch {
    return null;
  }
}

export function useAccountAvatar(accountId: string | undefined) {
  const data = useSyncExternalStore(
    subscribe,
    () => readAvatar(accountId),
    () => null,
  );
  const selection = useMemo(() => ({ accountId, data }), [accountId, data]);
  const [decoded, setDecoded] = useState<{
    selection: typeof selection;
    image: ImageBitmap;
  } | null>(null);

  useEffect(() => {
    if (selection.data === null) return;
    let current = true;
    let image: ImageBitmap | null = null;
    void decodeRetainedImage(selection.data).then((result) => {
      image = result;
      if (!current) {
        image?.close();
      } else if (image !== null) {
        setDecoded({ selection, image });
      }
    });
    return () => {
      current = false;
      image?.close();
    };
  }, [selection]);

  return {
    hasAvatar: data !== null,
    image: decoded?.selection === selection ? decoded.image : null,
  };
}

export async function prepareAvatar(
  file: File,
): Promise<{ data: string } | { error: string }> {
  const prepared = await prepareLocalImage(file, 256).catch(() => null);
  if (prepared?.ok) return { data: prepared.value.data };
  switch (prepared?.reason) {
    case "type":
      return { error: "请选择 JPG、PNG 或 WebP 图片。" };
    case "size":
      return { error: "头像图片不能超过 15 MiB。" };
    case "resolution":
      return { error: "图片分辨率过高，请选一张较小的图片。" };
    default:
      return { error: "无法读取这张图片，请换一张再试。" };
  }
}

export function writeAccountAvatar(accountId: string, data: string | null) {
  const key = storageKey(accountId);
  if (data === null) {
    window.localStorage.removeItem(key);
  } else {
    window.localStorage.setItem(key, data);
  }
  window.dispatchEvent(new Event(AVATAR_CHANGE));
}
