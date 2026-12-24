/** The four cross-Task recovery problem types, in display order. */
export const RUN_PROBLEM_TYPES = [
  "recognition",
  "metadata",
  "classification",
  "conflict",
] as const;
export type RunProblemType = (typeof RUN_PROBLEM_TYPES)[number];
