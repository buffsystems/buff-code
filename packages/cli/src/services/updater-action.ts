export type Policy = "disable" | "notify" | "auto"
export type Action = "none" | "notify" | "auto"

const maximumComponent = "9007199254740991"
const versionPattern =
  /^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function action(current: string, latest: string, policy: Policy): Action {
  if (policy === "disable") return "none"
  const currentVersion = parseReleaseVersion(current)
  const latestVersion = parseReleaseVersion(latest)
  if (!currentVersion || !latestVersion || sameRelease(currentVersion, latestVersion)) return "none"
  // Buff (#1030): the channel moves only when a release is promoted, so a console installed straight
  // from a newer release sees an older number there — that is no update.
  if (stepBack(currentVersion, latestVersion)) return "none"
  return policy
}

type Release = NonNullable<ReturnType<typeof parseReleaseVersion>>

/** The numbering before #848: «2.0.11-buff.40». Every release since is «0.24.0» and up. */
const earlierNumbering = (version: Release) => version.prerelease[0] === "buff"

/**
 * Is `latest` an earlier release than `current`? Only the release number decides; a console still on
 * the earlier numbering is older than any release numbered the new way, though its number reads
 * larger (#848) — those must keep updating.
 */
function stepBack(current: Release, latest: Release) {
  if (earlierNumbering(current) !== earlierNumbering(latest)) return earlierNumbering(latest)
  const [a, b] = [current.core.split(".").map(BigInt), latest.core.split(".").map(BigInt)]
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i]! < a[i]!
  return false
}

export function parseReleaseVersion(input: string) {
  if (input.length > 256) return
  const match = input.trim().match(versionPattern)
  if (!match) return
  if ([match[1], match[2], match[3]].some(invalidComponent)) return
  if (
    match[4]
      ?.split(".")
      .some((identifier) => identifier.length > 1 && identifier.startsWith("0") && /^[0-9]+$/.test(identifier))
  )
    return
  return {
    major: match[1],
    core: `${match[1]}.${match[2]}.${match[3]}`,
    prerelease: match[4]?.split(".") ?? [],
  }
}

function sameRelease(current: NonNullable<ReturnType<typeof parseReleaseVersion>>, latest: typeof current) {
  if (current.core !== latest.core || current.prerelease.length !== latest.prerelease.length) return false
  return current.prerelease.every((identifier, index) => {
    const other = latest.prerelease[index]
    if (identifier === other) return true
    // semver compares oversized numeric prerelease identifiers after numeric coercion.
    return /^[0-9]+$/.test(identifier) && /^[0-9]+$/.test(other) && Number(identifier) === Number(other)
  })
}

function invalidComponent(value: string) {
  if (value.length > 1 && value.startsWith("0")) return true
  if (value.length !== maximumComponent.length) return value.length > maximumComponent.length
  return value > maximumComponent
}
