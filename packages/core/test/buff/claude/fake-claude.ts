// Подставной `claude` для тестов движка (#1174): на сообщение человека проигрывает записанный ход,
// на запросе разрешения ждёт ответа, на прерывании заканчивает ход отказом.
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

async function play() {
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
    return
  }
  for (const item of fixture) {
    if (!playing) return
    say(item)
    if (item.type === "control_request") await new Promise<void>((resolve) => (waiting = resolve))
  }
  playing = false
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as { type: string; request_id?: string; request?: { subtype: string } }
  if (message.type === "user") void play()
  if (message.type === "control_response") waiting?.()
  if (message.type === "control_request") {
    say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } })
    if (message.request?.subtype === "interrupt") waiting?.()
  }
}
