// #1080 (prod check of 0.37.0): a new chat's folder is a location the server has not opened yet, and
// its catalogue settles plugin by plugin — on a busy machine later than a first look. The model the
// message names is waited for; it is not refused as unknown while the catalogue is still filling.
import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Browser",
  pairId: "P1",
  created: 1,
  login: "o",
  org: null,
}
const limits = { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 }
const fast = { id: "fast", modelID: "fast", providerID: "gw", name: "Balanced" }
const other = { id: "free", modelID: "free", providerID: "own", name: "Free" }

async function setup(catalogue: unknown[][], agents: unknown[][] = [[]]) {
  const home = await mkdtemp(path.join(os.tmpdir(), "buff-1080-"))
  const asked = { model: 0, agent: 0, made: 0 }
  const call: Call = async (method, route, options) => {
    const at = options?.query?.["location[directory]"]
    if (route === "/api/location") return { project: { id: `c-${path.basename(String(at))}`, canonical: at } }
    if (route === "/api/model") return { data: catalogue[Math.min(asked.model++, catalogue.length - 1)] }
    if (route === "/api/agent") return { data: agents[Math.min(asked.agent++, agents.length - 1)] }
    if (route === "/api/session" && method === "POST") {
      asked.made++
      return { data: { id: "new" } }
    }
    return { data: {} }
  }
  return { asked, api: mobileApi(call, undefined, { machine: { home, cloud: true, limits } }) }
}

describe("a new chat names a model of a catalogue that is still settling", () => {
  test("the model that comes after other plugins' models is waited for", async () => {
    const { asked, api } = await setup([[other], [other], [other, fast]])
    expect(await api.run(record, "session.new", { model: "gw/fast", prompt: "hi" })).toMatchObject({ ok: true })
    expect(asked.made).toBe(1)
  })

  test("so is the agent it names", async () => {
    const plan = { id: "review", name: "review", mode: "primary", hidden: false }
    const { asked, api } = await setup([[fast]], [[{ ...plan, id: "build" }], [{ ...plan, id: "build" }, plan]])
    expect(await api.run(record, "session.new", { model: "gw/fast", agent: "review", prompt: "hi" })).toMatchObject({
      ok: true,
    })
    expect(asked.made).toBe(1)
  })
})
