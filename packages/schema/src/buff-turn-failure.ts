import { BuffAttachment } from "./buff-attachment.js"
import { BuffClaudeCode } from "./buff-claude-code.js"
import { BuffI18n } from "./buff-i18n.js"

/**
 * Ошибка хода словами, по которым понятно, что делать (#458). Служба сохраняет отказ модели
 * как пришёл: «not a member of», «fetch failed». Для своих моделей Buff Code знает, что за
 * ним стоит, и говорит это — одинаково в окне и в консоли. Сырой отказ остаётся в подробностях.
 */
export interface TurnError {
  readonly type: string
  readonly message: string
  readonly status?: number
  /** Файлы запроса, который модель отвергла (#757). */
  readonly attachments?: ReadonlyArray<{ readonly name?: string; readonly mime: string }>
}

/** Файлы отвергнутого запроса: как их назвать человеку и какие форматы перестать отправлять. */
export interface TurnFiles {
  readonly names: readonly string[]
  readonly formats: readonly BuffAttachment.Modality[]
}

export interface TurnFailure {
  /** Что показать человеку. */
  readonly text: string
  /** Действие, которое исправляет причину, если оно есть. */
  readonly action?: "sign-in" | "choose-context" | "top-up" | "replace-key" | "connect-provider"
  /** Отказ как пришёл — для «Подробности» и для письма в поддержку. */
  readonly details: string
  /**
   * Модель отвергла запрос с файлами (#757): карточка предлагает разобрать их кодом, сменить
   * модель или продолжить без них.
   */
  readonly files?: TurnFiles
}

const BUFF = "buff"
/** Ход упал до первого шага модели: в истории нет ответа, только отметка о неудаче. */
export const TURN_FAILED = "turn-failed"
const NOT_MEMBER = /^not a member of\s*(.*)$/
/** Слова прокси о его собственном сетевом сбое или базе — не об отказе ключа (#886). */
const PROXY_DOWN =
  /connection attempts failed|connection slots are reserved|connection ?refused|could not connect to|ECONNREFUSED|ETIMEDOUT/i

function details(error: TurnError, t: BuffI18n.T): string {
  return [
    t("Type: {type}", { type: error.type }),
    ...(error.status === undefined ? [] : [t("Response code: {status}", { status: error.status })]),
    t("Message: {message}", { message: error.message }),
  ].join("\n")
}

function reading(error: TurnError, t: BuffI18n.T): Pick<TurnFailure, "text" | "action"> {
  const member = NOT_MEMBER.exec(error.message.trim())
  if (member)
    return member[1]
      ? {
          text: t("You have no access to the organization {org}. Choose another organization or contact the administrator.", {
            org: member[1],
          }),
          action: "choose-context",
        }
      : {
          text: t("No Buff organization and project are chosen for this folder. Choose the context and try again."),
          action: "choose-context",
        }
  if (error.type === TURN_FAILED)
    return {
      text: t(
        "The request did not reach the model: it is not available in this folder. Choose the Buff context and a model, then try again.",
      ),
      action: "choose-context",
    }
  // Баланс организации исчерпан (#455): бэкенд отвечает 402.
  if (error.status === 402)
    return {
      text: t("The organization has run out of funds. Top up the balance in the Buff cabinet and try again."),
      action: "top-up",
    }
  if (error.status === 401)
    return { text: t("The Buff sign-in is no longer valid: {message}", { message: shortQuote(error.message) }), action: "sign-in" }
  if (error.type === "provider.transport")
    return { text: t("No connection to the company connector. Check the network and try again.") }
  return { text: shortQuote(error.message) }
}

/** Подписка личного аккаунта Buff (#966). */
const ACCOUNT = "buff-account"

/**
 * Отказ подписки аккаунта Buff (#966). Сервер говорит отказы словами для человека (подписки нет,
 * лимит исчерпан, запрос слишком большой) — они показываются как есть: без «ответ 402:» и без
 * совета подключить провайдера. Слова рантайма о сети заменяются тем, что проверить.
 */
function accountReading(error: TurnError, t: BuffI18n.T): Pick<TurnFailure, "text" | "action"> {
  if (error.type === "provider.transport")
    return { text: t("No connection to Buff. Check the internet connection and try again.") }
  return { text: error.message.trim() }
}

/**
 * Отказ Claude Code (#1174): ход ведёт программа человека, со своим входом и лимитами плана, —
 * ключа или адреса провайдера тут нет. Слова Claude Code цитируются; что сделать — говорим мы.
 */
function claudeReading(error: TurnError, t: BuffI18n.T): Pick<TurnFailure, "text" | "action"> {
  const said = shortQuote(error.message)
  if (error.type === "provider.auth")
    return {
      text: t(
        "Claude Code is not signed in, or its sign-in has expired ({said}). Run claude in a terminal, sign in there and repeat the message.",
        { said },
      ),
    }
  if (error.type === "provider.quota" || error.type === "provider.rate-limit")
    return {
      text: t(
        "The limit of your Claude Code plan is reached ({said}). Wait until it resets or choose another model.",
        { said },
      ),
    }
  // Чат остался на модели Claude Code, а его самого на компьютере больше нет.
  if (error.type === "provider.no-route" || error.type === "provider.unknown")
    return {
      text: t(
        "Claude Code is not installed on this computer or is switched off, and this chat runs on its model. Install it and sign in there, or switch it on in the provider settings — or choose another model for the chat.",
      ),
    }
  if (error.type === "provider.internal")
    return { text: t("Failure on the Claude side ({said}). Retry later.", { said }) }
  if (error.type === "provider.transport")
    return { text: t("Claude Code stopped unexpectedly ({said}). Repeat the message.", { said }) }
  return { text: said ? t("Claude Code could not finish the turn ({said}).", { said }) : "" }
}

/**
 * Отказ своего провайдера (#562): с первых слов видно, чья это проблема — провайдера, Buff Code
 * или входа в Buff, — и что сделать. Слова провайдера не толкуются, а цитируются.
 */
function ownReading(error: TurnError, provider: string, t: BuffI18n.T): Pick<TurnFailure, "text" | "action"> {
  const said = shortQuote(error.message)
  if (!said) return { text: "" }
  // Сетевой сбой (#929): слова рантайма («ConnectionRefused: Unable to connect…») человеку ничего не
  // говорят — они остаются в подробностях, а текст говорит, что проверить.
  if (error.type === "provider.transport")
    return {
      text: t(
        "{provider} is unreachable: cannot connect to its address. Check that the provider's server is running and the address is right, then retry.",
        { provider },
      ),
    }
  const quoted = error.status === undefined ? said : t("response {status}: {message}", { status: error.status, message: said })
  const words = { provider, said: quoted }
  // Прокси вроде LiteLLM отвечает 401, когда его проверка ключа сама не достучалась до своей базы или
  // сети (#886): ключ тут ни при чём — это сбой на его стороне.
  if (PROXY_DOWN.test(said)) return { text: t("Failure on the {provider} side ({said}). Retry later.", words) }
  if (error.type === "provider.auth" || error.status === 401 || error.status === 403)
    return {
      text: t(
        "{provider} rejected the key ({said}). The problem is the provider key, not Buff Code and not the Buff Systems sign-in. Check that the key is for model requests (for OpenRouter — an API Key, not a Management Key) and replace it.",
        words,
      ),
      action: "replace-key",
    }
  if (error.type === "provider.quota" || error.status === 402)
    return {
      text: t(
        "Your {provider} account has run out of funds or quota ({said}). Top it up with the provider or choose another model.",
        words,
      ),
    }
  if (error.type === "provider.rate-limit" || error.status === 429)
    return { text: t("{provider} limited the request rate ({said}). Wait and retry.", words) }
  if (error.status === 404)
    return { text: t("{provider} does not know this model ({said}). Choose another model.", words) }
  if (error.type === "provider.internal" || (error.status !== undefined && error.status >= 500))
    return { text: t("Failure on the {provider} side ({said}). Retry later.", words) }
  if (error.type === "provider.content-filter")
    return { text: t("{provider} declined the request by its content filter ({said}).", words) }
  if (error.type === "provider.no-route" || error.type === "provider.unknown")
    return {
      text: t("Buff Code cannot reach the {provider} model ({said}). Connect the provider or choose another model.", words),
      action: "connect-provider",
    }
  if (error.type.startsWith("provider.")) return { text: t("{provider} rejected the request ({said}).", words) }
  return { text: t("Error in Buff Code ({said}). Copy the details and send them to support.", words) }
}

const FORMAT_LABELS: Record<BuffAttachment.Modality, string> = {
  image: "image",
  pdf: "PDF",
  audio: "audio",
  video: "video",
}

function filesOf(error: TurnError, t: BuffI18n.T): TurnFiles | undefined {
  const attachments = error.attachments ?? []
  const formats = BuffAttachment.modalities(attachments)
  if (formats.length === 0) return undefined
  const names = attachments.flatMap((file) => {
    const format = BuffAttachment.modalityOf(file.mime)
    if (!format) return []
    return [file.name ?? t(FORMAT_LABELS[format])]
  })
  return { names, formats }
}

// Обёртки прокси перед словами провайдера: «litellm.BadRequestError: OpenAIException - …».
const WRAPPER = /^\s*[\w.]*(?:Error|Exception)\s*[:-]\s*/

/** Слова провайдера коротко: первая строка без обёрток прокси; целиком — в «Подробностях». */
function shortQuote(message: string): string {
  let line = message.trim().split("\n")[0] ?? ""
  while (WRAPPER.test(line)) line = line.replace(WRAPPER, "")
  line = line.trim().replace(/\.$/, "")
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

const TOO_LARGE = /\b(?:request|payload|body|entity)(?: body| entity)?(?: is)? too large\b/i

/**
 * Провайдер отверг запрос по размеру (#1034): код 413 или слова о размере при любом другом коде.
 * Лимит частоты говорит похоже («Request too large … tokens per min») — это не он.
 */
export function isSizeRefusal(error: TurnError): boolean {
  if (error.type === "provider.rate-limit" || error.status === 429) return false
  return error.status === 413 || TOO_LARGE.test(error.message)
}

/**
 * Отказ по размеру запроса (#1034) — словами, что делать. Карточки с файлами нет: модель такие файлы
 * читает, и ни разбор кодом, ни другая модель запрос не уменьшат.
 */
function sizeReading(error: TurnError, t: BuffI18n.T): Pick<TurnFailure, "text" | "action"> {
  const said = shortQuote(error.message)
  return {
    text: t(
      "The request is too large for the model provider ({said}): the whole chat, with its pictures and files, is sent with every request. Start a new chat or compact this one: «Compact chat» (/compact).",
      { said: error.status === undefined ? said : t("response {status}: {message}", { status: error.status, message: said }) },
    ),
  }
}

function filesReading(error: TurnError, files: TurnFiles, t: BuffI18n.T): string {
  const said = shortQuote(error.message)
  const quoted = error.status === undefined ? said : t("response {status}: {message}", { status: error.status, message: said })
  return t(
    "The model did not accept the request with the files {files} ({said}). It may not read this kind of file — choose how to continue.",
    { files: files.names.join(", "), said: quoted },
  )
}

/** Как продолжить после отказа с файлами — готовое сообщение модели и формат, который больше не отправлять. */
export type FileChoice = "analyze" | "without-files"

export function fileFollowUp(
  choice: FileChoice,
  files: TurnFiles,
  t: BuffI18n.T = BuffI18n.english,
): { readonly text: string; readonly metadata: ReturnType<typeof BuffAttachment.omitMetadata> } {
  const names = files.names.join(", ")
  const text =
    choice === "analyze"
      ? t(
          "The model cannot read {files} directly. Analyse them with code or command-line tools: extract the text, colours, structure — whatever the task needs — and continue the task.",
          { files: names },
        )
      : t("Continue the task without the files {files}.", { files: names })
  return { text, metadata: BuffAttachment.omitMetadata(files.formats, choice === "analyze" ? "code" : "ignore") }
}

/** Модель читает файлы, когда принимает каждый их формат: так окно и консоль сужают выбор модели. */
export function readsFormats(input: readonly string[], formats: readonly BuffAttachment.Modality[]): boolean {
  return formats.every((format) => input.some((item) => item.startsWith(format)))
}

/** `provider` — имя провайдера для людей; без него — его идентификатор. */
export function turnFailure(
  error: TurnError,
  providerID: string,
  t: BuffI18n.T = BuffI18n.english,
  provider: string = providerID,
): TurnFailure {
  // #962, #1014: отказ по бюджету кодом 422 говорит только брокер Buff — исчерпан лимит подписки —
  // и говорит словами для человека. Каким бы ни был провайдер хода (в облачной машине это «свой»
  // провайдер движка), они показываются как есть: без «{провайдер} отклонил запрос», без
  // «ответ 422:» и без совета пополнить счёт у провайдера.
  if (error.type === "provider.quota" && error.status === 422)
    return { text: error.message.trim(), details: details(error, t) }
  const files = filesOf(error, t)
  // #966, #1034: запрос слишком велик — дело в размере, а не в том, читает ли модель такие файлы.
  const size = isSizeRefusal(error)
  if (files && !size) return { text: filesReading(error, files, t), details: details(error, t), files }
  // Подписка аккаунта Buff говорит о размере своими словами для человека (#966).
  const read =
    providerID === ACCOUNT
      ? accountReading(error, t)
      : providerID === BuffClaudeCode.PROVIDER
        ? claudeReading(error, t)
        : size
        ? sizeReading(error, t)
        : providerID === BUFF
          ? reading(error, t)
          : ownReading(error, provider, t)
  return {
    ...read,
    text: read.text.trim() || t("The model did not answer. Repeat the request."),
    details: details(error, t),
  }
}

/** Шаг модели, насколько его нужно знать, чтобы понять, что ответа нет. */
export interface AnswerStep {
  readonly content: readonly unknown[]
  readonly finish?: string
  readonly error?: unknown
  readonly time: { readonly created?: number; readonly completed?: number }
}

/**
 * Законченный шаг без единого блока ответа: ни текста, ни размышлений, ни вызовов
 * инструментов. Раньше под таким сообщением не было ничего. (Лента окна считает так же —
 * `session-ui/src/timeline/projection.ts`: тот пакет от этого не зависит.)
 */
export function isEmptyAnswer(step: AnswerStep): boolean {
  if (step.error || step.content.length > 0 || step.time.completed === undefined) return false
  return !!step.finish && step.finish !== "tool-calls"
}

/** Пустой ответ как отказ хода — чтобы показать его теми же словами и с теми же действиями. */
export const EMPTY_ANSWER: TurnError = { type: "empty-answer", message: "" }
