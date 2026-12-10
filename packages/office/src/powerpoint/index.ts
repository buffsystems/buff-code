/// <reference path="../markdown.d.ts" />
export * as OfficePowerPoint from "./index.js"

import JSZip from "jszip"
import PptxGenJS from "pptxgenjs"
import { OfficePackage } from "../package.js"
import { OfficeRun } from "../run.js"
import type { OfficeServer } from "../server.js"
import { OfficeTools } from "../tools.js"
import { OfficeXml } from "../xml.js"
import { PowerPointCheck } from "./check.js"
import { PowerPointDeck } from "./deck.js"
import { PowerPointRead } from "./read.js"
import descriptions from "./tools.md" with { type: "text" }

/** MCP «powerpoint»: прочитать колоду, создать или изменить её кодом, проверить, посмотреть. */
export const app: OfficeServer.App = {
  name: "powerpoint",
  descriptions,
  tools: [
    {
      name: "read",
      input: OfficeTools.schema({ path: { type: "string" } }),
      run: async (input) => ({ text: await PowerPointRead.read(OfficeTools.file(input.path)) }),
    },
    {
      name: "run",
      input: OfficeTools.schema({ code: { type: "string" } }),
      run: async (input) => ({
        text: await OfficeRun.run(String(input.code), {
          PptxGenJS,
          JSZip,
          office: OfficeTools.helpers(OfficePackage),
          powerpoint: { open: PowerPointDeck.open, xml: OfficeXml },
        }),
      }),
    },
    {
      name: "check",
      input: OfficeTools.schema({ path: { type: "string" } }),
      run: async (input) => ({ text: JSON.stringify(await PowerPointCheck.check(OfficeTools.file(input.path)), null, 2) }),
    },
    {
      name: "preview",
      input: OfficeTools.schema({ path: { type: "string" }, pages: { type: ["array", "null"], items: { type: "integer" } } }),
      run: (input) => OfficeTools.preview(OfficeTools.file(input.path), input.pages),
    },
  ],
}
