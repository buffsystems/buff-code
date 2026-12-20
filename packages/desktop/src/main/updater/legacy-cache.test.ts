import { expect, test } from "bun:test"
import { legacyUpdaterCache } from "./legacy-cache"

test("the old update cache is found where each system keeps it", () => {
  expect(
    legacyUpdaterCache("win32", { LOCALAPPDATA: "C:\\Users\\Иван Петров\\AppData\\Local" }, "C:\\Users\\Иван Петров"),
  ).toBe("C:\\Users\\Иван Петров\\AppData\\Local\\@opencodedesktop-updater")
  expect(legacyUpdaterCache("win32", {}, "C:\\Users\\me")).toBe(
    "C:\\Users\\me\\AppData\\Local\\@opencodedesktop-updater",
  )
  expect(legacyUpdaterCache("darwin", {}, "/Users/me")).toBe("/Users/me/Library/Caches/@opencodedesktop-updater")
  expect(legacyUpdaterCache("linux", {}, "/home/me")).toBe("/home/me/.cache/@opencodedesktop-updater")
  expect(legacyUpdaterCache("linux", { XDG_CACHE_HOME: "/data/cache" }, "/home/me")).toBe(
    "/data/cache/@opencodedesktop-updater",
  )
  expect(legacyUpdaterCache("freebsd", {}, "/home/me")).toBeUndefined()
})
