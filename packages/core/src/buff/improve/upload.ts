// Buff (#1237): файл чата — в файловый шлюз по HTTP, кусками; склад забирает его оттуда сам и
// говорит «принят», когда записал. Мимо ретранслятора: по нему идут только короткие команды.
import { randomBytes } from "node:crypto"

/** Отказ принять: чат остаётся в очереди до следующей попытки. */
export class NotAccepted extends Error {}

export type Ask = (body: Record<string, unknown>) => Promise<Record<string, unknown>>

export interface UploadPorts {
  /** Где `/files` (`filesBase`). */
  readonly base: string
  /** Токен машины на шлюзе; его срок — минуты, поэтому берётся на каждый запрос. */
  token(): string | null
  ask: Ask
  fetch: typeof fetch
  sleep(ms: number): Promise<void>
}

const PIECE_WAIT_MS = 120_000
const TRIES = 3
const POLL_MS = 1_000

async function http(ports: UploadPorts, method: string, path: string, body: Uint8Array | string): Promise<void> {
  let said = ""
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) await ports.sleep(POLL_MS * 2 ** attempt)
    const token = ports.token()
    if (!token) {
      said = "not connected"
      continue
    }
    try {
      const res = await ports.fetch(`${ports.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": typeof body === "string" ? "application/json" : "application/octet-stream",
        },
        body: body as string | Uint8Array<ArrayBuffer>,
        signal: AbortSignal.timeout(PIECE_WAIT_MS),
      })
      const text = await res.text()
      if (res.ok) return
      // Ответ на прошлую попытку потерялся, а файл уже собран: дальше скажет склад.
      if (attempt && res.status === 409) return
      said = `${res.status} ${text.slice(0, 200)}`
      // Диск шлюза полон или шлюз закрыт: повторять тут же незачем.
      if (res.status === 507 || res.status === 503) break
    } catch (err) {
      said = String(err)
    }
  }
  throw new NotAccepted(`file gateway: ${said}`)
}

/** Передать файл и дождаться, пока склад его примет. */
export async function upload(ports: UploadPorts, sha: string, bytes: Uint8Array, piece: number): Promise<void> {
  const id = randomBytes(16).toString("base64url")
  const pieces = Math.max(1, Math.ceil(bytes.length / piece))
  for (let n = 0; n < pieces; n++)
    await http(ports, "PUT", `/files/${id}/${n}`, bytes.subarray(n * piece, (n + 1) * piece))
  await http(ports, "POST", `/files/${id}/done`, JSON.stringify({ pieces, size: bytes.length }))
  for (;;) {
    const got = await ports.ask({ act: "fetch", file: id, sha, size: bytes.length })
    if (got.state === "stored") return
    if (got.state !== "fetching") throw new NotAccepted(`warehouse: ${String(got.reason ?? got.state)}`)
    await ports.sleep(POLL_MS)
  }
}
