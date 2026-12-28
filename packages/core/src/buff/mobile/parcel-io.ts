// Buff (#1212): HTTP-вызовы файлового шлюза со стороны компьютера; что в посылке и когда шлюз
// оставить в покое — дело общего кода (@buff/mobile-protocol, parcel.ts).
import type { ParcelIo } from "@buff/mobile-protocol"

/**
 * Соединения, оставленные про запас (#1296), умолкают вместе с сетью: каждое стоило бы своего ожидания.
 * Запас у Bun свой на каждый набор настроек TLS, поэтому после сбоя берётся следующий набор — запас
 * пуст, а новое соединение дальше служит всем, не открываясь заново на каждую часть файла. Отличается
 * только срок возобновления сеанса TLS (он с запасом больше жизни соединения): проверка та же.
 */
const SESSION_SEC = 300
const SETS = 1000

export function parcelIo(send: typeof fetch = fetch): ParcelIo {
  let failures = 0
  const ask = (method: string, url: string, token: string, body?: { type: string; content: Uint8Array | string }, signal?: AbortSignal, fresh = false) => {
    const at = failures
    return send(url, {
      method,
      ...(fresh ? { keepalive: false } : {}),
      ...(at ? { tls: { sessionTimeout: SESSION_SEC + (at % SETS) } } : {}),
      ...(signal ? { signal } : {}),
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": body.type } : {}) },
      ...(body ? { body: body.content as string | Uint8Array<ArrayBuffer> } : {}),
    }).catch((err: unknown) => {
      // Упавшие вместе — один сбой.
      if (failures === at) failures++
      throw err
    })
  }
  const status = async (answer: Promise<Response>) => {
    const res = await answer
    // Непрочитанный ответ держал бы соединение.
    await res.arrayBuffer()
    return { status: res.status }
  }
  return {
    put: (url, token, body, signal) =>
      status(ask("PUT", url, token, { type: "application/octet-stream", content: body }, signal)),
    post: (url, token, json, signal) =>
      status(ask("POST", url, token, { type: "application/json", content: JSON.stringify(json) }, signal)),
    del: (url, token) => status(ask("DELETE", url, token)),
    renew: () => void failures++,
    get: async (url, token, signal, heard, fresh) => {
      const res = await ask("GET", url, token, undefined, signal, fresh)
      const parts: Uint8Array[] = []
      for await (const part of res.body ?? []) {
        // Слова отказа — не байты посылки.
        if (res.ok) heard()
        parts.push(part)
      }
      return { status: res.status, bytes: new Uint8Array(Buffer.concat(parts)) }
    },
  }
}
