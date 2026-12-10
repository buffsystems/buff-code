/// <reference path="../markdown.d.ts" />
export * as OfficeExcel from "./index.js"

import ExcelJS from "exceljs"
import JSZip from "jszip"
import { OfficePackage } from "../package.js"
import { OfficeRun } from "../run.js"
import type { OfficeServer } from "../server.js"
import { OfficeTools } from "../tools.js"
import { ExcelCheck } from "./check.js"
import { ExcelRead } from "./read.js"
import descriptions from "./tools.md" with { type: "text" }

/** MCP «excel»: прочитать книгу, создать или изменить её кодом, пересчитать и проверить, посмотреть. */
export const app: OfficeServer.App = {
  name: "excel",
  descriptions,
  tools: [
    {
      name: "read",
      input: OfficeTools.schema({
        path: { type: "string" },
        sheet: { type: ["string", "null"] },
        range: { type: ["string", "null"] },
      }),
      run: async (input) => ({
        text: await ExcelRead.read(OfficeTools.file(input.path), {
          sheet: OfficeTools.optional(input.sheet),
          range: OfficeTools.optional(input.range),
        }),
      }),
    },
    {
      name: "run",
      input: OfficeTools.schema({ code: { type: "string" } }),
      run: async (input) => ({
        text: await OfficeRun.run(String(input.code), { ExcelJS, JSZip, office: OfficeTools.helpers(OfficePackage) }),
      }),
    },
    {
      name: "check",
      input: OfficeTools.schema({ path: { type: "string" } }),
      run: async (input) => ({
        text: JSON.stringify(await ExcelCheck.check(OfficeTools.file(input.path), true), null, 2),
      }),
    },
    {
      name: "preview",
      input: OfficeTools.schema({ path: { type: "string" }, pages: { type: ["array", "null"], items: { type: "integer" } } }),
      run: (input) => OfficeTools.preview(OfficeTools.file(input.path), input.pages),
    },
  ],
}
