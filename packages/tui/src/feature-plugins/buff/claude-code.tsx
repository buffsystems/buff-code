import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import { followDirectory } from "./follow"
import { t } from "./locale-state"
import { below, laid, rowWidth, type Row } from "./subscription"

/**
 * Claude Code в консоли (#1174): в чате на его модели самое занятое окно лимита плана видно в
 * строке состояния — или то, что входа нет либо он скоро истечёт; /claude показывает состояние
 * целиком и сессии Claude Code, запущенные на компьютере не из Buff Code: такую можно продолжить
 * чатом или остановить. Слова — общие с окном (`BuffClaudeCode`). Входа здесь нет: в Claude Code
 * входят в самом Claude Code.
 */

const RECHECK_MS = 5 * 60_000
const AFTER_TURN_MS = 3_000

// Одно состояние на консоль: строка состояния и /claude читают одно и то же.
const [known, setKnown] = createSignal<BuffClaudeCode.Status | undefined>()
/** Что консоль знает о Claude Code сейчас: список моделей помечает его модели, пока входа нет. */
export const claudeCodeStatus = known

/** Что сказать в строке состояния чата на модели Claude Code. */
export function statusLabel(status: BuffClaudeCode.Status, now: number): string | undefined {
  return BuffClaudeCode.chatLabel(status, now, t)
}

/** День коротко: «06.01.2027». */
const day = (iso: string) => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return undefined
  const two = (value: number) => String(value).padStart(2, "0")
  return `${two(at.getDate())}.${two(at.getMonth() + 1)}.${at.getFullYear()}`
}

/** Что показывает /claude о самом Claude Code: вход, версия, срок входа, окна лимитов плана. */
export function statusRows(status: BuffClaudeCode.Status, now: number, width = rowWidth(80)): Omit<Row, "value">[] {
  const until = status.state === "signed-in" && status.expires ? day(status.expires) : undefined
  return [
    ...laid(
      "Claude Code",
      [
        BuffClaudeCode.describe(status, t),
        ...(status.version ? [t("version {version}", { version: status.version })] : []),
      ],
      width,
    ),
    ...(until ? below(t("Sign-in valid until {date}", { date: until }), width) : []),
    ...(BuffClaudeCode.expiresSoon(status, now) ? below(t(BuffClaudeCode.EXPIRES_SOON), width) : []),
    ...(status.apiKey ? below(t(BuffClaudeCode.API_KEY), width) : []),
    ...(status.state === "signed-in"
      ? status.windows.flatMap((window) =>
          laid(
            BuffClaudeCode.windowLabel(window.id, t),
            [
              t("{pct}%", { pct: window.usedPct }),
              ...[BuffSubscription.resetLabel(window, now, t)].filter(Boolean),
            ].map(String),
            width,
          ),
        )
      : []),
  ]
}

type Pick =
  | { readonly kind: "row" }
  | { readonly kind: "enable"; readonly enabled: boolean }
  | { readonly kind: "session"; readonly session: BuffClaudeCode.Running }

function Commands(props: { context: Context; refresh: (ask: boolean) => Promise<BuffClaudeCode.Status | undefined> }) {
  const { context } = props
  const rpc = context.client.rpc(BuffClaudeCode.Rpc)
  const dimensions = useTerminalDimensions()
  const sessionID = () => {
    const route = context.ui.router.current()
    return route.type === "session" ? route.sessionID : undefined
  }

  const act = async (session: BuffClaudeCode.Running) => {
    const name = session.name || BuffClaudeCode.folder(session.directory)
    const what = await context.ui.dialog.select({
      title: name,
      options: [
        { title: t("Continue in Buff Code"), description: session.directory, value: "continue" as const },
        { title: t("Stop"), description: t("Its conversation stays with Claude Code."), value: "stop" as const },
      ],
    })
    context.ui.dialog.clear()
    if (what === "continue") {
      const brought = await rpc.continue({ session: session.session }, { location: context.location }).catch(() => ({}))
      if (!("sessionID" in brought) || !brought.sessionID)
        return context.ui.toast.show({ variant: "error", message: t("The session could not be brought over.") })
      return context.ui.router.navigate({ type: "session", sessionID: brought.sessionID })
    }
    if (what !== "stop") return
    const sure = await context.ui.dialog.confirm({
      title: t("Stop this Claude Code session?"),
      message: t("The session in {directory} will be stopped. Its conversation stays with Claude Code.", {
        directory: session.directory,
      }),
    })
    context.ui.dialog.clear()
    if (!sure) return
    const done = await rpc.stop({ pid: session.pid }, { location: context.location }).catch(() => ({ stopped: false }))
    context.ui.toast.show(
      done.stopped
        ? { variant: "success", message: t("Stopped: {name}", { name }) }
        : { variant: "error", message: t("The session could not be stopped.") },
    )
  }

  const enable = async (enabled: boolean) => {
    const saved = await rpc.enable({ enabled }, { location: context.location }).then(
      () => true,
      () => false,
    )
    if (!saved) return context.ui.toast.show({ variant: "error", message: t("Could not save.") })
    await props.refresh(false)
    context.ui.toast.show({
      variant: "success",
      message: enabled ? t("Claude Code: switched on") : t("Claude Code: switched off"),
    })
  }

  const show = async () => {
    const status = await props.refresh(true)
    if (!status) return context.ui.toast.show({ variant: "error", message: t("Could not ask Claude Code.") })
    const width = rowWidth(dimensions().width)
    const running =
      status.state === "missing" || status.state === "off"
        ? []
        : await rpc.running({}, { location: context.location }).then(
            (result) => result.sessions,
            () => [],
          )
    const rows: { title: string; description: string; pick: Pick }[] = [
      ...statusRows(status, Date.now(), width).map((row) => ({ ...row, pick: { kind: "row" as const } })),
      ...(status.state === "missing"
        ? []
        : [
            {
              title: t(status.state === "off" ? "Switch on" : "Switch off"),
              description: t(BuffClaudeCode.USE),
              pick: { kind: "enable" as const, enabled: status.state === "off" },
            },
          ]),
      ...(status.state === "missing" || status.state === "off"
        ? []
        : below(
            running.length
              ? t("Claude Code sessions running outside Buff Code")
              : `${t("Claude Code sessions running outside Buff Code")}: ${t("None are running now.")}`,
            width,
          ).map((row) => ({ ...row, pick: { kind: "row" as const } }))),
      ...running.map((session) => ({
        title: session.name || BuffClaudeCode.folder(session.directory),
        description: `${t(session.busy ? "working" : "waiting")} · ${session.directory}`,
        pick: { kind: "session" as const, session },
      })),
    ]
    const picked = await context.ui.dialog.select({
      title: "Claude Code",
      options: rows.map((row, value) => ({ title: row.title, description: row.description, value })),
    })
    context.ui.dialog.clear()
    const pick = picked === undefined ? undefined : rows[picked]?.pick
    if (pick?.kind === "session") await act(pick.session)
    if (pick?.kind === "enable") await enable(pick.enabled)
  }

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "buff.claude-code.show",
        title: t("Buff: Claude Code — sign-in, limits, sessions"),
        group: "Buff",
        palette: true as const,
        slash: { name: "claude" },
        run: () => void show(),
      },
    ],
  }))
  onMount(() => void props.refresh(false))
  const timer = setInterval(() => void props.refresh(false), RECHECK_MS)
  onCleanup(() => clearInterval(timer))
  // Ход закончился — Claude Code назвал расход с ответом: перечитать чуть погодя.
  let seen = 0
  let later: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const id = sessionID()
    const session = id ? context.data.session.get(id) : undefined
    const tokens = session?.model?.providerID === BuffClaudeCode.PROVIDER ? session.tokens : undefined
    const now = tokens ? tokens.input + tokens.output : 0
    if (now === seen) return
    seen = now
    clearTimeout(later)
    later = setTimeout(() => void props.refresh(false), AFTER_TURN_MS)
  })
  onCleanup(() => clearTimeout(later))
  followDirectory(
    () => context.location?.directory,
    () => void props.refresh(false),
  )
  return null
}

export default Plugin.define({
  id: "buff.claude-code",
  setup(context) {
    const rpc = context.client.rpc(BuffClaudeCode.Rpc)
    // О том, что вход скоро истечёт, предупреждаем один раз, а не при каждой проверке.
    let warned = false
    const refresh = async (ask: boolean) => {
      const status = await rpc
        .status(ask ? { refresh: true } : {}, { location: context.location })
        .catch(() => undefined)
      if (!status) return undefined
      setKnown(status)
      const soon = BuffClaudeCode.expiresSoon(status, Date.now())
      if (soon && !warned)
        context.ui.toast.show({ message: t(BuffClaudeCode.EXPIRES_SOON), variant: "warning", duration: 15_000 })
      warned = soon
      return status
    }
    const onClaude = (sessionID: string | undefined) =>
      sessionID !== undefined && context.data.session.get(sessionID)?.model?.providerID === BuffClaudeCode.PROVIDER
    context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => (
        <Show when={onClaude(input.sessionID) ? known() : undefined}>
          {(status) => {
            const text = () => context.theme.text
            const busiest = () => Math.max(0, ...status().windows.map((window) => window.usedPct))
            const color = () =>
              status().state !== "signed-in" || busiest() >= 100
                ? text().feedback.error.base
                : BuffClaudeCode.expiresSoon(status(), Date.now()) || busiest() >= 90
                  ? text().feedback.warning.base
                  : text().muted
            return <text fg={color()}>{statusLabel(status(), Date.now()) ?? ""}</text>
          }}
        </Show>
      ),
    })
    context.ui.slot({ append: "app", render: () => <Commands context={context} refresh={refresh} /> })
  },
})
