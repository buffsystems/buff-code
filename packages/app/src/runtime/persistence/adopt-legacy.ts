// Buff (#1178): every window imports this module before anything that reads localStorage — some
// modules (the language, the theme) read it while they load.
import { adoptLegacyEntries } from "./legacy-names"

try {
  adoptLegacyEntries(localStorage)
} catch (error) {
  // Storage may be unavailable or full; the window still starts.
  console.warn("[persistence] could not move entries stored under the previous names", error)
}
