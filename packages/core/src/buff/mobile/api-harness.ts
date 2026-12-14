// Buff (#1138): перенос настроек Claude Code и Codex с сопряжённого телефона — команды `harness.*`
// над службой переноса (RPC `buff.harnessImport`). Предложение машины спрашивается в доме машины,
// предложение проекта — в его каталоге (`project` — номер проекта из списка машины). Ответ, данный
// здесь, не повторяется в окне и консоли: он один на машину и на проект.
import { rpc, str, type Kit, type Ops } from "./api-kit.js"
import { phoneRefusal } from "./refusal.js"

export function harnessOps(kit: Kit): Ops {
  const where = async (args: Record<string, unknown>) => {
    const scope = args.scope === "project" ? "project" : args.scope === "machine" ? "machine" : undefined
    if (!scope) throw phoneRefusal("The field {key} is required", { key: "scope" })
    const directory =
      scope === "project" ? (await kit.project(str(args, "project"))).canonical : (await kit.home()).directory
    return { scope, directory }
  }
  const call = async <T>(method: string, at: { directory: string }, input?: unknown) =>
    rpc<T>(kit, at.directory, "buff.harnessImport", method, input)
  return {
    "harness.scan": async (args) => {
      const at = await where(args)
      return { offer: await call("scan", at, at) }
    },
    "harness.apply": async (args) => {
      const at = await where(args)
      const picked = Array.isArray(args.picked)
        ? args.picked.filter((key): key is string => typeof key === "string")
        : []
      return { result: await call("apply", at, { ...at, picked }) }
    },
    "harness.decline": async (args) => {
      const at = await where(args)
      await call("decline", at, at)
      return {}
    },
    "harness.state": async (args) => {
      const at = await where(args)
      return call<{ answer: string }>("state", at, at)
    },
    "harness.chats": async () => ({ chats: await call("chats", await kit.home()) }),
  }
}
