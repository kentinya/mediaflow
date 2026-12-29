export const metadataCatalogLabels: Readonly<Record<string, string>> = {
  javinfo: "FANZA",
  "javinfo-javbus": "JavBus",
  "javinfo-javdb": "JavDB",
  "javinfo-javarch": "Javarch（FC2-PPV）",
};

export function metadataCatalogLabel(providerId: unknown): string | undefined {
  return typeof providerId === "string" &&
    Object.hasOwn(metadataCatalogLabels, providerId)
    ? metadataCatalogLabels[providerId]
    : undefined;
}
