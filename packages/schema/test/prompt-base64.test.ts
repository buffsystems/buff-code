import { expect, test } from "bun:test"
import { Schema } from "effect"
import { randomBytes } from "node:crypto"
import { Base64 } from "../src/prompt.js"

const valid = Schema.is(Base64)

test("Prompt.Base64 accepts padded base64 and rejects malformed input", () => {
  for (const ok of ["", "QQ==", "QUI=", "QUJD", "QUJDRA==", "a+/9"]) expect(valid(ok)).toBe(true)
  for (const bad of ["Q", "QQ", "QUI", "Q===", "QQ=A", "QU=I", "====", "QUJD=", "QUJD====", "QU JD", "QUJ-", "QUJ_"])
    expect(valid(bad)).toBe(false)
})

// #1081: the check runs on every decode of a message (inbox, projector, history, bus). A nested
// quantified group over a multi-megabyte string took ~0.3 s per check here and blocked the event loop
// for seconds per prompt; the check must stay linear and cheap.
test("Prompt.Base64 checks a 4 MB attachment in milliseconds", () => {
  const data = randomBytes(3_000_000).toString("base64")
  valid(data)
  const started = performance.now()
  for (let i = 0; i < 5; i++) expect(valid(data)).toBe(true)
  expect((performance.now() - started) / 5).toBeLessThan(50)
})
