// #1176: `buff uninstall` убирает из профиля оболочки то, что дописал скрипт установки Buff
// (`buff/install`: «# Buff Code» и PATH с ~/.buff/bin), а не только строки установки апстрима.
import { expect, test } from "bun:test"
import { cleanShellConfig, companions, emptyAfter, removeCommand, sharedBin } from "../src/util/shell-path"

const bin = "/home/me/.buff/bin"

test("removes the PATH entry Buff's install script wrote", () => {
  const profile = ["alias ll='ls -l'", "", "# Buff Code", `export PATH="${bin}:$PATH"`, "export EDITOR=vim", ""]
  expect(cleanShellConfig(profile.join("\n"), bin)).toBe(["alias ll='ls -l'", "", "export EDITOR=vim", ""].join("\n"))
})

test("removes the entry of an install into another directory by that directory", () => {
  const custom = "/opt/tools/buff"
  const profile = ["# Buff Code", `export PATH="${custom}:$PATH"`, "export EDITOR=vim"]
  expect(cleanShellConfig(profile.join("\n"), custom)).toBe("export EDITOR=vim")
})

test("still removes the entries of an upstream install", () => {
  const profile = ["# opencode", "export PATH=/home/me/.opencode/bin:$PATH", "fish_add_path /home/me/.opencode/bin"]
  expect(cleanShellConfig(profile.join("\n"), bin)).toBe("")
})

test("leaves other lines alone, a comment without its PATH line too", () => {
  const profile = ["# Buff Code", "export EDITOR=vim", 'export PATH="/usr/local/bin:$PATH"', "# opencode", ""]
  expect(cleanShellConfig(profile.join("\n"), bin)).toBe(profile.join("\n"))
})

test("what the install script puts next to the binary does not make the directory shared", () => {
  expect(sharedBin(["buff", "buff-rg", "buff-git", "buff-plugins"], "buff")).toBe(false)
  expect(sharedBin(["buff.exe", "buff-rg.exe", "buff-git", "buff-plugins"], "buff.exe")).toBe(false)
  expect(sharedBin(["buff"], "buff")).toBe(false)
})

test("another program in the directory keeps its PATH entry", () => {
  expect(sharedBin(["buff", "buff-rg", "opencode"], "buff")).toBe(true)
})

// #1179: рядом с программой скрипт установки кладёт ripgrep, git и плагины — они уходят вместе с ней.
test("names what the install script put beside the binary, and nothing else", () => {
  expect(companions(["buff", "buff-rg", "buff-git", "buff-plugins", "notes.txt", "buff-other"])).toEqual([
    "buff-rg",
    "buff-git",
    "buff-plugins",
  ])
  expect(companions(["buff.exe", "buff-rg.exe"])).toEqual(["buff-rg.exe"])
  expect(companions(["buff"])).toEqual([])
})

test("the manual removal command suits the system's shell", () => {
  expect(removeCommand("/home/o'neil/.buff/bin/buff", "linux")).toBe("rm '/home/o'\\''neil/.buff/bin/buff'")
  expect(removeCommand("C:\\Users\\Иван Петров\\.buff\\bin\\buff.exe", "win32")).toBe(
    'del "C:\\Users\\Иван Петров\\.buff\\bin\\buff.exe"',
  )
})

test("only the install script's own folders are candidates for removal when empty", () => {
  expect(emptyAfter("/home/me/.buff/bin")).toEqual(["/home/me/.buff/bin", "/home/me/.buff"])
  expect(emptyAfter("/opt/tools/buff")).toEqual(["/opt/tools/buff"])
  expect(emptyAfter("/usr/local/bin")).toEqual(["/usr/local/bin"])
})
