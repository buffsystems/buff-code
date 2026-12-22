// #1210: on Windows no file of a project was «inside» it — the check looked for `/` — so the
// machine refused every picture's preview and the phone showed cards instead of pictures.
import path from "node:path"
import { expect, test } from "bun:test"
import { within } from "../../src/buff/mobile/api-kit"

test("a file of a Windows folder is inside it; a neighbour, a parent and another drive are not", () => {
  const folder = "C:\\NX for Claude next lvl"
  expect(within(folder, `${folder}\\01_до_после.png`, path.win32)).toBe(true)
  expect(within(folder, `${folder}\\renders\\02.png`, path.win32)).toBe(true)
  expect(within(folder, folder, path.win32)).toBe(true)
  expect(within(folder, `${folder} 2\\02.png`, path.win32)).toBe(false)
  expect(within(folder, "C:\\secret.png", path.win32)).toBe(false)
  expect(within(folder, "D:\\secret.png", path.win32)).toBe(false)
})

test("a POSIX folder: the same rule, and a name that begins with two dots is an ordinary name", () => {
  expect(within("/home/me/shop", "/home/me/shop/logo.png", path.posix)).toBe(true)
  expect(within("/home/me/shop", "/home/me/shop/..logo.png", path.posix)).toBe(true)
  expect(within("/home/me/shop", "/home/me/shop-2/logo.png", path.posix)).toBe(false)
  expect(within("/home/me/shop", "/home/me", path.posix)).toBe(false)
})
