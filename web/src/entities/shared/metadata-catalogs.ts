export const multiCatalogProviderId = "javinfo-multi";
export const libreDmmProviderId = "libredmm";
export const libreDmmFallbackId = "libredmm-javinfo";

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

export function isLibreDmmProvider(providerId: unknown): boolean {
  return providerId === libreDmmProviderId || providerId === libreDmmFallbackId;
}

export function isExactCatalogProvider(providerId: unknown): boolean {
  return (
    isLibreDmmProvider(providerId) || Boolean(metadataCatalogLabel(providerId))
  );
}

export function metadataProviderLabel(providerId: string): string {
  if (providerId === libreDmmProviderId) return "LibreDMM";
  if (providerId === libreDmmFallbackId) return "LibreDMM → javinfo 多片库";
  const catalog = metadataCatalogLabel(providerId);
  return catalog ? `javinfo · ${catalog}` : providerId;
}

export function sourceCatalogLabel(source: string): string {
  if (source === libreDmmProviderId) return "LibreDMM";
  return (
    metadataCatalogLabel(
      source === "fanza" ? "javinfo" : `javinfo-${source}`,
    ) ?? source
  );
}
