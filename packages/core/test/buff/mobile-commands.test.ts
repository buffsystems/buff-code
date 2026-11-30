// #1013 prod check (v0.29.0): the «/» list of the web and the phone showed the chat plugins' skills
// (Charts, Visual) with the text written for the model — «Use when the user asks… Load before
// writing such a block», in English in a Russian app. A plugin's skill is the model's guide to
// drawing its block, not a skill of the person: the list leaves it out, the person's skills stay.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Firefox",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}

describe("commands.list", () => {
  test("lists the commands and the person's skills, not the chat plugins' skills", async () => {
    const call: Call = async (method, route) => {
      if (route === "/api/session/ses_main") return { data: { id: "ses_main", location: { directory: "/work/shop" } } }
      if (route === "/api/command") return { data: [{ name: "init", description: "Make AGENTS.md" }] }
      if (route === "/api/skill")
        return {
          data: [
            { id: "release-notes", name: "release-notes", description: "Write the release notes" },
            {
              id: "visual-charts",
              name: "Charts",
              description: "Interactive charts… Load before writing such a block.",
            },
          ],
        }
      return { data: {} }
    }
    const out = (await mobileApi(call).run(record, "commands.list", {
      session: "ses_main",
      lang: "en",
    })) as unknown as {
      commands: { name: string; source: string }[]
    }
    expect(out.commands.map((c) => [c.name, c.source])).toEqual([
      ["init", "builtin"],
      ["release-notes", "skill"],
    ])
  })
})
