import { afterEach, expect, test } from "bun:test"
import { Global } from "../src/global.js"

const before = process.env.BUFF_SECRET_DIR
afterEach(() => {
  if (before === undefined) delete process.env.BUFF_SECRET_DIR
  else process.env.BUFF_SECRET_DIR = before
})

// #1053: the service password, the phone's pairs and share links lie where the host hides them.
test("the service's secrets stay in the config folder unless the host names a folder for them", () => {
  delete process.env.BUFF_SECRET_DIR
  expect(Global.secretDir("/home/u/.config/buff")).toBe("/home/u/.config/buff")
  expect(Global.secretDir()).toBe(Global.Path.config)
  process.env.BUFF_SECRET_DIR = "/var/lib/buff/private/buff"
  expect(Global.secretDir("/home/u/.config/buff")).toBe("/var/lib/buff/private/buff")
})
