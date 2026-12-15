import { describe, expect, test } from "bun:test"
import type { PromptFileAttachment } from "@opencode/client/promise"
import { attached, markNumber, typeLabel } from "./message-file"

function file(source: PromptFileAttachment["source"], mention = false): PromptFileAttachment {
  return {
    data: "",
    mime: "text/plain",
    source,
    ...(mention ? { mention: { text: "@README.md", start: 0, end: 10 } } : {}),
  }
}

describe("message-file", () => {
  test("only treats data-backed files without mentions as attachments", () => {
    expect(attached(file({ type: "inline" }))).toBe(true)
    expect(attached(file({ type: "uri", uri: "data:text/plain;base64,SGVsbG8=" }))).toBe(true)
    expect(attached(file({ type: "uri", uri: "file:///repo/README.md" }))).toBe(false)
    expect(attached(file({ type: "inline" }, true))).toBe(false)
  })

  // #1146: a file put among the words stands there as its mark — it is still an attachment.
  test("a file mentioned by its mark is an attachment", () => {
    const marked = { ...file({ type: "inline" }), mention: { text: "[Картинка 1]", start: 0, end: 12 } }
    expect(attached(marked)).toBe(true)
    expect(markNumber(marked)).toBe(1)
    expect(markNumber(file({ type: "inline" }, true))).toBeUndefined()
  })

  test("labels attachment types from the basename extension", () => {
    expect(typeLabel("list.md", "text/plain", "File")).toBe("Markdown")
    expect(typeLabel("/repo/src/main.ts", "text/plain", "File")).toBe("TypeScript")
    expect(typeLabel("/tmp/report.pdf", "application/pdf", "File")).toBe("PDF")
    expect(typeLabel("notes.xyz", "text/plain", "File")).toBe("XYZ")
    expect(typeLabel("/home/user/my.project/Makefile", "text/plain", "File")).toBe("File")
    expect(typeLabel(".gitignore", "text/plain", "File")).toBe("File")
    expect(typeLabel("/repo/.env", "text/plain", "File")).toBe("File")
  })
})
