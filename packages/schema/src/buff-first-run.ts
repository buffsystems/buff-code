export * as BuffFirstRun from "./buff-first-run.js"

import type { BuffPermissionMode } from "./buff-permission-mode.js"

/**
 * Первый запуск Buff Code (#457): что сказать, когда модели нет, сколько живёт код входа, и
 * шаги знакомства. Слова — одни для окна и консоли; знакомство показывает только окно. Строки — английские
 * исходные, переводит экран (#472).
 */

// --- нет модели ------------------------------------------------------------------------------

export interface Readiness {
  /** Есть модель, на которой можно работать: своего провайдера (#562) или подписки аккаунта (#966). */
  readonly own: boolean
  /** Выполнен вход аккаунтом Buff (#966). */
  readonly account: boolean
}

/**
 * Чего не хватает, чтобы начать: `sign-in` — ни входа, ни провайдера: тихое предложение войти (#1238),
 * `connect` — вход есть, а действующей подписки нет. Модели есть — ничего.
 */
export function missing(state: Readiness): "sign-in" | "connect" | undefined {
  if (state.own) return undefined
  return state.account ? "connect" : "sign-in"
}

export const NO_SUBSCRIPTION =
  "No model — your Buff account has no active subscription. Get one on the site or connect another provider."

/** Работа идёт на подписке личного аккаунта Buff (#966): строка состояния называет его. */
export const ACCOUNT_SHORT = "Buff account"

/** Интеграция входа аккаунтом Buff (#966). */
export const ACCOUNT = "buff-account"

/**
 * Тихое предложение войти в консоли (#1238): строка над полем ввода. Сама ничего не открывает; закрыли —
 * больше не показывается. В окне то же говорит карточка `SignInOffer` из `@buff/ui` — теми же словами.
 */
export const OFFER = {
  text: "Sign in to Buff — models come with your code.buff.systems subscription",
  close: "Hide the offer to sign in",
} as const

/** Ход просят, а модели нет: что сделать — для ответа на отправку и для разовой команды. */
export const NO_MODEL = "No model — sign in to Buff or connect your own provider."

/** Модель, с которой можно работать: не бесплатный уровень OpenCode — тот виден и без всякого входа,
 *  и считай его своим, вход не предлагался бы никогда (#562). */
export function ownModel(model: {
  readonly providerID: string
  readonly cost: readonly { readonly input: number }[]
}): boolean {
  return model.providerID !== "opencode" || model.cost.some((cost) => cost.input > 0)
}

// --- вход ------------------------------------------------------------------------------------

/** Сколько ещё действует код входа, «м:сс»; истёк — ничего. */
export function codeLeft(expires: number, now: number): string | undefined {
  const seconds = Math.ceil((expires - now) / 1000)
  if (seconds <= 0) return undefined
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export const CODE_EXPIRED = "The sign-in code has expired — get a new one."

/** A pasted code whose sign-in attempt the service no longer has (#1087). */
export const LINK_EXPIRED = "The sign-in link and code are no longer valid — get a new link."

// --- знакомство ------------------------------------------------------------------------------

export const STEPS = [
  { title: "What do you do?", note: "This decides how much Buff Code does on its own without asking." },
  { title: "How should Buff Code look?", note: "You can change the theme and text size in settings at any time." },
  { title: "What to turn on?", note: "Both switches are also in the extensions settings." },
] as const

/**
 * Buff (#972): the window's own step — how a chat is shown. The person picks with a press, is
 * told what each choice does and where to change it later. The console has no such step: it is
 * a developer's tool and stays as it is.
 */
export const LAYOUT_STEP = {
  title: "How should a chat look?",
  note: "You can switch at any time: Settings → Appearance → Chat layout.",
} as const

/**
 * Buff (#595, #987): the window's closing step — Buff Code extends itself. Nothing to pick here:
 * it says what «Self-setup» is for and where it is, so the person knows to ask for what is missing.
 */
export const SETUP_STEP = {
  title: "Buff Code sets itself up",
  note: "Open «Self-setup» in the sidebar and say what is missing — the agent does it, checks it and shows you.",
} as const

export const SETUP_POINTS = [
  { title: "Connects to what you use", note: "A tracker, mail, a database, a folder — say its name or give a link." },
  { title: "Draws its answers", note: "Charts are built in. Ask for a diagram or a board of your own and it makes a chat plugin." },
  { title: "Learns your ways", note: "A skill or a rule it keeps for every next chat — proposed first, saved after your yes." },
] as const

export interface Layout {
  readonly value: "simple" | "developer"
  readonly title: string
  readonly note: string
}

export const LAYOUTS: readonly Layout[] = [
  {
    value: "simple",
    title: "Simple",
    note: "The agent's work is one line — «Worked 21 s · 9 steps». Open it to see the steps in plain words. For talking to the agent.",
  },
  {
    value: "developer",
    title: "For a developer",
    note: "Every command, edit and thought of the agent is a block of its own, and you set how much of it to show.",
  },
]

export const LAYOUT_SETTING = {
  title: "Chat layout",
  note: "Simple — the agent's work in one line; for a developer — every command and edit as its own block.",
} as const

export interface Role {
  readonly value: "develop" | "review" | "documents"
  readonly title: string
  readonly note: string
  /** Режим разрешений новых сессий. */
  readonly mode: BuffPermissionMode.Mode
  /** Начинать ли новые сессии в режиме «План». */
  readonly plan: boolean
}

export const ROLES: readonly Role[] = [
  {
    value: "develop",
    title: "Development",
    note: "I write and edit code — Buff Code edits files on its own and asks before commands.",
    mode: "edit",
    plan: false,
  },
  {
    value: "review",
    title: "Questions and code review",
    note: "I study the code and plan — a plan first, every action confirmed.",
    mode: "ask",
    plan: true,
  },
  {
    value: "documents",
    title: "Documents and knowledge",
    note: "I work with texts and the knowledge base — every action confirmed.",
    mode: "ask",
    plan: false,
  },
]

export const THEMES = [
  { value: "system", title: "As in the system" },
  { value: "light", title: "Light" },
  { value: "dark", title: "Dark" },
] as const

export const MEMORY = {
  title: "Project memory",
  note: "Buff Code reads the project's AGENTS.md and follows the rules written there.",
} as const

export const ASK_FIRST = {
  title: "Check project hooks and commands",
  note: "What comes from the repository does not run until you look at it. Turn off only for your own projects.",
} as const
