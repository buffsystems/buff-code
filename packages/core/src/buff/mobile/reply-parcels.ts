// Buff (#1210): a large reply past the relay — a chat's history, a long list. Asked for parcels, the
// computer leaves the reply sealed at the file gateway, as many parcels as it takes, and answers
// their names; the phone puts it together. A gateway that did not take one — the reply itself, as ever.
import { PARCEL_BYTES, type Parcels } from "@buff/mobile-protocol"
import { parcelOf } from "./offers.js"

export async function replyParcels(bytes: Uint8Array, parcels: Parcels, args: Record<string, unknown> = {}) {
  const parts = Array.from({ length: Math.ceil(bytes.length / PARCEL_BYTES) }, (_, n) =>
    bytes.subarray(n * PARCEL_BYTES, (n + 1) * PARCEL_BYTES),
  )
  const refs = await Promise.all(parts.map((part) => parcelOf(parcels, part, args)))
  return refs.every((ref) => ref !== null) ? { ok: true as const, reply_parcels: refs } : undefined
}
