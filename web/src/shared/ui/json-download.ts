/**
 * One file download for a bounded, secret-free JSON document.
 *
 * The browser only receives bytes the page already read; nothing is uploaded
 * and no credential enters the file. The object URL is released after the
 * anchor click so a repeated download never accumulates retained blobs.
 */
export function downloadJsonFile(filename: string, payload: unknown): void {
  downloadJsonText(filename, JSON.stringify(payload, null, 2));
}

export function downloadJsonText(filename: string, json: string): void {
  const blob = new Blob([json], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
