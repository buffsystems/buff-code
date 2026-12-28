// Buff (#1296): посылка, названная раньше, чем она дошла до шлюза. Телефон начинает её забирать сразу
// — шлюз придержит его запрос, — а если она запаздывает, спрашивает у компьютера, дойдёт ли она
// (`parcel.given`).
import type { ParcelRef, Parcels } from "@buff/mobile-protocol"

/** О скольких последних посылках помнить: телефон спрашивает про те, что забирает сейчас. */
const KEPT = 200
const offered = new Map<string, Promise<boolean>>()

/** Посылка с этими байтами: телефону, который умеет ждать (`early`), — сразу, остальным — когда она уже там. */
export async function parcelOf(
  parcels: Parcels,
  bytes: Uint8Array,
  args: Record<string, unknown>,
): Promise<ParcelRef | null> {
  if (args.early !== true) return parcels.give(bytes)
  const offer = await parcels.offer(bytes)
  if (!offer) return null
  offered.set(offer.ref.id, offer.given)
  for (const old of offered.keys()) {
    if (offered.size <= KEPT) break
    offered.delete(old)
  }
  return offer.ref
}

/** Дошла ли посылка до шлюза; о неизвестной ждать нечего. */
export const parcelGiven = (id: unknown): Promise<boolean> => offered.get(String(id)) ?? Promise.resolve(false)
