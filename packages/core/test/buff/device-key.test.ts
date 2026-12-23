// Ключ устройства (#366, #966): им подписывается обновление входа.
import { createPublicKey, verify } from "node:crypto"
import { expect, test } from "bun:test"
import { BuffDeviceKey } from "@opencode/core/buff/device-key"

const publicKey = (pubkey: string) =>
  createPublicKey({ key: Buffer.from(pubkey, "base64url"), format: "der", type: "spki" })

test("the refresh proof is signed by the device's own key, in the backend's words", () => {
  const pair = BuffDeviceKey.newDeviceKey()
  const signature = Buffer.from(BuffDeviceKey.proof(pair.deviceKey, "dev_1", "r1"), "base64url")
  const said = Buffer.from("developer-refresh:dev_1:r1")
  expect(verify(null, said, publicKey(pair.pubkey), signature)).toBe(true)
  expect(verify(null, said, publicKey(BuffDeviceKey.newDeviceKey().pubkey), signature)).toBe(false)
})

test("a token's claims are read without checking it; a broken token has none", () => {
  const token = `x.${Buffer.from(JSON.stringify({ sub: "ivan", jti: "r1" })).toString("base64url")}.y`
  expect(BuffDeviceKey.claims(token)).toEqual({ sub: "ivan", jti: "r1" })
  expect(BuffDeviceKey.claims("broken")).toEqual({})
})
