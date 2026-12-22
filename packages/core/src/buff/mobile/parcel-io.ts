// Buff (#1212): HTTP-вызовы файлового шлюза со стороны компьютера; что в посылке и когда шлюз
// оставить в покое — дело общего кода (@buff/mobile-protocol, parcel.ts).
import type { ParcelIo } from "@buff/mobile-protocol"

export function parcelIo(send: typeof fetch = fetch): ParcelIo {
  const ask = (method: string, url: string, token: string, body?: { type: string; content: Uint8Array | string }) =>
    send(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": body.type } : {}) },
      ...(body ? { body: body.content as string | Uint8Array<ArrayBuffer> } : {}),
    })
  const status = async (answer: Promise<Response>) => {
    const res = await answer
    // Непрочитанный ответ держал бы соединение.
    await res.arrayBuffer()
    return { status: res.status }
  }
  return {
    put: (url, token, body) => status(ask("PUT", url, token, { type: "application/octet-stream", content: body })),
    post: (url, token, json) => status(ask("POST", url, token, { type: "application/json", content: JSON.stringify(json) })),
    del: (url, token) => status(ask("DELETE", url, token)),
    get: async (url, token) => {
      const res = await ask("GET", url, token)
      return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) }
    },
  }
}
