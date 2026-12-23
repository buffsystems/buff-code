// Whether the person closed the offer to sign in (#1238): then it does not come back — the sign-in
// stays in the settings and in the model picker.

import { createStore } from "../../core/store"

const KEY = "buff.sign-in-offer.closed"

function saved() {
  try {
    return localStorage.getItem(KEY) === "true"
  } catch {
    return false
  }
}

export const offerClosed = createStore(saved())

export function closeOffer() {
  offerClosed.set(() => true)
  try {
    localStorage.setItem(KEY, "true")
  } catch {
    // Without storage the offer is back on the next launch.
  }
}
