// Buff (#973): ответ старого сервиса на промпт памяти — заметками. Ответ — список «- …»; бывает и
// просто строками. «Ничего не сохранено» — не заметка; строки самого промпта, если сервис его
// повторил, — тоже.
const NOTHING = new Set(["nothing saved", "ничего не сохранено"])

const lineOf = (line: string) =>
  line
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
    .replace(/^\*\*|\*\*$/g, "")
    .replace(/[«»"]/g, "")
    .trim()

export function pastedNotes(text: string, prompts: readonly string[]): string[] {
  const echoed = new Set(prompts.flatMap((p) => p.split("\n").map(lineOf).filter(Boolean)))
  const out: string[] = []
  for (const raw of text.split("\n")) {
    if (/^\s*(#|```)/.test(raw)) continue
    const line = lineOf(raw)
    if (!line || echoed.has(line) || NOTHING.has(line.toLowerCase().replace(/[.!]$/, ""))) continue
    if (!out.includes(line)) out.push(line)
  }
  return out
}
