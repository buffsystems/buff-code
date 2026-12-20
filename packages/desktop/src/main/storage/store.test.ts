import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { adoptLegacyStore, createSettingsStore, legacyStoreAction } from "./store"

const dir = () => mkdtempSync(path.join(tmpdir(), "opencode-settings-"))

describe("settings store", () => {
  test("reads the tab-indented file electron-store wrote and rewrites it in the same shape", () => {
    const file = path.join(dir(), "opencode.settings")
    writeFileSync(file, JSON.stringify({ windowIds: ["a"], backgroundColor: "#121212" }, null, "\t"))
    const store = createSettingsStore(file)
    expect(store.get("windowIds")).toEqual(["a"])
    store.set("backgroundColor", "#ffffff")
    expect(readFileSync(file, "utf8")).toBe(
      JSON.stringify({ windowIds: ["a"], backgroundColor: "#ffffff" }, null, "\t"),
    )
    expect(createSettingsStore(file).get("backgroundColor")).toBe("#ffffff")
  })

  test("starts empty without a file and creates it on the first write", () => {
    const file = path.join(dir(), "nested", "opencode.updater")
    const store = createSettingsStore(file)
    expect(store.get("ready")).toBeUndefined()
    expect(existsSync(file)).toBe(false)
    store.set("ready", { version: "1.0.0" })
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ready: { version: "1.0.0" } })
    store.delete("ready")
    expect(store.get("ready")).toBeUndefined()
    expect(readFileSync(file, "utf8")).toBe("{}")
  })

  test("sets an unreadable file aside instead of failing", () => {
    const file = path.join(dir(), "opencode.settings")
    writeFileSync(file, "{ not json")
    const store = createSettingsStore(file)
    expect(store.get("anything")).toBeUndefined()
    expect(existsSync(`${file}.corrupt`)).toBe(true)
    store.set("firstLaunchOnboardingComplete", true)
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ firstLaunchOnboardingComplete: true })
  })

  test("rejects undefined like electron-store did", () => {
    const store = createSettingsStore(path.join(dir(), "opencode.settings"))
    expect(() => store.set("key", undefined)).toThrow(TypeError)
  })
})

// #1176: файлы настроек звались opencode.settings / opencode.updater — при обновлении они переезжают.
describe("settings files named after upstream", () => {
  const text = JSON.stringify({ windowIds: ["a"] }, null, "\t")

  test("the old file is taken over only when there is no new one", () => {
    expect(legacyStoreAction({ current: false, legacy: true })).toBe("adopt")
    expect(legacyStoreAction({ current: true, legacy: true })).toBe("keep")
    expect(legacyStoreAction({ current: true, legacy: false })).toBe("keep")
    expect(legacyStoreAction({ current: false, legacy: false })).toBe("keep")
  })

  test.each([
    ["buff.settings", "opencode.settings"],
    ["buff.updater", "opencode.updater"],
  ])("%s takes over what %s held", (name, legacy) => {
    const root = dir()
    writeFileSync(path.join(root, legacy), text)
    adoptLegacyStore(path.join(root, name))
    expect(existsSync(path.join(root, legacy))).toBe(false)
    expect(readFileSync(path.join(root, name), "utf8")).toBe(text)
    expect(createSettingsStore(path.join(root, name)).get("windowIds")).toEqual(["a"])
  })

  test("with both files the new one wins and the old one is left alone", () => {
    const root = dir()
    writeFileSync(path.join(root, "opencode.settings"), text)
    writeFileSync(path.join(root, "buff.settings"), JSON.stringify({ windowIds: ["b"] }))
    adoptLegacyStore(path.join(root, "buff.settings"))
    expect(readFileSync(path.join(root, "opencode.settings"), "utf8")).toBe(text)
    expect(createSettingsStore(path.join(root, "buff.settings")).get("windowIds")).toEqual(["b"])
  })

  test("a fresh profile and a file of another name are not touched", () => {
    const root = dir()
    adoptLegacyStore(path.join(root, "buff.settings"))
    expect(existsSync(path.join(root, "buff.settings"))).toBe(false)
    writeFileSync(path.join(root, "other.settings"), text)
    adoptLegacyStore(path.join(root, "other.settings"))
    expect(readFileSync(path.join(root, "other.settings"), "utf8")).toBe(text)
  })

  test("a profile directory that does not exist yet does not break the start", () => {
    expect(() => adoptLegacyStore(path.join(dir(), "missing", "buff.settings"))).not.toThrow()
  })
})
