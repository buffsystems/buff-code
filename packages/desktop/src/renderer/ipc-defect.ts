/**
 * A handler's defect as the caller sees it (#1294): the handler's own words, which a toast shows to
 * the person. The bare «Desktop IPC handler failed» is left for a defect that says nothing.
 */
export function defectError(defect: unknown): Error {
  return new Error(words(defect) || "Desktop IPC handler failed", { cause: defect })
}

function words(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (typeof value !== "object" || value === null) return undefined
  return "message" in value && typeof value.message === "string" ? value.message : undefined
}
