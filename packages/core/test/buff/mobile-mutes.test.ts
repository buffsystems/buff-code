// #1243: уведомления, выключенные на телефоне для чата, проекта или компьютера.
import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi } from "../../src/buff/mobile/api"
import { fileMutes, isMuted, type Mute } from "../../src/buff/mobile/mutes"

const chat = { chat: "ses_1", project: "shop" }
const folder = async () => path.join(await mkdtemp(path.join(os.tmpdir(), "mutes-")), "m")
const phone = (device: string) => ({ device }) as DeviceRecord

describe("what is muted", () => {
  const of = (...mutes: Mute[]) => isMuted(mutes, chat, 100)
  test("the chat, its project or the computer; another chat and another project do not count", () => {
    expect(of()).toBe(false)
    expect(of({ scope: "chat", id: "ses_1", until: null })).toBe(true)
    expect(of({ scope: "chat", id: "ses_2", until: null })).toBe(false)
    expect(of({ scope: "project", id: "shop", until: null })).toBe(true)
    expect(of({ scope: "project", id: "blog", until: null })).toBe(false)
    expect(of({ scope: "machine", until: null })).toBe(true)
  })

  test("a mute with a term is over when the term comes", () => {
    expect(of({ scope: "machine", until: 101 })).toBe(true)
    expect(of({ scope: "machine", until: 100 })).toBe(false)
  })
})

describe("the mutes kept on the machine", () => {
  test("each phone has its own, and they outlive a restart", async () => {
    const dir = await folder()
    const mutes = fileMutes(dir, () => 100)
    await mutes.set("pixel", { scope: "chat", id: "ses_1" }, null)
    expect(await fileMutes(dir, () => 100).list("pixel")).toEqual([{ scope: "chat", id: "ses_1", until: null }])
    expect(await mutes.list("iphone")).toEqual([])
    expect([...(await mutes.silent(chat))]).toEqual(["pixel"])
    expect([...(await mutes.silent({ chat: "ses_2", project: "shop" }))]).toEqual([])
  })

  test("a new term replaces the old one, «on» takes the mute away, what is over is not listed", async () => {
    const clock = { now: 100 }
    const mutes = fileMutes(await folder(), () => clock.now)
    await mutes.set("pixel", { scope: "project", id: "shop" }, 200)
    expect(await mutes.set("pixel", { scope: "project", id: "shop" }, 300)).toEqual([{ scope: "project", id: "shop", until: 300 }])
    await mutes.set("pixel", { scope: "machine" }, null)
    expect(await mutes.set("pixel", { scope: "machine" }, "on")).toEqual([{ scope: "project", id: "shop", until: 300 }])
    clock.now = 300
    expect(await mutes.list("pixel")).toEqual([])
    expect((await mutes.silent(chat)).size).toBe(0)
  })

  test("changes said at once do not lose one another", async () => {
    const mutes = fileMutes(await folder(), () => 100)
    await Promise.all(["a", "b", "c"].map((id) => mutes.set("pixel", { scope: "chat", id }, null)))
    expect((await mutes.list("pixel")).map((m) => (m.scope === "machine" ? "" : m.id)).sort()).toEqual(["a", "b", "c"])
  })

  test("a phone taken away leaves nothing behind", async () => {
    const mutes = fileMutes(await folder(), () => 100)
    await mutes.set("pixel", { scope: "machine" }, null)
    await mutes.forget("pixel")
    expect(await mutes.list("pixel")).toEqual([])
  })
})

describe("the phone's commands", () => {
  const nothing = async () => ({ project: { id: "home" } })
  test("a phone mutes for itself and reads its own list; the machine says it can", async () => {
    const api = mobileApi(nothing, undefined, { mutes: fileMutes(await folder(), () => 100) })
    const listed = { ok: true, mutes: [{ scope: "chat", id: "ses_1", until: 200 }] }
    expect(await api.run(phone("pixel"), "notices.mute", { scope: "chat", id: "ses_1", until: 200 })).toEqual(listed)
    expect(await api.run(phone("pixel"), "notices.muted", {})).toEqual(listed)
    expect(await api.run(phone("iphone"), "notices.muted", {})).toEqual({ ok: true, mutes: [] })
    expect(await api.run(phone("pixel"), "notices.mute", { scope: "chat", id: "ses_1", until: "on" })).toEqual({ ok: true, mutes: [] })
    expect(await api.run(phone("pixel"), "machine.info", {})).toMatchObject({ mutes: true })
  })

  test("what names nothing to mute, or no term, is refused", async () => {
    const api = mobileApi(nothing, undefined, { mutes: fileMutes(await folder(), () => 100) })
    for (const args of [{ scope: "chat", until: null }, { scope: "all", until: null }, { scope: "machine" }, { scope: "machine", until: "soon" }])
      await expect(api.run(phone("pixel"), "notices.mute", args)).rejects.toThrow()
  })
})
