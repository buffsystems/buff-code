export * as MacInstall from "./mac-install"

import { mkdir, readdir } from "node:fs/promises"
import { renameSync } from "node:fs"
import path from "node:path"

/**
 * The macOS update without Squirrel's ShipIt (#1114). ShipIt moved the app off its volume into a temporary folder and,
 * when it could not write the update back (an app on an external disk), could not restore it either: the app was
 * gone. Here everything stays on the app's own volume — the update is unpacked next to the app and checked there, and
 * the swap is two renames that are undone if the second fails. Removal goes through `rm -rf`: Electron's `fs` takes
 * `app.asar` for a folder, and a recursive remove of an app bundle fails inside the app.
 */
export type Run = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

/** «/Volumes/DATA/Buff Code.app/Contents/MacOS/Buff Code» → «/Volumes/DATA/Buff Code.app». */
export function bundleOf(executable: string) {
  const end = executable.indexOf(".app/Contents/")
  return end < 0 ? undefined : executable.slice(0, end + ".app".length)
}

/** The hidden folder beside the app where the update is unpacked and the previous app is set aside. */
export function stagingDir(bundle: string) {
  return path.join(path.dirname(bundle), `.${path.basename(bundle)}.update`)
}

/** Unpack the downloaded zip next to the app and check it is the same app, intact and of the expected version. */
export async function stage(input: { zip: string; bundle: string; version: string; run: Run }) {
  const dir = stagingDir(input.bundle)
  await input.run("rm", ["-rf", dir])
  await mkdir(dir)
  await input.run("ditto", ["-x", "-k", input.zip, dir])
  const apps = (await readdir(dir)).filter((name) => name.endsWith(".app"))
  if (apps.length !== 1) throw new Error(`The update holds ${apps.length} apps`)
  const staged = path.join(dir, apps[0]!)
  await verify(staged, input.bundle, input.version, input.run)
  return staged
}

async function verify(staged: string, bundle: string, version: string, run: Run) {
  await run("codesign", ["--verify", "--deep", "--strict", staged])
  const [next, current] = await Promise.all([signer(staged, run), signer(bundle, run)])
  if (next.id !== current.id) throw new Error(`The update is ${next.id}, not ${current.id}`)
  // An ad-hoc signed app (a local build) has no team to hold the update to.
  if (current.team && next.team !== current.team) throw new Error("The update is signed by another team")
  const plist = path.join(staged, "Contents", "Info.plist")
  const { stdout } = await run("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist])
  if (stdout.trim() !== version) throw new Error(`The update is ${stdout.trim()}, not ${version}`)
}

async function signer(app: string, run: Run) {
  const { stderr } = await run("codesign", ["-dv", "--verbose=2", app])
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(stderr)?.[1]?.trim()
  const team = field("TeamIdentifier")
  return { id: field("Identifier"), team: team === "not set" ? undefined : team }
}

/** Put the staged update in place of the app; the previous app waits in the staging folder until `cleanup`. */
export function swap(bundle: string, staged: string, rename: (from: string, to: string) => void = renameSync) {
  const previous = path.join(stagingDir(bundle), "previous.app")
  rename(bundle, previous)
  try {
    rename(staged, bundle)
  } catch (error) {
    rename(previous, bundle)
    throw error
  }
}

/** Remove what an earlier launch left beside the app: an unfinished update or the app it replaced. */
export async function cleanup(bundle: string, run: Run) {
  await run("rm", ["-rf", stagingDir(bundle)])
}

/** Drop an install ShipIt still holds from an earlier version, so a later quit never runs it; its logs stay. */
export async function forgetShipIt(home: string, bundleId: string, run: Run) {
  const dir = path.join(home, "Library", "Caches", `${bundleId}.ShipIt`)
  const entries = await readdir(dir).catch(() => [])
  const pending = entries.filter((name) => name === "ShipItState.plist" || name.startsWith("update."))
  if (pending.length) await run("rm", ["-rf", ...pending.map((name) => path.join(dir, name))])
}
