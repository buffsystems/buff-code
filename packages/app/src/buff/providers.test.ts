// Экран «Providers» в Buff Code (#466): подключение — это выполненный вход, а не наличие моделей.
import { expect, test } from "bun:test"
import { accountSignedIn, accountSignInOffered, connectedRows, providerTag } from "./providers"

const buff = (connections: { type: string; label?: string }[]) => ({ id: "buff-account", name: "Buff", connections })

test("a sign-in shows as connected before it brings models — so one can sign out", () => {
  expect(connectedRows([], [buff([{ type: "credential" }])])).toEqual([
    { id: "buff-account", name: "Buff", pending: true },
  ])
})

test("the row says whose sign-in it is (#470)", () => {
  expect(connectedRows([], [buff([{ type: "credential", label: "anna" }])])).toEqual([
    { id: "buff-account", name: "Buff", pending: true, account: "anna" },
  ])
})

test("a provider with models is listed once, not twice", () => {
  expect(connectedRows([{ id: "buff-account", name: "Buff" }], [buff([{ type: "credential", label: "anna" }])])).toEqual([
    { id: "buff-account", name: "Buff", pending: false, account: "anna" },
  ])
})

test("an integration nobody signed in to is not a connection", () => {
  expect(connectedRows([], [buff([])])).toEqual([])
  expect(connectedRows([], [buff([{ type: "env" }])])).toEqual([])
})

// #966, #1238: вход в Buff — только аккаунт.
test("the sign-in is offered only while there is none", () => {
  expect(accountSignInOffered([buff([])])).toBe(true)
  expect(accountSignInOffered([buff([{ type: "credential" }])])).toBe(false)
  expect(accountSignInOffered([])).toBe(false)
})

test("whose Buff account is signed in", () => {
  expect(accountSignedIn([buff([{ type: "credential", label: "ivan" }])])).toBe("ivan")
  expect(accountSignedIn([buff([{ type: "credential" }])])).toBe("")
  expect(accountSignedIn([buff([])])).toBeUndefined()
})

test("Buff is tagged by how one signs in, not as an API key", () => {
  expect(providerTag("buff-account")).toBe("Sign-in with a Buff account")
  expect(providerTag("openai")).toBeUndefined()
})
