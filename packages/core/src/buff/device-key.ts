export * as BuffDeviceKey from "./device-key.js"

import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto"

/**
 * Ключ устройства (#366, #966): вход в аккаунт Buff привязан к этому компьютеру. Закрытый ключ
 * лежит в хранилище плагина, а не в учётных данных: их сведения уходят в настройки провайдера
 * (#370). Обновление входа подписывается этим ключом, так что токен обновления без него бесполезен.
 */

/** Где лежит ключ устройства: у каждого входа — свой. */
export const deviceSlot = (deviceID: string): string => `device:${deviceID}`

/** Новый ключ устройства: закрытый ключ PKCS#8 (хранится) и открытый ключ SPKI (уходит бэкенду). */
export function newDeviceKey(): { deviceKey: string; pubkey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" })
  return {
    deviceKey: pkcs8.toString("base64url"),
    pubkey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  }
}

/** Подпись обновления — байт в байт как developerPopMessage(deviceId, jti) на бэкенде. */
export function proof(deviceKey: string, deviceID: string, jti: string): string {
  const key = createPrivateKey({ key: Buffer.from(deviceKey, "base64url"), format: "der", type: "pkcs8" })
  return sign(null, Buffer.from(`developer-refresh:${deviceID}:${jti}`), key).toString("base64url")
}

/** Полезная нагрузка токена без проверки подписи: проверяет бэкенд. */
export function claims(token: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>
  } catch {
    return {}
  }
}
