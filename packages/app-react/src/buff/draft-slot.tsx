// Buff's strips on the new-session draft screen (#584); the same pieces the session
// composer mounts, see draft-strips.tsx.
// #847: lazySlot comes straight from its module — new-session/slots gathers this file eagerly.
import type { DraftSlot } from "../new-session/slots"
import { lazySlot } from "../react/lazy-slot"

const strips = () => import("./draft-strips")

export default [
  {
    slot: "above-composer",
    id: "buff-strips",
    ...lazySlot(strips, (module) => module.DraftStrips),
  },
] satisfies DraftSlot[]
