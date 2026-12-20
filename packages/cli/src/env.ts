import { Config } from "effect"

// Every environment variable the CLI reads, in one place. Consumers yield
// these instead of touching process.env so the full surface stays visible,
// typed, and redacted where secret.

// The opencode server password: sent by clients connecting to an explicit
// --server, and adopted by a manually run or standalone server. The legacy
// name is still honored.
export const password = Config.redacted("OPENCODE_PASSWORD").pipe(
  Config.orElse(() => Config.redacted("OPENCODE_SERVER_PASSWORD")),
  Config.withDefault(undefined),
)

// Buff (#510, #1176): the same credential may arrive under Buff's names — `buff-env.ts` copies them
// to upstream's, and both spellings stay out of what sessions and tools inherit.
const CREDENTIALS: ReadonlySet<string> = new Set([
  "OPENCODE_PASSWORD",
  "OPENCODE_SERVER_PASSWORD",
  "BUFF_PASSWORD",
  "BUFF_SERVER_PASSWORD",
])

export function session() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !CREDENTIALS.has(entry[0]),
    ),
  )
}

export function forgetCredentials() {
  for (const name of CREDENTIALS) delete process.env[name]
}

export * as Env from "./env"
