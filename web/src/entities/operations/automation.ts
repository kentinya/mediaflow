/**
 * Public Automation model entry point. Domain documents, previews, records,
 * inventory and action transports live in focused modules while existing
 * consumers keep this established import path.
 */
export { AutomationNormalizationError } from "./automation-normalize";
export * from "./automation-actions";
export * from "./automation-definitions";
export * from "./automation-inventory";
export * from "./automation-preview";
export * from "./automation-records";
