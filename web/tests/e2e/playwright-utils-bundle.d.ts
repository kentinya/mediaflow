/**
 * Playwright ships a PNG decoder in its internal utils bundle. Only the
 * screenshot-based contrast reader uses it; no production code imports this
 * module. The declaration keeps the e2e typecheck honest without re-declaring
 * the whole bundle.
 */
declare module "playwright-core/lib/utilsBundle" {
  export const PNG: {
    readonly sync: {
      readonly read: (buffer: Buffer) => {
        readonly width: number;
        readonly height: number;
        readonly data: Buffer;
      };
    };
  };
}
