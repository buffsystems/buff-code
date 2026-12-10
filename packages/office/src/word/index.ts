/// <reference path="../markdown.d.ts" />
export * as OfficeWord from "./index.js"

import * as docx from "docx"
import JSZip from "jszip"
import { OfficePackage } from "../package.js"
import { OfficeRun } from "../run.js"
import type { OfficeServer } from "../server.js"
import { OfficeTools } from "../tools.js"
import { OfficeXml } from "../xml.js"
import { WordCheck } from "./check.js"
import { WordDocument } from "./document.js"
import { WordRead } from "./read.js"
import descriptions from "./tools.md" with { type: "text" }

/** MCP «word»: прочитать документ, создать или изменить его кодом, проверить, посмотреть. */
export const app: OfficeServer.App = {
  name: "word",
  descriptions,
  tools: [
    {
      name: "read",
      input: OfficeTools.schema({ path: { type: "string" } }),
      run: async (input) => ({ text: await WordRead.read(OfficeTools.file(input.path)) }),
    },
    {
      name: "run",
      input: OfficeTools.schema({ code: { type: "string" } }),
      run: async (input) => ({
        text: await OfficeRun.run(String(input.code), {
          docx,
          JSZip,
          office: OfficeTools.helpers(OfficePackage),
          word: { open: WordDocument.open, xml: OfficeXml },
        }),
      }),
    },
    {
      name: "check",
      input: OfficeTools.schema({
        path: { type: "string" },
        original: { type: ["string", "null"] },
        author: { type: ["string", "null"] },
      }),
      run: async (input) => {
        const original = OfficeTools.optional(input.original)
        const report = await WordCheck.check(
          OfficeTools.file(input.path),
          original ? OfficeTools.file(original) : undefined,
          OfficeTools.optional(input.author),
        )
        return { text: JSON.stringify(report, null, 2) }
      },
    },
    {
      name: "preview",
      input: OfficeTools.schema({ path: { type: "string" }, pages: { type: ["array", "null"], items: { type: "integer" } } }),
      run: (input) => OfficeTools.preview(OfficeTools.file(input.path), input.pages),
    },
  ],
}
