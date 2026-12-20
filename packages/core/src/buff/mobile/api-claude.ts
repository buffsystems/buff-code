// Buff (#1174): Claude Code человека — на телефоне. Состояние, вход и лимиты плана теми же словами,
// что в окне и консоли, на языке телефона; сессии Claude Code, запущенные на компьютере не из Buff
// Code, — продолжить чатом или остановить. Знает и решает движок (`buff.claude-code`): здесь только
// команды телефона. Входа в Claude Code с телефона нет: в него входят в нём самом.
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffLocale } from "../locale.js"
import { data, rpc, str, type Kit, type Ops } from "./api-kit.js"
import { phoneRefusal } from "./refusal.js"

const ID = BuffClaudeCode.Rpc.id

export function claudeOps(kit: Kit, now: () => number = Date.now): Ops {
  const ask = async <T>(method: string, input?: unknown) => rpc<T>(kit, (await kit.home()).directory, ID, method, input)
  return {
    /** `refresh` — спросить Claude Code заново (вход, лимиты): тянут экран вниз. */
    "claude.status": async (args) => {
      const lang = args.lang === "ru" || args.lang === "en" ? args.lang : BuffLocale.current()
      const status = await ask<BuffClaudeCode.Status>("status", args.refresh === true ? { refresh: true } : {})
      return BuffClaudeCode.phoneView(status, now(), (text, params) => BuffI18n.t(lang, text, params), lang)
    },
    "claude.running": async () => {
      const { sessions } = await ask<{ sessions: BuffClaudeCode.Running[] }>("running", {})
      return {
        sessions: sessions.map((session) => ({
          pid: session.pid,
          session: session.session,
          name: session.name ?? BuffClaudeCode.folder(session.directory),
          directory: session.directory,
          busy: session.busy,
          ...(session.started === undefined ? {} : { started: session.started }),
        })),
      }
    },
    /** Разговор сессии приходит чатом; `project` — где телефон его откроет. */
    "claude.continue": async (args) => {
      const brought = await ask<{ sessionID?: string }>("continue", { session: str(args, "session") })
      if (!brought?.sessionID) throw phoneRefusal("The session could not be brought over.")
      const info = data<{ projectID?: string }>(await kit.call("GET", `/api/session/${brought.sessionID}`))
      const known = (await kit.projects()).some((project) => project.id === info.projectID)
      return { session: brought.sessionID, project: known ? info.projectID : (await kit.home()).project }
    },
    "claude.stop": async (args) => {
      if (typeof args.pid !== "number") throw phoneRefusal("The field {key} is required", { key: "pid" })
      const { stopped } = await ask<{ stopped: boolean }>("stop", { pid: args.pid })
      if (!stopped) throw phoneRefusal("The session could not be stopped.")
      return { stopped: true }
    },
  }
}
