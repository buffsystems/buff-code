/**
 * A request as the main process reads it (#1094). Its JSON codec takes an optional field as an
 * absent key, and `undefined` survives the structured clone as a value it rejects — the call dies
 * as «Desktop IPC handler failed». So keys holding `undefined` are dropped, at any depth of plain
 * objects; bytes, arrays and every other value pass as they are.
 */
export function wirePayload(value: unknown): unknown {
  if (value === undefined) return null
  if (Array.isArray(value)) return value.map(wirePayload)
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, wirePayload(item)]),
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
