// autonomous-dev/cloud-front#1201: what a sent message's attachment shows when it is opened.
import { expect, test } from "bun:test"
import { dataBytes, projectPath, sentView } from "./sent-attachment"

const encode = (text: string) => new TextEncoder().encode(text)
const dataUrl = (mime: string, bytes: Uint8Array) => `data:${mime};base64,${btoa(String.fromCharCode(...bytes))}`

test("an inline file's bytes come from its data URL; any other source has none here", () => {
  expect(dataBytes(dataUrl("text/plain", encode("строка")))).toEqual(encode("строка"))
  expect(dataBytes("file:///a.txt")).toBeUndefined()
})

test("a text shows whole, a picture, a PDF or a video by itself, any other file by its facts", () => {
  expect(sentView("text/plain", encode("a\nb"))).toEqual({ kind: "text", text: "a\nb" })
  expect(sentView("application/json", encode("{}"))).toEqual({ kind: "text", text: "{}" })
  expect(sentView("image/png", new Uint8Array([137, 80]))).toEqual({ kind: "media", media: "image" })
  expect(sentView("application/pdf", new Uint8Array([37]))).toEqual({ kind: "media", media: "pdf" })
  expect(sentView("video/mp4", new Uint8Array([0]))).toEqual({ kind: "media", media: "video" })
  // A file of no known type that reads as text is a text; binary bytes are not.
  expect(sentView("application/octet-stream", encode("key = 1"))).toEqual({ kind: "text", text: "key = 1" })
  expect(sentView("application/zip", new Uint8Array([80, 75, 0, 4]))).toEqual({ kind: "facts" })
})

test("a file inside the chat's folder is read by its path there; one outside is not", () => {
  expect(projectPath("/home/me/shop", "/home/me/shop/src/a.ts")).toBe("src/a.ts")
  expect(projectPath("/home/me/shop/", "/home/me/shop/a.txt")).toBe("a.txt")
  expect(projectPath("/home/me/shop", "/home/me/shopping/a.txt")).toBeUndefined()
  expect(projectPath("/home/me/shop", "/tmp/buff/uploads/1/a.txt")).toBeUndefined()
  expect(projectPath("C:\\work\\shop", "C:\\work\\shop\\docs\\a.md")).toBe("docs/a.md")
})
