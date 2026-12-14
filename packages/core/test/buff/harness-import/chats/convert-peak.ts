// Buff (#1138): переводит один журнал Claude Code в отдельном процессе и печатает, насколько при
// этом вырос процесс. Отдельный процесс — чтобы мусор и кучи других тестов набора не попадали в замер.
import { HarnessChatsClaudeCode } from "../../../../src/buff/harness-import/chats/index"

const file = process.argv[2]!
// Живая память — после полной сборки мусора: что лишь ждёт сборщика, не держится чтением.
const live = () => {
  Bun.gc(true)
  const used = process.memoryUsage()
  return used.heapUsed + used.external
}
const before = live()
let peak = before
let samples = 0
const timer = setInterval(() => {
  samples++
  peak = Math.max(peak, live())
}, 5)
const chat = await HarnessChatsClaudeCode.convert(file, { home: "/w", untitled: "x" })
clearInterval(timer)
peak = Math.max(peak, live())
console.log(
  JSON.stringify({
    records: chat.stats.records,
    tools: chat.stats.tools,
    messages: chat.data.messages.filter((m) => m.type !== "idle").length,
    blobs: chat.stats.skipped["api-request-blob"],
    growth: peak - before,
    samples,
  }),
)
