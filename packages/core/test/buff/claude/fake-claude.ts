// Подставной `claude` для тестов движка (#1174): на сообщение человека проигрывает записанный ход,
// на запросе разрешения ждёт ответа, на прерывании заканчивает ход отказом.
import { appendFileSync } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"

const fixture = (await Bun.file(path.join(import.meta.dir, "fixtures/turn-tool.jsonl")).text())
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { type: string; subtype?: string })
const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)

let waiting: (() => void) | undefined
let playing = false
let turns = 0
/** Сообщение, отложенное до конца хода (#1298): на него отвечает следующий ход. */
let late: string | undefined
/** Ход, начатый словом «жди», кончается, когда в него пришло ещё сообщение или его прервали. */
let more: (() => void) | undefined
let stopped = false

async function play(wait: boolean) {
  playing = true
  turns++
  if (turns > 1) {
    // Второй ход — ответ текстом, который долго идёт: его прерывают.
    say({
      type: "stream_event",
      event: { type: "message_start", message: { id: "msg_slow" } },
      parent_tool_use_id: null,
    })
    await new Promise<void>((resolve) => (waiting = resolve))
    say({ type: "result", subtype: "error_during_execution", is_error: true, result: null })
    playing = false
    stopped = false
    return
  }
  for (const item of fixture) {
    if (!playing) return
    if (item.type === "result" && wait) {
      if (!late) await new Promise<void>((resolve) => (more = resolve))
      if (late && !stopped) await Bun.sleep(100)
      if (stopped) {
        stopped = false
        say({ type: "result", subtype: "error_during_execution", is_error: true, result: null })
        continue
      }
    }
    say(item)
    if (item.type === "control_request") await new Promise<void>((resolve) => (waiting = resolve))
  }
  playing = false
  if (late) await answerLate(late)
}

/** Как настоящий: следующий ход объявляется не вместе с итогом прошлого, а чуть позже. */
async function answerLate(uuid: string) {
  late = undefined
  await Bun.sleep(100)
  say({ type: "command_lifecycle", command_uuid: uuid, state: "started" })
  say(fixture.find((item) => item.subtype === "init"))
  await Bun.sleep(100)
  if (stopped) return say({ type: "result", subtype: "error_during_execution", is_error: true, result: null })
  const event = (value: unknown) => say({ type: "stream_event", event: value, parent_tool_use_id: null })
  event({ type: "message_start", message: { id: "msg_late" } })
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "LATE ANSWER" } })
  event({ type: "content_block_stop", index: 0 })
  event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } })
  event({ type: "message_stop" })
  say({ type: "result", subtype: "success", is_error: false, result: "LATE ANSWER" })
}

// #1310: как настоящий, отказывается продолжать с сообщения, которого в сессии нет.
const at = process.argv[process.argv.indexOf("--resume-session-at") + 1]
if (process.env.BUFF_FAKE_ARGS) appendFileSync(process.env.BUFF_FAKE_ARGS, `${process.argv.slice(2).join(" ")}\n`)
const lost = process.argv.includes("--resume-session-at") && at?.startsWith("lost")
/** Ход, начатый словом «сожми», — сжатие истории: граница и сводка, без ответа модели. */
function compact() {
  say(fixture.find((item) => item.subtype === "init"))
  say({ type: "system", subtype: "compact_boundary", uuid: "boundary" })
  say({ type: "user", uuid: "summary", message: { role: "user", content: "Summary: …" }, parent_tool_use_id: null })
  say({ type: "result", subtype: "success", is_error: false, result: "" })
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as {
    type: string
    uuid?: string
    priority?: string
    request_id?: string
    request?: { subtype: string }
  }
  if (message.type === "user" && process.env.BUFF_FAKE_ARGS) appendFileSync(process.env.BUFF_FAKE_ARGS, `${line}\n`)
  if (message.type === "user" && lost) {
    const errors = [`No message found with message.uuid of: ${at}`]
    say({ type: "result", subtype: "error_during_execution", is_error: true, errors })
    process.exit(1)
  }
  if (message.type === "user" && line.includes("сожми")) compact()
  else if (message.type === "user" && message.priority === "next" && message.uuid) {
    late = message.uuid
    say({ type: "command_lifecycle", command_uuid: late, state: "queued" })
    more?.()
  } else if (message.type === "user") void play(line.includes("жди"))
  if (message.type === "control_response") waiting?.()
  if (message.type === "control_request") {
    say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } })
    if (message.request?.subtype === "interrupt") {
      stopped = true
      waiting?.()
      more?.()
    }
  }
}
