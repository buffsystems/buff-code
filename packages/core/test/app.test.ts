import { expect, test } from "bun:test"
import { App } from "@opencode/core/app"

const app = App.make({ name: "sdk", version: "1.2.3", channel: "beta" })

test("formats app metadata as a Buff Code user agent", () => {
  expect(App.useragent(app)).toBe("buff/beta/1.2.3/sdk")
})

test("an unnamed app is Buff Code", () => {
  expect(App.make().name).toBe("buff-code")
})

// #1177: sign-ins that run under apps registered by opencode keep the bytes those services know.
test("keeps the upstream user agent for sign-ins registered by opencode", () => {
  expect(App.legacyUseragent(app)).toBe("opencode/beta/1.2.3/sdk")
})
