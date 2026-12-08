import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { bundleOf, cleanup, forgetShipIt, type Run, stage, stagingDir, swap } from "./mac-install"

// #1114: the update is put next to the app, on its own volume, and swapped in by renames — never moved off the volume,
// so a failed step leaves the app where it was.
const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function app(dir: string, name: string, marker: string) {
  const bundle = path.join(dir, name)
  mkdirSync(path.join(bundle, "Contents"), { recursive: true })
  writeFileSync(path.join(bundle, "Contents", "marker"), marker)
  return bundle
}

const marker = (bundle: string) => readFileSync(path.join(bundle, "Contents", "marker"), "utf8")

// The Mac tools as the code calls them: ditto unpacks «Buff Code.app» from the zip, codesign tells who signed what.
function tools(input?: { team?: string; nextTeam?: string; nextId?: string; version?: string; broken?: boolean }) {
  const calls: string[] = []
  const run: Run = async (command, args) => {
    calls.push([command, ...args].join(" "))
    // Inside Electron `fs` takes app.asar for a folder and cannot remove a bundle: removal is `rm -rf` (#1114).
    if (command === "rm") {
      args.slice(1).forEach((target) => rmSync(target, { recursive: true, force: true }))
      return { stdout: "", stderr: "" }
    }
    if (command === "ditto") {
      app(args[3]!, "Buff Code.app", "next")
      return { stdout: "", stderr: "" }
    }
    if (command === "codesign" && args[0] === "--verify") {
      if (input?.broken) throw new Error("a sealed resource is missing or invalid")
      return { stdout: "", stderr: "" }
    }
    if (command === "codesign") {
      const next = args.at(-1)!.includes(".update")
      const id = next ? (input?.nextId ?? "systems.buff.code") : "systems.buff.code"
      const team = next ? (input?.nextTeam ?? input?.team ?? "TEAM1") : (input?.team ?? "TEAM1")
      return { stdout: "", stderr: `Executable=/x\nIdentifier=${id}\nFormat=app bundle\nTeamIdentifier=${team}\n` }
    }
    if (command === "plutil") return { stdout: `${input?.version ?? "0.37.0"}\n`, stderr: "" }
    throw new Error(`unexpected ${command}`)
  }
  return { run, calls }
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "mac-install-"))
  roots.push(root)
  const bundle = app(root, "Buff Code.app", "current")
  return { root, bundle, zip: path.join(root, "update.zip") }
}

describe("mac install", () => {
  test("the bundle is found from the running executable", () => {
    expect(bundleOf("/Volumes/DATA/Buff Code.app/Contents/MacOS/Buff Code")).toBe("/Volumes/DATA/Buff Code.app")
    expect(bundleOf("/usr/local/bin/electron")).toBeUndefined()
  })

  test("staging unpacks next to the app and checks the signature, identity and version", async () => {
    const { bundle, zip } = setup()
    const { run, calls } = tools()
    const staged = await stage({ zip, bundle, version: "0.37.0", run })
    expect(path.dirname(staged)).toBe(stagingDir(bundle))
    expect(path.dirname(stagingDir(bundle))).toBe(path.dirname(bundle))
    expect(marker(staged)).toBe("next")
    expect(calls.slice(0, 2)).toEqual([`rm -rf ${stagingDir(bundle)}`, `ditto -x -k ${zip} ${stagingDir(bundle)}`])
    expect(calls).toContain(`codesign --verify --deep --strict ${staged}`)
    expect(marker(bundle)).toBe("current")
  })

  test("an update that is not ours, not intact or not the expected version is refused", async () => {
    const { bundle, zip } = setup()
    await expect(stage({ zip, bundle, version: "0.37.0", run: tools({ nextTeam: "OTHER" }).run })).rejects.toThrow()
    await expect(stage({ zip, bundle, version: "0.37.0", run: tools({ nextId: "com.other" }).run })).rejects.toThrow()
    await expect(stage({ zip, bundle, version: "0.37.0", run: tools({ broken: true }).run })).rejects.toThrow()
    await expect(stage({ zip, bundle, version: "0.37.0", run: tools({ version: "0.36.0" }).run })).rejects.toThrow()
    expect(marker(bundle)).toBe("current")
  })

  test("staging again replaces the update staged before", async () => {
    const { bundle, zip } = setup()
    const { run } = tools()
    const first = await stage({ zip, bundle, version: "0.37.0", run })
    writeFileSync(path.join(first, "Contents", "stale"), "x")
    const second = await stage({ zip, bundle, version: "0.37.0", run })
    expect(existsSync(path.join(second, "Contents", "stale"))).toBe(false)
  })

  test("an ad-hoc signed app takes any intact update with its identifier", async () => {
    const { bundle, zip } = setup()
    const staged = await stage({
      zip,
      bundle,
      version: "0.37.0",
      run: tools({ team: "not set", nextTeam: "TEAM1" }).run,
    })
    expect(marker(staged)).toBe("next")
  })

  test("the swap puts the update in place and keeps the previous app beside it until cleanup", async () => {
    const { bundle, zip } = setup()
    const staged = await stage({ zip, bundle, version: "0.37.0", run: tools().run })
    swap(bundle, staged)
    expect(marker(bundle)).toBe("next")
    expect(marker(path.join(stagingDir(bundle), "previous.app"))).toBe("current")
    await cleanup(bundle, tools().run)
    expect(existsSync(stagingDir(bundle))).toBe(false)
    expect(marker(bundle)).toBe("next")
  })

  test("when the update cannot be moved in, the app goes back where it was", async () => {
    const { bundle, zip } = setup()
    const staged = await stage({ zip, bundle, version: "0.37.0", run: tools().run })
    let calls = 0
    const rename = (from: string, to: string) => {
      calls++
      if (calls === 2) throw Object.assign(new Error("permission denied"), { code: "EPERM" })
      renameSync(from, to)
    }
    expect(() => swap(bundle, staged, rename)).toThrow("permission denied")
    expect(marker(bundle)).toBe("current")
  })

  test("a pending ShipIt install is forgotten, its log kept", async () => {
    const { root } = setup()
    const shipit = path.join(root, "Library", "Caches", "systems.buff.code.ShipIt")
    mkdirSync(path.join(shipit, "update.Abc123", "Buff Code.app"), { recursive: true })
    writeFileSync(path.join(shipit, "ShipItState.plist"), "state")
    writeFileSync(path.join(shipit, "ShipIt_stderr.log"), "log")
    await forgetShipIt(root, "systems.buff.code", tools().run)
    expect(existsSync(path.join(shipit, "ShipItState.plist"))).toBe(false)
    expect(existsSync(path.join(shipit, "update.Abc123"))).toBe(false)
    expect(existsSync(path.join(shipit, "ShipIt_stderr.log"))).toBe(true)
    await forgetShipIt(path.join(root, "nowhere"), "systems.buff.code", tools().run)
  })
})
