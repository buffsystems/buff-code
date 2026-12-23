import { createStore, unwrap } from "solid-js/store"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { usePaste, useRenderer, useTerminalDimensions } from "@opentui/solid"
import {
  decodePasteBytes,
  stripAnsiSequences,
  TextAttributes,
  type BoxRenderable,
  type ScrollBoxRenderable,
  type TextareaRenderable,
} from "@opentui/core"
import openUrl from "open"
import { useTheme, useThemes } from "../../context/theme"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { BuffMcp } from "@opencode/schema/buff-mcp"
import type { FormAnswer, FormField, FormValue } from "@opencode/client"
import { useData, type FormWithLocation } from "../../context/data"
import { useClipboard } from "../../context/clipboard"
import { Spinner } from "../../component/spinner"
import { SplitBorder } from "../../ui/border"
import { useToast } from "../../ui/toast"
import { Keymap } from "../../context/keymap"
import { useInteractivity } from "../../context/interactivity"
import { useConfig } from "../../config"
import { errorMessage } from "../../util/error"
import {
  formCustom,
  formDisplayValue,
  formInitialValues,
  formLabel,
  formRows,
  formSelected,
  formSetMultiselectCustom,
  formTextual,
  formToggleMultiselect,
  formValidateValue,
  isFormAnswerField,
} from "../../util/form"
import type { FormAnswerField } from "../../util/form"
import { t } from "../../feature-plugins/buff/locale"

export const FORM_MODE = "form"

function truncate(label: string, max: number) {
  return label.length > max ? label.slice(0, max - 1).trimEnd() + "…" : label
}

type FormDraft = {
  tab: number
  answers: Record<string, FormValue | undefined>
  custom: Record<string, string | undefined>
  externalReady: Record<string, boolean>
  selected: number
  editing: boolean
  error: string
}

// Holds in-progress answers per form across FormPrompt remounts, since the
// session route is keyed by sessionID and unmounts on tab switch. Mirrors
// component/prompt/draft-stash.ts: a draft is consumed on take.
const drafts = new Map<string, FormDraft>()

export function FormPrompt(props: { form: FormWithLocation }) {
  const data = useData()
  const theme = useTheme()
  const { currentSyntax: syntax } = useThemes()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const keymap = Keymap.use()
  const enabled = useInteractivity()
  // #1236: the answer is on its way — the form shows that and takes no keys, or a press would lead
  // back to its first field or send the answer again.
  const [sending, setSending] = createSignal(false)
  // #1240: folded to a line, the form leaves the screen to the chat; the answers stay as they are.
  const [folded, setFolded] = createSignal(false)
  const open = () => !sending() && !folded()
  const active = () => enabled() && open() && keymap.mode.current() === FORM_MODE
  const config = useConfig().data
  const clipboard = useClipboard()
  const toast = useToast()
  const configuredFields = props.form.fields.filter(isFormAnswerField)
  const initial = formInitialValues(props.form.fields)
  const draft = drafts.get(props.form.id)
  drafts.delete(props.form.id)

  const [tabHover, setTabHover] = createSignal<number | "confirm" | null>(null)
  // #1157: the long-chat question carries «don't ask again» — in this chat or in every chat — as
  // two check rows under its answers; the picked one goes with the answer. Only when the server
  // says it takes it: an older one would reject the answer.
  const longChat = props.form.metadata?.[BuffLongChat.REMEMBERS] === true
  const remembers: readonly BuffLongChat.Remember[] = longChat ? ["chat", "always"] : []
  const [remember, setRemember] = createSignal<BuffLongChat.Remember>()
  const [reviewContentHeight, setReviewContentHeight] = createSignal(0)
  const [store, setStore] = createStore<FormDraft>(
    draft ?? {
      tab: 0,
      answers: initial.answers,
      custom: initial.custom,
      externalReady: {},
      selected: formSelected(
        configuredFields[0],
        configuredFields[0] && "default" in configuredFields[0] ? configuredFields[0].default : undefined,
      ),
      editing: false,
      error: "",
    },
  )

  let textarea: TextareaRenderable | undefined
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable>()
  let review: ScrollBoxRenderable | undefined

  const message = createMemo(() => {
    const value = props.form.metadata?.["message"]
    return typeof value === "string" ? value : undefined
  })
  const fields = createMemo(() => {
    const answers: Record<string, FormValue | undefined> = {}
    return props.form.fields.filter((field) => {
      if (field.type === "external") return true
      const active = (field.when ?? []).every((when) => {
        const value = answers[when.key]
        if (value === undefined) return false
        const hit = Array.isArray(value) ? value.some((item) => item === when.value) : value === when.value
        return when.op === "eq" ? hit : !hit
      })
      if (active) answers[field.key] = store.answers[field.key]
      return active
    })
  })
  const single = createMemo(() => {
    const list = fields()
    if (list.length !== 1) return false
    const field = list[0]
    if (field.type === "external") return false
    return field.type === "boolean" || (field.type === "string" && field.options !== undefined)
  })
  const tabs = createMemo(() => (single() ? 1 : fields().length + 1))
  const tabbed = createMemo(() => {
    const width = fields().reduce((sum, item) => sum + truncate(formLabel(item), 24).length + 3, t("Submit").length + 3)
    return width <= dimensions().width - 8
  })
  const completed = (item: FormField) => {
    const value = store.answers[item.key]
    if (value === undefined) return false
    if (item.type === "external") return value === true
    return formValidateValue(item, value) === undefined
  }
  const answered = createMemo(() => fields().filter(completed).length)
  const field = createMemo(() => fields()[store.tab])
  const answerField = createMemo(() => {
    const current = field()
    return current && isFormAnswerField(current) ? current : undefined
  })
  const externalField = createMemo(() => {
    const current = field()
    return current?.type === "external" ? current : undefined
  })
  const confirm = createMemo(() => !single() && store.tab >= fields().length)
  const reviewMaxHeight = createMemo(() => Math.max(3, dimensions().height - 14))
  const configuredRows = createMemo(() => {
    const current = answerField()
    return current ? formRows(current) : []
  })
  const rows = createMemo(() => {
    const current = answerField()
    if (!current) return []
    const configured = configuredRows()
    const value = store.answers[current.key]
    if (current.type !== "multiselect" || !Array.isArray(value)) return configured
    const known = new Set(configured.map((row) => row.value))
    return [
      ...configured,
      ...value
        .filter((item) => !known.has(item) && item !== store.custom[current.key])
        .map((item) => ({ value: item, label: item, description: undefined })),
    ]
  })
  const textual = createMemo(() => {
    if (confirm()) return false
    return formTextual(answerField())
  })
  const custom = createMemo(() => {
    return formCustom(answerField())
  })
  const multi = createMemo(() => answerField()?.type === "multiselect")
  // Секрет (#765): текст вводится, но не показывается — ни в поле, ни в обзоре; на экране — точки по числу знаков.
  const secret = createMemo(() => answerField()?.type === "secret")
  const [secretLength, setSecretLength] = createSignal(0)
  const placeholder = createMemo(() => {
    const current = answerField()
    if (current?.type === "secret" && current.placeholder) return current.placeholder
    if (current?.type === "string") {
      if (current.placeholder) return current.placeholder
      if (current.format === "email") return "name@example.com"
      if (current.format === "uri") return "https://example.com"
      if (current.format === "date") return "YYYY-MM-DD"
      if (current.format === "date-time") return "YYYY-MM-DDTHH:MM:SSZ"
    }
    if (current?.type === "number" || current?.type === "integer") {
      const minimum = typeof current.minimum === "number" ? current.minimum : undefined
      const maximum = typeof current.maximum === "number" ? current.maximum : undefined
      if (minimum !== undefined && maximum !== undefined) return `${minimum}-${maximum}`
      if (minimum !== undefined) return t("at least {minimum}", { minimum })
      if (maximum !== undefined) return t("at most {maximum}", { maximum })
    }
    return t("Type your answer")
  })
  const other = createMemo(() => custom() && store.selected === rows().length)
  const input = createMemo(() => store.custom[answerField()?.key ?? ""] ?? "")
  const customPicked = createMemo(() => {
    const value = input()
    if (!value) return false
    const answer = store.answers[answerField()?.key ?? ""]
    if (Array.isArray(answer)) return answer.includes(value)
    return answer === value
  })
  const customChecked = createMemo(() => customPicked() || (multi() && other() && store.editing))
  const actionLabel = createMemo(() => {
    if (confirm()) return t("submit")
    const external = externalField()
    if (external) {
      if (store.answers[external.key] === true) return t("continue")
      return store.externalReady[external.key] ? t("I finished") : t("open link")
    }
    if (multi()) {
      if (other() && store.editing) return t("done")
      if (other() && !input()) return t("edit")
      return t("toggle")
    }
    if (single()) return t("submit")
    return t("confirm")
  })

  onCleanup(() => {
    // A reply or cancel removes the form from data before this unmount runs, so a
    // form still listed here is only hidden by navigation and worth restoring.
    const pending = data.session.form
      .list(props.form.sessionID, props.form.location)
      ?.some((item) => item.id === props.form.id)
    if (!pending) return
    // Textual answers live in the editor until committed, so capture them here.
    const current = answerField()
    const snapshot = unwrap(store)
    drafts.set(props.form.id, {
      ...snapshot,
      custom:
        current && textarea && !textarea.isDestroyed
          ? { ...snapshot.custom, [current.key]: textarea.plainText }
          : snapshot.custom,
    })
  })

  // Refs publish after initialization so burst typing stays with the interceptor until the editor is ready.
  createEffect(() => {
    const target = inputTarget()
    if (!target || target.isDestroyed) return
    if (!active()) {
      target.blur()
      target.focusable = false
      return
    }
    target.focusable = true
    target.focus()
  })

  onCleanup(
    keymap.intercept("key", ({ event, consume }) => {
      if (!active()) return
      if (textual() || !other() || (store.editing && renderer.currentFocusedEditor === textarea)) return
      if (event.ctrl || event.meta || event.option || event.super || event.hyper) return
      if ((!store.editing && event.sequence === " ") || !/^[^\p{C}\p{Zl}\p{Zp}]$/u.test(event.sequence)) return
      const current = answerField()
      if (!current) return
      updateCustom(current, input() + event.sequence)
      if (!store.editing) setStore("editing", true)
      consume()
    }),
  )

  function answer(key: string, value: FormValue | undefined) {
    const field = fields().find((item) => item.key === key)
    setStore(
      "answers",
      key,
      Array.isArray(value) && value.length === 0 && field?.type === "multiselect" && !field.required
        ? undefined
        : value,
    )
    setStore("error", "")
  }

  function settle(request: () => Promise<void>) {
    if (sending()) return
    setSending(true)
    void request()
      .catch(showError)
      .finally(() => setSending(false))
  }

  function reply(answer: FormAnswer) {
    settle(() =>
      data.session.form.reply({ sessionID: props.form.sessionID, formID: props.form.id, answer }, props.form.location),
    )
  }

  function replySingle(field: FormAnswerField, value: FormValue) {
    const kept = remember()
    reply({ [field.key]: value, ...(kept ? { [BuffLongChat.REMEMBER]: kept } : {}) })
  }

  /** The «don't ask again» row under the cursor, if the cursor is on one. */
  const rememberRow = () => remembers[store.selected - rows().length - (custom() ? 1 : 0)]
  function toggleRemember(scope: BuffLongChat.Remember) {
    setRemember((was) => (was === scope ? undefined : scope))
  }

  function pick(value: FormValue, customValue?: string) {
    const current = answerField()
    if (!current) return
    const invalid = formValidateValue(current, value)
    if (invalid) {
      setStore("error", invalid)
      return
    }
    answer(current.key, value)
    if (customValue !== undefined) setStore("custom", current.key, customValue)
    if (single()) {
      replySingle(current, value)
      return
    }
    selectTab(store.tab + 1)
  }

  function toggle(value: string) {
    const current = answerField()
    if (!current) return
    answer(current.key, formToggleMultiselect(store.answers[current.key], value))
  }

  function updateCustom(current: FormAnswerField, value: string) {
    const previous = store.custom[current.key]
    if (previous === value) return
    setStore("custom", current.key, value)
    answer(
      current.key,
      current.type === "multiselect"
        ? formSetMultiselectCustom(store.answers[current.key], previous, value)
        : value || undefined,
    )
  }

  function selectTab(index: number) {
    const next = fields()[index]
    setStore("tab", index)
    setStore("selected", next && isFormAnswerField(next) ? formSelected(next, store.answers[next.key]) : 0)
    setStore("editing", false)
    setStore("error", "")
  }

  function selectOption() {
    const scope = rememberRow()
    if (scope) return toggleRemember(scope)
    if (other()) {
      if (!multi()) {
        setStore("editing", true)
        return
      }
      const value = input()
      if (value && customPicked()) {
        toggle(value)
        return
      }
      setStore("editing", true)
      return
    }
    const row = rows()[store.selected]
    if (!row) return
    if (multi()) {
      toggle(String(row.value))
      return
    }
    pick(row.value)
  }

  function pasteCustom(value: string) {
    const current = answerField()
    if (!current || textual() || !custom() || confirm()) return false
    setStore("selected", rows().length)
    updateCustom(current, input() + value)
    setStore("editing", true)
    return true
  }

  usePaste((event) => {
    if (!active()) return
    const value = stripAnsiSequences(decodePasteBytes(event.bytes)).replace(/\r\n?/g, "\n")
    if (store.editing && renderer.currentFocusedEditor === textarea) {
      textarea.insertText(value)
      event.preventDefault()
      return
    }
    if (!pasteCustom(value)) return
    event.preventDefault()
  })

  function pasteClipboard() {
    return clipboard
      .read()
      .then((content) => {
        if (!active() || content?.mime !== "text/plain") return
        const value = stripAnsiSequences(content.data).replace(/\r\n?/g, "\n")
        if (store.editing || textual()) {
          textarea?.insertText(value)
          return
        }
        pasteCustom(value)
      })
      .catch(toast.error)
  }

  function commitInput(text: string) {
    const current = answerField()
    if (!current) return false
    const isTextual = textual()
    const isMulti = multi()
    if (!text) {
      const value =
        !isTextual && isMulti
          ? formSetMultiselectCustom(store.answers[current.key], store.custom[current.key], "")
          : undefined
      if (isTextual || !isMulti) {
        const invalid = formValidateValue(current, value)
        if (invalid) {
          setStore("error", invalid)
          return false
        }
      }
      answer(current.key, value)
      setStore("custom", current.key, "")
      setStore("editing", false)
      return true
    }

    if (isTextual && (current.type === "number" || current.type === "integer")) {
      const value = Number(text)
      const invalid = formValidateValue(current, value)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, value)
    }

    if (isTextual && (current.type === "string" || current.type === "secret")) {
      const invalid = formValidateValue(current, text)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, text)
    }

    if (!isTextual && isMulti) {
      answer(current.key, formSetMultiselectCustom(store.answers[current.key], store.custom[current.key], text))
    }

    if (!isTextual && !isMulti) {
      const invalid = formValidateValue(current, text)
      if (invalid) {
        setStore("error", invalid)
        return false
      }
      answer(current.key, text)
    }

    const configured = current.type === "string" && current.options?.some((option) => option.value === text)
    // Несколько своих вариантов (#765): записанный становится строкой списка, поле «свой» снова пустое.
    setStore("custom", current.key, configured || (!isTextual && isMulti) ? "" : text)
    setStore("editing", false)
    return true
  }

  function submitInput(text: string, direction: 1 | -1 = 1) {
    if (!commitInput(text)) {
      if (direction === -1) selectTab((store.tab + direction + tabs()) % tabs())
      return
    }
    if (!single()) selectTab((store.tab + direction + tabs()) % tabs())
  }

  function selectTabFromMouse(target?: FormField) {
    const targetIndex = () => {
      const index = target ? fields().findIndex((field) => field === target) : fields().length
      return index === -1 ? fields().length : index
    }
    const move = () => selectTab(targetIndex())
    if (!textual() && !store.editing) {
      move()
      return
    }
    if (!commitInput(textarea?.plainText?.trim() ?? "")) {
      if (targetIndex() < store.tab) move()
      return
    }
    move()
  }

  function cancel() {
    settle(() =>
      data.session.form.cancel({ sessionID: props.form.sessionID, formID: props.form.id }, props.form.location),
    )
  }

  function showError(error: unknown) {
    setStore("error", errorMessage(error))
  }

  function openExternal() {
    const current = externalField()
    if (!current) return
    setStore("error", "")
    void openUrl(current.url)
      .then(() => setStore("externalReady", { ...store.externalReady, [current.key]: true }))
      .catch(() => setStore("error", t("Could not open the browser. Copy the URL and continue manually.")))
  }

  function copyExternal() {
    const current = externalField()
    if (!current) return
    void clipboard
      .write(current.url)
      .then(() => {
        setStore("externalReady", { ...store.externalReady, [current.key]: true })
        toast.show({ message: t("Copied URL to clipboard"), variant: "info" })
      })
      .catch(toast.error)
  }

  function acknowledgeExternal() {
    const current = externalField()
    if (!current) return
    if (store.answers[current.key] === true) {
      selectTab(store.tab + 1)
      return
    }
    if (!store.externalReady[current.key]) {
      openExternal()
      return
    }
    answer(current.key, true)
    selectTab(store.tab + 1)
  }

  function submit() {
    const unacknowledged = fields().find((field) => field.type === "external" && store.answers[field.key] !== true)
    if (unacknowledged) {
      setStore("error", t("External action must be acknowledged: {label}", { label: formLabel(unacknowledged) }))
      return
    }
    const invalid = fields()
      .filter(isFormAnswerField)
      .find((field) => formValidateValue(field, store.answers[field.key]))
    if (invalid) {
      setStore("error", formValidateValue(invalid, store.answers[invalid.key]) ?? t("Invalid answer"))
      return
    }
    reply(
      Object.fromEntries(
        fields().flatMap((field) => {
          const value = store.answers[field.key]
          return value === undefined ? [] : [[field.key, value] as const]
        }),
      ),
    )
  }

  onMount(() => onCleanup(keymap.mode.push(FORM_MODE)))
  const shortcuts = Keymap.useShortcuts()
  const chatKeys = () =>
    [shortcuts.get("session.page.up"), shortcuts.get("session.page.down")].filter((key) => key !== undefined).join("/")
  /** The folded line: which question it is and what it asks. */
  const foldedLine = () => {
    const current = field()
    const text = current ? (current.description ?? formLabel(current)) : props.form.title
    const place =
      current && !single() ? `${t("Field {n} of {total}", { n: store.tab + 1, total: fields().length })} · ` : ""
    return truncate(place + text.replace(/\s+/g, " "), Math.max(10, dimensions().width - 8))
  }

  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    priority: 2,
    enabled: !sending(),
    commands: [
      {
        id: "form.fold",
        title: folded() ? t("Unfold the question") : t("Fold the question and read the chat"),
        group: t("Form"),
        run: () => {
          setFolded(!folded())
        },
      },
    ],
  }))

  // Folded, the keys that would answer or dismiss only bring the question back.
  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    priority: 2,
    enabled: !sending() && folded(),
    commands: [
      { id: "app.exit", title: t("Unfold the question"), group: t("Form"), run: () => void setFolded(false) },
      ...["return", "escape"].map((bind) => ({
        bind,
        title: t("Unfold the question"),
        group: t("Form"),
        run: () => void setFolded(false),
      })),
    ],
  }))

  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    enabled: open() && !confirm() && answerField() !== undefined,
    commands: [
      {
        id: "prompt.paste",
        title: t("Paste from clipboard"),
        group: t("Form"),
        run: (_input, event) => {
          event?.preventDefault()
          event?.stopPropagation()
          return pasteClipboard()
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    mode: FORM_MODE,
    priority: 1,
    enabled: open() && (store.editing || textual()) && !confirm(),
    commands: [
      {
        id: "prompt.clear",
        title: t("Clear answer edit"),
        group: t("Form"),
        run() {
          const text = textarea?.plainText ?? ""
          if (!text) {
            if (textual()) {
              cancel()
              return
            }
            setStore("editing", false)
            return
          }
          textarea?.setText("")
        },
      },
      {
        bind: "escape",
        title: textual() ? t("Dismiss form") : t("Close answer edit"),
        group: t("Form"),
        run: () => {
          if (textual()) {
            cancel()
            return
          }
          setStore("editing", false)
        },
      },
      {
        bind: "tab",
        title: t("Next field"),
        group: t("Form"),
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          submitInput(text)
        },
      },
      {
        bind: "shift+tab",
        title: t("Previous field"),
        group: t("Form"),
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          submitInput(text, -1)
        },
      },
      {
        bind: "up",
        title: t("Leave answer edit"),
        group: t("Form"),
        run: () => {
          if (textual() || !textarea || textarea.isDestroyed || store.selected === 0) return false
          if (textarea.scrollY + textarea.visualCursor.visualRow > 0) return false
          setStore("editing", false)
          setStore("selected", store.selected - 1)
        },
      },
      {
        bind: "return",
        title: t("Submit answer edit"),
        group: t("Form"),
        run: () => {
          const text = textarea?.plainText?.trim() ?? ""
          const current = answerField()
          if (!current) return
          if (textual()) {
            submitInput(text)
            return
          }
          const wasMulti = multi()
          if (!commitInput(text) || wasMulti || !text) return
          if (single()) {
            replySingle(current, text)
            return
          }
          selectTab(store.tab + 1)
        },
      },
    ],
  }))

  Keymap.createLayer(() => {
    const total = rows().length + (custom() ? 1 : 0) + remembers.length
    const max = Math.min(rows().length + (custom() ? 1 : 0), 9)
    const external = externalField()

    return {
      mode: FORM_MODE,
      enabled: open() && !store.editing && !textual(),
      commands: [
        {
          id: "app.exit",
          title: t("Dismiss form"),
          group: t("Form"),
          run: cancel,
        },
        {
          bind: "left",
          title: t("Previous field"),
          group: t("Form"),
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        {
          bind: "h",
          title: t("Previous field"),
          group: t("Form"),
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        { bind: "right", title: t("Next field"), group: t("Form"), run: () => selectTab((store.tab + 1) % tabs()) },
        { bind: "l", title: t("Next field"), group: t("Form"), run: () => selectTab((store.tab + 1) % tabs()) },
        {
          bind: "tab",
          title: t("Next field"),
          group: t("Form"),
          run: () => selectTab((store.tab + 1) % tabs()),
        },
        {
          bind: "shift+tab",
          title: t("Previous field"),
          group: t("Form"),
          run: () => selectTab((store.tab - 1 + tabs()) % tabs()),
        },
        ...(external
          ? [
              {
                bind: "return",
                title:
                  store.answers[external.key] === true
                    ? t("Continue")
                    : store.externalReady[external.key]
                      ? t("Confirm completion")
                      : t("Open link"),
                group: t("Form"),
                run: acknowledgeExternal,
              },
              { bind: "c", title: t("Copy link"), group: t("Form"), run: copyExternal },
              { bind: "escape", title: t("Dismiss form"), group: t("Form"), run: cancel },
            ]
          : confirm()
            ? [
                {
                  bind: "return",
                  title: t("Submit form"),
                  group: t("Form"),
                  run: submit,
                },
                {
                  bind: "escape",
                  title: t("Dismiss form"),
                  group: t("Form"),
                  run: cancel,
                },
                { bind: "up", title: t("Scroll review"), group: t("Form"), run: () => review?.scrollBy(-1) },
                { bind: "k", title: t("Scroll review"), group: t("Form"), run: () => review?.scrollBy(-1) },
                { bind: "down", title: t("Scroll review"), group: t("Form"), run: () => review?.scrollBy(1) },
                { bind: "j", title: t("Scroll review"), group: t("Form"), run: () => review?.scrollBy(1) },
              ]
            : [
                ...Array.from({ length: max }, (_, index) => ({
                  bind: String(index + 1),
                  title: t("Select answer {n}", { n: index + 1 }),
                  group: t("Form"),
                  run: () => {
                    setStore("selected", index)
                    selectOption()
                  },
                })),
                {
                  bind: "up",
                  title: t("Previous answer"),
                  group: t("Form"),
                  run: () => setStore("selected", (store.selected - 1 + total) % total),
                },
                {
                  bind: "k",
                  title: t("Previous answer"),
                  group: t("Form"),
                  run: () => setStore("selected", (store.selected - 1 + total) % total),
                },
                {
                  bind: "down",
                  title: t("Next answer"),
                  group: t("Form"),
                  run: () => setStore("selected", (store.selected + 1) % total),
                },
                {
                  bind: "j",
                  title: t("Next answer"),
                  group: t("Form"),
                  run: () => setStore("selected", (store.selected + 1) % total),
                },
                { bind: "return", title: t("Select answer"), group: t("Form"), run: () => selectOption() },
                ...(multi()
                  ? [{ bind: "space", title: t("Toggle answer"), group: t("Form"), run: () => selectOption() }]
                  : longChat
                    ? [
                        {
                          bind: "space",
                          title: t("Don’t ask again"),
                          group: t("Form"),
                          run: () => {
                            const scope = rememberRow()
                            if (scope) toggleRemember(scope)
                          },
                        },
                      ]
                    : []),
                {
                  bind: "escape",
                  title: t("Dismiss form"),
                  group: t("Form"),
                  run: cancel,
                },
              ]),
      ],
    }
  })

  return (
    <box
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.background.action.primary.focused}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <Show when={sending()}>
        <box gap={1} paddingLeft={2} paddingRight={3} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.muted}>{props.form.title}</text>
          <Spinner>{t("Sending the answer…")}</Spinner>
        </box>
      </Show>
      <Show when={!sending() && folded()}>
        <box paddingLeft={2} paddingRight={3} paddingTop={1} paddingBottom={1} onMouseUp={() => setFolded(false)}>
          <text fg={theme.text.base}>{foldedLine()}</text>
          <box flexDirection="row" gap={2}>
            <text fg={theme.text.base}>
              {shortcuts.get("form.fold")} <span style={{ fg: theme.text.muted }}>{t("unfold")}</span>
            </text>
            <Show when={chatKeys()}>
              <text fg={theme.text.base}>
                {chatKeys()} <span style={{ fg: theme.text.muted }}>{t("read the chat")}</span>
              </text>
            </Show>
          </box>
        </box>
      </Show>
      <box visible={open()} gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box paddingLeft={1}>
          <text fg={theme.text.muted}>{props.form.title}</text>
        </box>
        <Show when={message()}>
          <box paddingLeft={1}>
            {/* Buff (#470): сообщение сервера — с разметкой, как в окне. */}
            <markdown
              syntaxStyle={syntax()}
              content={BuffMcp.messageMarkdown(message()!)}
              conceal
              internalBlockMode="top-level"
              fg={theme.markdown.text}
              bg={theme.background.raised.base}
            />
          </box>
        </Show>
        <Show when={!single() && !tabbed()}>
          <box flexDirection="row" gap={3} paddingLeft={1}>
            <text fg={theme.text.muted}>
              {confirm()
                ? t("Review")
                : t("Field {n} of {total}", {
                    n: Math.min(store.tab, fields().length - 1) + 1,
                    total: fields().length,
                  })}
            </text>
            <Show when={fields().length > 0}>
              <text fg={theme.text.muted}>
                · {t("{done}/{total} completed", { done: answered(), total: fields().length })}
              </text>
            </Show>
          </box>
        </Show>
        <Show when={!single() && tabbed()}>
          <box flexDirection="row" paddingLeft={1}>
            <For each={fields()}>
              {(item, index) => {
                const isTab = () => index() === store.tab
                const color = () =>
                  isTab()
                    ? theme.text.base
                    : tabHover() === index()
                      ? theme.text.formfield.focused
                      : theme.text.muted
                return (
                  <box
                    paddingRight={2}
                    backgroundColor={
                      isTab()
                        ? theme.background.formfield.selected
                        : tabHover() === index()
                          ? theme.background.formfield.focused
                          : theme.background.raised.base
                    }
                    onMouseOver={() => setTabHover(index())}
                    onMouseOut={() => setTabHover(null)}
                    onMouseUp={() => {
                      if (renderer.getSelection()?.getSelectedText()) return
                      selectTabFromMouse(item)
                    }}
                  >
                    <text fg={color()} attributes={isTab() ? TextAttributes.BOLD : undefined}>
                      {truncate(formLabel(item), 24)}
                    </text>
                  </box>
                )
              }}
            </For>
            <box
              backgroundColor={
                confirm()
                  ? theme.background.formfield.selected
                  : tabHover() === "confirm"
                    ? theme.background.formfield.focused
                    : theme.background.raised.base
              }
              onMouseOver={() => setTabHover("confirm")}
              onMouseOut={() => setTabHover(null)}
              onMouseUp={() => {
                if (renderer.getSelection()?.getSelectedText()) return
                selectTabFromMouse()
              }}
            >
              <text
                fg={
                  confirm()
                    ? theme.text.base
                    : tabHover() === "confirm"
                      ? theme.text.formfield.focused
                      : theme.text.muted
                }
                attributes={confirm() ? TextAttributes.BOLD : undefined}
              >
                {t("Submit")}
              </text>
            </box>
          </box>
        </Show>

        <Show when={!confirm() && externalField()}>
          {(external) => (
            <box paddingLeft={1} gap={1}>
              <Show when={external().title}>
                <text fg={theme.text.base}>{external().title}</text>
              </Show>
              <Show when={external().description}>
                <text fg={theme.text.muted}>{external().description}</text>
              </Show>
              <text
                fg={theme.text.action.primary.base}
                onMouseUp={() => {
                  if (renderer.getSelection()?.getSelectedText()) return
                  openExternal()
                }}
              >
                {external().url}
              </text>
              <text
                fg={store.answers[external().key] === true ? theme.text.feedback.success.base : theme.text.muted}
              >
                {store.answers[external().key] === true
                  ? `✓ ${t("Acknowledged")}`
                  : store.externalReady[external().key]
                    ? t("Complete the external action, then press enter to confirm.")
                    : t("Open or copy the URL, complete the external action, then confirm.")}
              </text>
            </box>
          )}
        </Show>

        <Show when={!confirm() && answerField()}>
          <box paddingLeft={1} gap={1}>
            <box>
              <text fg={theme.text.base}>{answerField()!.description ?? formLabel(answerField()!)}</text>
            </box>
            <Show when={textual() ? answerField()!.key : undefined} keyed>
              <box paddingLeft={1}>
                <Show when={secret()}>
                  <text fg={theme.text.base}>{secretLength() ? "•".repeat(secretLength()) : placeholder()}</text>
                </Show>
                <textarea
                  cursorStyle={config.cursor}
                  visible={!secret()}
                  onContentChange={() => {
                    if (!textarea || textarea.isDestroyed) return
                    setSecretLength(textarea.plainText.length)
                  }}
                  ref={(val: TextareaRenderable) => {
                    textarea = val
                    val.traits = { status: "ANSWER" }
                    setSecretLength(0)
                    queueMicrotask(() => {
                      if (val.isDestroyed) return
                      val.gotoLineEnd()
                      setInputTarget(val)
                    })
                  }}
                  initialValue={
                    answerField()!.type === "secret"
                      ? ""
                      : input() || formDisplayValue(answerField()!, store.answers[answerField()!.key], t("(none)"))
                  }
                  placeholder={placeholder()}
                  placeholderColor={theme.text.muted}
                  minHeight={1}
                  maxHeight={6}
                  textColor={theme.text.base}
                  focusedTextColor={theme.text.base}
                  cursorColor={theme.text.base}
                />
                <Show when={secret()}>
                  <text fg={theme.text.muted}>{t("Input is hidden")}</text>
                </Show>
              </box>
            </Show>
            <Show when={!textual()}>
              <box>
                <For each={rows()}>
                  {(row, i) => {
                    const active = () => i() === store.selected
                    const picked = () => {
                      const value = store.answers[answerField()?.key ?? ""]
                      if (Array.isArray(value)) return value.includes(String(row.value))
                      return value === row.value
                    }
                    return (
                      <box
                        onMouseMove={() => setStore("selected", i())}
                        onMouseDown={() => setStore("selected", i())}
                        onMouseUp={() => {
                          if (renderer.getSelection()?.getSelectedText()) return
                          selectOption()
                        }}
                      >
                        <box flexDirection="row">
                          <box
                            backgroundColor={active() ? theme.background.formfield.focused : theme.background.raised.base}
                            paddingRight={1}
                          >
                            <text
                              fg={active() ? theme.text.formfield.focused : theme.text.muted}
                            >{`${i() + 1}.`}</text>
                          </box>
                          <box
                            backgroundColor={active() ? theme.background.formfield.focused : theme.background.raised.base}
                            flexDirection="row"
                          >
                            <Show when={multi()}>
                              <text
                                width={4}
                                flexShrink={0}
                                fg={
                                  active()
                                    ? theme.text.formfield.focused
                                    : picked()
                                      ? theme.text.formfield.selected
                                      : theme.text.muted
                                }
                              >
                                [{picked() ? "✓" : " "}]
                              </text>
                            </Show>
                            <text fg={active() ? theme.text.formfield.focused : theme.text.formfield.base}>
                              {row.label}
                            </text>
                          </box>
                          <Show when={!multi()}>
                            <text fg={theme.text.formfield.selected}>{picked() ? " ✓" : ""}</text>
                          </Show>
                        </box>
                        <Show when={row.description}>
                          <box paddingLeft={multi() ? 7 : 3}>
                            <text fg={theme.text.muted}>{row.description}</text>
                          </box>
                        </Show>
                      </box>
                    )
                  }}
                </For>
                <Show when={custom()}>
                  <box
                    onMouseMove={() => setStore("selected", rows().length)}
                    onMouseDown={() => setStore("selected", rows().length)}
                    onMouseUp={() => {
                      if (renderer.getSelection()?.getSelectedText()) return
                      selectOption()
                    }}
                  >
                    <box flexDirection="row">
                      <box
                        backgroundColor={other() ? theme.background.formfield.focused : theme.background.raised.base}
                        paddingRight={1}
                      >
                        <text fg={other() ? theme.text.formfield.focused : theme.text.muted}>
                          {`${rows().length + 1}.`}
                        </text>
                      </box>
                      <box
                        flexDirection="row"
                        flexGrow={1}
                        backgroundColor={other() ? theme.background.formfield.focused : theme.background.raised.base}
                      >
                        <Show when={multi()}>
                          <text
                            width={4}
                            flexShrink={0}
                            fg={
                              other()
                                ? theme.text.formfield.focused
                                : customChecked()
                                  ? theme.text.formfield.selected
                                  : theme.text.muted
                            }
                          >
                            [{customChecked() ? "✓" : " "}]
                          </text>
                        </Show>
                        <Show
                          when={store.editing}
                          fallback={
                            <>
                              <text fg={other() ? theme.text.formfield.focused : theme.text.formfield.base}>
                                {input() || t("Type your own answer")}
                              </text>
                              <Show when={!multi() && customPicked()}>
                                <text fg={theme.text.formfield.selected}>✓</text>
                              </Show>
                            </>
                          }
                        >
                          <textarea
                            flexGrow={1}
                            cursorStyle={config.cursor}
                            ref={(val: TextareaRenderable) => {
                              textarea = val
                              val.traits = { status: "ANSWER" }
                              queueMicrotask(() => {
                                if (val.isDestroyed) return
                                val.setText(input())
                                val.gotoLineEnd()
                                setInputTarget(val)
                              })
                            }}
                            initialValue={input()}
                            placeholder={t("Type your own answer")}
                            placeholderColor={theme.text.muted}
                            minHeight={1}
                            maxHeight={6}
                            textColor={theme.text.formfield.focused}
                            focusedTextColor={theme.text.formfield.focused}
                            cursorColor={theme.text.formfield.focused}
                            onContentChange={(value) => {
                              const current = answerField()
                              if (!current || !textarea || textarea.isDestroyed) return
                              // Записанный свой вариант (#765) уже строка списка: поздний отклик поля его не возвращает.
                              if (!store.editing) return
                              updateCustom(current, typeof value === "string" ? value : textarea.plainText)
                            }}
                          />
                        </Show>
                      </box>
                    </box>
                  </box>
                </Show>
                <Show when={remembers.length > 0}>
                  <box paddingTop={1}>
                    <For each={remembers}>
                      {(scope, i) => {
                        const index = () => rows().length + (custom() ? 1 : 0) + i()
                        const focused = () => store.selected === index()
                        const on = () => remember() === scope
                        return (
                          <box
                            flexDirection="row"
                            backgroundColor={focused() ? theme.background.formfield.focused : theme.background.raised.base}
                            onMouseMove={() => setStore("selected", index())}
                            onMouseDown={() => setStore("selected", index())}
                            onMouseUp={() => toggleRemember(scope)}
                          >
                            <text
                              width={4}
                              flexShrink={0}
                              fg={
                                focused()
                                  ? theme.text.formfield.focused
                                  : on()
                                    ? theme.text.formfield.selected
                                    : theme.text.muted
                              }
                            >
                              [{on() ? "✓" : " "}]
                            </text>
                            <text fg={focused() ? theme.text.formfield.focused : theme.text.muted}>
                              {scope === "chat" ? t("Don’t ask again in this chat") : t("Don’t ask again")}
                            </text>
                          </box>
                        )
                      }}
                    </For>
                    <Show when={remember() === "always"}>
                      <text fg={theme.text.muted}>
                        {t("The answer will apply in every chat. To get the question back: Settings → Experimental.")}
                      </text>
                    </Show>
                  </box>
                </Show>
              </box>
            </Show>
          </box>
        </Show>

        <Show when={confirm()}>
          <scrollbox
            maxHeight={reviewMaxHeight()}
            contentOptions={{ minHeight: 0 }}
            scrollbarOptions={{ visible: false }}
            ref={(r: ScrollBoxRenderable) => (review = r)}
          >
            <box
              onSizeChange={function (this: BoxRenderable) {
                setReviewContentHeight(this.height)
              }}
            >
              <For each={fields()}>
                {(item) => {
                  if (item.type === "external") {
                    const acknowledged = () => store.answers[item.key] === true
                    return (
                      <box paddingLeft={1}>
                        <text>
                          <span style={{ fg: theme.text.muted }}>{truncate(formLabel(item), 40)}:</span>{" "}
                          <span
                            style={{
                              fg: acknowledged()
                                ? theme.text.feedback.success.base
                                : theme.text.feedback.error.base,
                            }}
                          >
                            {acknowledged() ? t("Acknowledged") : t("(acknowledgement required)")}
                          </span>
                        </text>
                      </box>
                    )
                  }
                  const value = () => formDisplayValue(item, store.answers[item.key], t("(none)"))
                  const answered = () => store.answers[item.key] !== undefined
                  const missing = () => !answered() && item.required === true
                  const invalid = () => formValidateValue(item, store.answers[item.key])
                  return (
                    <box paddingLeft={1}>
                      <text>
                        <span style={{ fg: theme.text.muted }}>{truncate(formLabel(item), 40)}:</span>{" "}
                        <span
                          style={{
                            fg:
                              invalid() || missing()
                                ? theme.text.feedback.error.base
                                : answered()
                                  ? theme.text.base
                                  : theme.text.muted,
                          }}
                        >
                          {invalid() ?? (answered() ? value() : missing() ? t("(required)") : t("(not answered)"))}
                        </span>
                      </text>
                    </box>
                  )
                }}
              </For>
            </box>
          </scrollbox>
        </Show>
      </box>
      <box
        visible={open()}
        flexDirection="row"
        flexShrink={0}
        gap={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        justifyContent="space-between"
      >
        <box flexDirection="row" gap={2}>
          <Show when={!single()}>
            <text fg={theme.text.base}>
              {"⇆"} <span style={{ fg: theme.text.muted }}>{t("tab")}</span>
            </text>
          </Show>
          <Show when={!confirm() && !textual() && !externalField() && !store.editing}>
            <text fg={theme.text.base}>
              {"↑↓"} <span style={{ fg: theme.text.muted }}>{t("select")}</span>
            </text>
          </Show>
          <Show when={confirm() && reviewContentHeight() > reviewMaxHeight()}>
            <text fg={theme.text.base}>
              {"↑↓"} <span style={{ fg: theme.text.muted }}>{t("scroll")}</span>
            </text>
          </Show>
          <text
            fg={theme.text.base}
            onMouseUp={() => {
              if (renderer.getSelection()?.getSelectedText()) return
              if (confirm()) submit()
              if (externalField()) acknowledgeExternal()
            }}
          >
            enter <span style={{ fg: theme.text.muted }}>{actionLabel()}</span>
          </text>
          <Show when={externalField()}>
            <text fg={theme.text.base} onMouseUp={copyExternal}>
              c <span style={{ fg: theme.text.muted }}>{t("copy")}</span>
            </text>
          </Show>
          <text fg={theme.text.base} onMouseUp={cancel}>
            esc <span style={{ fg: theme.text.muted }}>{store.editing && !textual() ? t("close") : t("dismiss")}</span>
          </text>
          {/* A narrow window or a problem with the answer takes this room: the keys work unnamed. */}
          <Show when={!store.error && dimensions().width >= 80}>
            <text fg={theme.text.base} onMouseUp={() => setFolded(true)}>
              {shortcuts.get("form.fold")} <span style={{ fg: theme.text.muted }}>{t("fold")}</span>
            </text>
            <Show when={dimensions().width >= 100 && chatKeys()}>
              <text fg={theme.text.base}>
                {chatKeys()} <span style={{ fg: theme.text.muted }}>{t("read the chat")}</span>
              </text>
            </Show>
          </Show>
        </box>
        <Show when={store.error}>
          <text fg={theme.text.feedback.error.base}>{store.error}</text>
        </Show>
      </box>
    </box>
  )
}
