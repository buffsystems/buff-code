// Buff (#1178): the window kept its state under upstream's names — `opencode.global.dat:…`,
// `opencode-color-scheme`, `opencode:notification-…`. The names are Buff's now; what an earlier
// version stored moves over once, so tabs, drafts and the theme survive the update.

const LEGACY = /^opencode(?=[.:-])/

export function isLegacyName(name: string) {
  return LEGACY.test(name)
}

export function currentName(name: string) {
  return name.replace(LEGACY, "buff")
}

/** Move every entry still under an upstream name. An entry already under the new name wins. */
export function adoptLegacyEntries(storage: Storage) {
  const legacy = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
    (name): name is string => name !== null && isLegacyName(name),
  )
  for (const name of legacy) {
    const value = storage.getItem(name)
    if (value === null) continue
    // Removed before it is written again: near the quota both copies would not fit.
    storage.removeItem(name)
    if (storage.getItem(currentName(name)) !== null) continue
    try {
      storage.setItem(currentName(name), value)
    } catch (error) {
      // The value fitted under the old name a moment ago; the next start tries again.
      storage.setItem(name, value)
      throw error
    }
  }
}
