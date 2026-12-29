export const multiCatalogProviderId = "javinfo-multi";

export const metadataCatalogLabels: Readonly<Record<string, string>> = {
  javinfo: "FANZA",
  "javinfo-javbus": "JavBus",
  "javinfo-javdb": "JavDB",
  "javinfo-javarch": "Javarch（FC2-PPV）",
  [multiCatalogProviderId]: "多片库",
};

export function metadataCatalogLabel(providerId: unknown): string | undefined {
  return typeof providerId === "string" &&
    Object.hasOwn(metadataCatalogLabels, providerId)
    ? metadataCatalogLabels[providerId]
    : undefined;
}

export function sourceCatalogLabel(source: string): string {
  return (
    metadataCatalogLabel(
      source === "fanza" ? "javinfo" : `javinfo-${source}`,
    ) ?? source
  );
}
