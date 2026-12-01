// #1047, #1048 in the window: a link of an answer or a previewed document to a file is one only to
// a file that is there — read from the chat's folder, or from the document's own; a link to no file
// is its words. Each folder is listed once a while.
import { expect, test } from "bun:test"
import { besidePath, createFolderProbe, linkFiles } from "./files"

const tree: Record<string, string[]> = { "": ["README.md"], "litellm-adr": ["ADR.md", "config.yaml"] }

test("which paths are files that are there, each folder asked once", async () => {
  const asked: string[] = []
  const exists = createFolderProbe(async (folder) => {
    asked.push(folder)
    return tree[folder] ?? []
  })
  const there = await exists([
    "litellm-adr/config.yaml",
    "./README.md",
    "litellm-adr/none.md",
    "../x.md",
    "/etc/passwd",
  ])
  expect([...there].sort()).toEqual(["./README.md", "litellm-adr/config.yaml"])
  expect(asked.sort()).toEqual(["", "litellm-adr"])
})

test("a document's names are read from its folder", () => {
  expect(besidePath("litellm-adr/ADR.md", "diagrams/a.svg")).toBe("litellm-adr/diagrams/a.svg")
  expect(besidePath("litellm-adr/x/ADR.md", "../config.yaml")).toBe("litellm-adr/config.yaml")
  expect(besidePath("ADR.md", "../x.md")).toBe("../x.md")
  expect(besidePath("a/ADR.md", "https://x.y/z")).toBe("https://x.y/z")
})

test("a link to a file there opens it; to no file it is its words; a web link is left alone", async () => {
  const root = document.createElement("div")
  root.innerHTML =
    '<p><a href="litellm-adr/config.yaml">конфиг</a> <a href="nope/x.md">нет</a> <a href="https://a.b/">сайт</a></p>'
  const opened: string[] = []
  await linkFiles(root, {
    exists: async (paths) => new Set(paths.filter((p) => p.startsWith("litellm"))),
    open: (p) => opened.push(p),
  })
  const links = [...root.querySelectorAll("a")]
  expect(links.map((a) => a.textContent)).toEqual(["конфиг", "сайт"])
  expect(root.textContent).toContain("нет")
  links[0]!.click()
  expect(opened).toEqual(["litellm-adr/config.yaml"])
})
