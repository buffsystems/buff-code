import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.OPENCODE_PASSWORD
  const previousLegacyPassword = process.env.OPENCODE_SERVER_PASSWORD
  const previousValue = process.env.OPENCODE_SESSION_ENV_TEST
  process.env.OPENCODE_PASSWORD = "password"
  process.env.OPENCODE_SERVER_PASSWORD = "legacy"
  process.env.OPENCODE_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.OPENCODE_PASSWORD
  else process.env.OPENCODE_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
  else process.env.OPENCODE_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.OPENCODE_SESSION_ENV_TEST
  else process.env.OPENCODE_SESSION_ENV_TEST = previousValue

  expect(environment.OPENCODE_PASSWORD).toBeUndefined()
  expect(environment.OPENCODE_SERVER_PASSWORD).toBeUndefined()
  expect(environment.OPENCODE_SESSION_ENV_TEST).toBe("included")
})

// #1176: десктоп и люди задают пароль сервера и под именем Buff — в окружение сессии не попадает и оно.
test("session environment omits server credentials given under Buff's names", () => {
  const names = ["BUFF_PASSWORD", "BUFF_SERVER_PASSWORD", "BUFF_SESSION_ENV_TEST"]
  const previous = names.map((name) => process.env[name])
  for (const name of names) process.env[name] = "value"

  const environment = Env.session()
  Env.forgetCredentials()
  const left = names.map((name) => process.env[name])

  names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name]
    else process.env[name] = previous[index]
  })

  expect(environment.BUFF_PASSWORD).toBeUndefined()
  expect(environment.BUFF_SERVER_PASSWORD).toBeUndefined()
  expect(environment.BUFF_SESSION_ENV_TEST).toBe("value")
  expect(left).toEqual([undefined, undefined, "value"])
})
