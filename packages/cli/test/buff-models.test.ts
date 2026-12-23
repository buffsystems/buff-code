// Настройка при запуске (#401, #1238) и ожидание моделей аккаунта (#399) в разовых командах.
import { describe, expect, test } from "bun:test"
import path from "node:path"
import { OPENCODE_VERSION } from "../src/version"

/** A service whose model list fills in only after an rpc was answered — as the real one does: rpc
 *  waits for the plugins, the model list does not. */
function service(opts: { models: string[]; signedIn?: boolean; foreign?: boolean }) {
  let pluginsUp = false
  const located = (data: unknown) => Response.json({ location: { directory: process.cwd() }, data })
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/info")
        return Response.json({ version: OPENCODE_VERSION, pid: process.pid, urls: [], paths: { tmp: "/tmp/opencode" } })
      if (url.pathname.startsWith("/api/rpc/buff.locale/")) {
        pluginsUp = true
        return Response.json({ output: "ru" })
      }
      if (url.pathname === "/api/integration")
        return located(
          opts.foreign
            ? []
            : [
                {
                  id: "buff-account",
                  name: "Buff",
                  methods: [],
                  connections: opts.signedIn ? [{ type: "credential", id: "crd_1", label: "ivan" }] : [],
                },
              ],
        )
      if (url.pathname === "/api/model")
        return located(
          (pluginsUp ? opts.models : []).map((id) => {
            const [providerID, ...rest] = id.split("/")
            return { providerID, id: rest.join("/"), cost: [] }
          }),
        )
      return new Response("not found", { status: 404 })
    },
  })
  return { server, [Symbol.dispose]: () => server.stop(true) }
}

async function cli(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, "run", "src/index.ts", ...args], {
    env: { ...process.env, ...env },
    cwd: path.join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode, all: stdout + stderr }
}

describe("no separate setup commands (#401)", () => {
  test("org, project and space are gone from the console; auth login is back (#562)", async () => {
    const help = await cli(["--help"])
    expect(help.exitCode).toBe(0)
    for (const gone of ["Buff: выбрать организацию", "Buff: выбрать проект", "Buff: выбрать пространства"])
      expect(help.stdout).not.toContain(gone)
    const auth = await cli(["auth", "--help"], { LANGUAGE: "en" })
    expect(auth.stdout).toContain("log in to a provider")
  })
})

describe("a one-off command and its model (#399, #401, #1238)", () => {
  const models = (s: ReturnType<typeof service>) =>
    cli(["models", "--server", s.server.url.origin], { LANGUAGE: "ru" })

  test("waits for the plugins, then lists the account's models — stdout stays a clean list", async () => {
    using s = service({ models: ["buff-account/balanced"], signedIn: true })
    const r = await models(s)
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toBe("buff-account/balanced\n")
  })

  test("an own provider is enough: no sign-in is asked for (#562)", async () => {
    using s = service({ models: ["openrouter/qwen/qwen3-coder"] })
    const r = await models(s)
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toBe("openrouter/qwen/qwen3-coder\n")
  })

  test("nothing connected and no terminal: a short error naming both ways", async () => {
    using s = service({ models: [] })
    const r = await models(s)
    expect(r.exitCode).not.toBe(0)
    expect(r.all).toContain("buff auth login buff-account")
    expect(r.all).toContain("свой провайдер")
  })

  test("signed in without a subscription: that is what the error says", async () => {
    using s = service({ models: [], signedIn: true })
    const r = await models(s)
    expect(r.exitCode).not.toBe(0)
    expect(r.all).toContain("нет действующей подписки")
  })

  test("someone else's server: nothing to set up, the list is just empty", async () => {
    using s = service({ models: [], foreign: true })
    const r = await models(s)
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toBe("")
  })
})
