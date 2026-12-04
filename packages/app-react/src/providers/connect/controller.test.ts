import { expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client/promise"
import { createProviderConnection } from "./controller"

function fake(statuses: string[]) {
  const calls: string[] = []
  const read = () => ({ invalidate: () => calls.push("invalidate"), sync: async () => void calls.push("sync") })
  const api = {
    integration: {
      get: async () => ({
        data: { id: "buff", name: "Buff", methods: [{ id: "code", type: "oauth", label: "Buff" }], connections: [] },
      }),
      oauth: {
        connect: async () => ({
          data: {
            attemptID: "att",
            url: "https://cabinet",
            instructions: "Code: 1234",
            mode: "auto",
            time: { created: 0, expires: 9 },
          },
        }),
        status: async () => ({ data: { status: statuses.shift() ?? "pending", time: { created: 0, expires: 9 } } }),
        cancel: async (input: { attemptID: string }) => void calls.push(`cancel:${input.attemptID}`),
      },
    },
  }
  return {
    calls,
    api: () => api as unknown as OpenCodeClient,
    data: { location: { integration: read(), provider: read(), model: read() } },
  }
}

const options = (server: ReturnType<typeof fake>, onComplete: () => void) => ({
  api: server.api,
  data: server.data as never,
  provider: "buff",
  directory: "/repo",
  keyLabel: "API key",
  desktop: false,
  t: (text: string) => text,
  invalidCode: "Invalid code",
  onComplete,
  pollInterval: 1,
})

test("a single OAuth method starts at once and completes by polling", async () => {
  const server = fake(["pending", "complete"])
  const done = Promise.withResolvers<void>()
  const connection = createProviderConnection(options(server, done.resolve))
  await connection.load()
  await done.promise
  expect(connection.store.get().authorization?.attemptID).toBe("att")
  expect(server.calls.filter((call) => call === "invalidate")).toHaveLength(3)
  connection.dispose()
  expect(server.calls).not.toContain("cancel:att")
})

test("closing while waiting cancels the attempt on the server", async () => {
  const server = fake([])
  const connection = createProviderConnection(options(server, () => undefined))
  await connection.load()
  await new Promise((resolve) => setTimeout(resolve, 5))
  connection.dispose()
  expect(server.calls).toContain("cancel:att")
})

test("a connection disposed and loaded again (StrictMode's effect replay) still signs in", async () => {
  const server = fake(["pending", "complete"])
  const done = Promise.withResolvers<void>()
  const completed: string[] = []
  const connection = createProviderConnection(
    options(server, () => {
      completed.push("done")
      done.resolve()
    }),
  )
  const first = connection.load()
  connection.dispose()
  await Promise.all([first, connection.load()])
  await done.promise
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(connection.store.get()).toMatchObject({ loading: false, state: "complete" })
  expect(completed).toEqual(["done"])
})

// #1087: a code pasted after its attempt expired — the service rejects with a plain object (404).
test("a pasted code whose attempt is gone shows the failure with a retry for a fresh link, not [object Object]", async () => {
  const server = fake([])
  const api = server.api() as unknown as {
    integration: { get: () => Promise<unknown>; oauth: Record<string, unknown> }
  }
  const integration = await api.integration.get()
  api.integration.get = async () => integration
  api.integration.oauth.connect = async () => ({
    data: {
      attemptID: "att",
      url: "https://cabinet",
      instructions: "",
      mode: "code",
      time: { created: 0, expires: 9 },
    },
  })
  const refusals: unknown[] = [
    {
      _tag: "IntegrationAttemptNotFoundError",
      integrationID: "buff",
      attemptID: "att",
      message: "OAuth attempt not found: att",
    },
    { _tag: "InvalidRequestError", kind: "integration_authorization", message: "Code belongs to another attempt" },
    {},
  ]
  api.integration.oauth.complete = async () => {
    throw refusals.shift()
  }
  const connection = createProviderConnection(options(server, () => undefined))
  await connection.load()
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(connection.store.get()).toMatchObject({ state: "complete", authorization: { mode: "code" } })

  expect(await connection.completeCode("bufa_X#s")).toBeUndefined()
  expect(connection.store.get()).toMatchObject({
    state: "error",
    error: "The sign-in link and code are no longer valid — get a new link.",
  })

  connection.retry()
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(connection.store.get()).toMatchObject({ state: "complete", authorization: { mode: "code" } })
  expect(await connection.completeCode("bufa_X#s")).toBe("Code belongs to another attempt")
  expect(await connection.completeCode("bufa_X#s")).toBe("Invalid code")
  connection.dispose()
})
