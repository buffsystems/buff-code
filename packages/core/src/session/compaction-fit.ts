export * as SessionCompactionFit from "./compaction-fit.js"

import type { SessionMessage } from "./message.js"

/**
 * Buff (#1154): the retelling request has to fit the model's window even when the history no longer
 * does — otherwise a chat that overflowed can neither compact nor go on. Tool calls and their
 * results give way first: each long text is cut to one common length, keeping its start and end.
 * When the words alone are over the window, the history is retold in parts, each part after the
 * first carrying the summary of the parts before it. Only the request is cut; the stored history
 * stays whole.
 */

/** A tool result this short is kept whole: a few lines cost less than one more retelling part. */
const SHORTEST = 2_000

type Weigh = (message: SessionMessage.Info) => number

/** Parts of the history to retell in turn; one part when it fits. `budget` — for the whole request. */
export function plan(messages: readonly SessionMessage.Info[], weigh: Weigh, budget: number, part: number) {
  const total = (list: readonly SessionMessage.Info[]) => list.reduce((sum, message) => sum + weigh(message), 0)
  if (total(messages) <= budget) return [messages]
  const results = (cap: number) => messages.map((message) => cut(message, cap, false))
  if (total(results(SHORTEST)) <= budget)
    return [results(largest(SHORTEST, longest(messages, false), (cap) => total(results(cap)) <= budget))]
  if (part <= 0) return [messages]
  return split(results(SHORTEST), weigh, part)
}

/** Keeps the start and the end of a long text, and says how much of the middle is gone. */
export function cutMiddle(value: string, keep: number) {
  if (value.length <= keep) return value
  const head = safeEnd(value, Math.ceil(keep / 2))
  const tail = safeStart(value, value.length - Math.floor(keep / 2))
  return `${value.slice(0, head)}\n[… ${tail - head} characters cut …]\n${value.slice(tail)}`
}

/** Greedy parts within `part`; a message heavier than a part alone has its every text cut to fit. */
function split(messages: readonly SessionMessage.Info[], weigh: Weigh, part: number) {
  return messages.reduce<SessionMessage.Info[][]>((parts, message) => {
    const fitted =
      weigh(message) <= part
        ? message
        : cut(
            message,
            largest(0, longest([message], true), (cap) => weigh(cut(message, cap, true)) <= part),
            true,
          )
    const last = parts.at(-1)
    if (last && last.reduce((sum, item) => sum + weigh(item), 0) + weigh(fitted) <= part) {
      last.push(fitted)
      return parts
    }
    return [...parts, [fitted]]
  }, [])
}

/** The largest length in [low, high] that `fits`, or `low` when none does. */
function largest(low: number, high: number, fits: (cap: number) => boolean) {
  const search = (from: number, to: number): number => {
    if (from >= to) return from
    const middle = Math.ceil((from + to) / 2)
    return fits(middle) ? search(middle, to) : search(from, middle - 1)
  }
  return search(low, Math.max(low, high))
}

function longest(messages: readonly SessionMessage.Info[], every: boolean) {
  const lengths = messages.flatMap((message) => texts(message, every))
  return lengths.length === 0 ? 0 : Math.max(...lengths)
}

/** Lengths of the texts `cut` shortens: tool calls, their results and shell output; with `every` the words too. */
function texts(message: SessionMessage.Info, every: boolean): number[] {
  if (message.type === "shell") return [message.output?.output.length ?? 0]
  if (message.type === "assistant")
    return message.content.flatMap((part) => {
      if (part.type !== "tool") return every ? [part.text.length] : []
      if (part.state.status === "streaming") return []
      const inputs = Object.values(part.state.input).flatMap((value) =>
        typeof value === "string" ? [value.length] : [],
      )
      if (part.state.status !== "completed") return inputs
      return [...inputs, ...part.state.content.flatMap((item) => (item.type === "text" ? [item.text.length] : []))]
    })
  if (!every) return []
  if (message.type === "user" || message.type === "synthetic" || message.type === "skill") return [message.text.length]
  return []
}

function cut(message: SessionMessage.Info, cap: number, every: boolean): SessionMessage.Info {
  if (message.type === "shell")
    return message.output
      ? { ...message, output: { ...message.output, output: cutMiddle(message.output.output, cap) } }
      : message
  if (message.type === "assistant")
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== "tool") return every ? { ...part, text: cutMiddle(part.text, cap) } : part
        if (part.state.status === "streaming") return part
        // A call's own arguments can be as bulky as its result: a whole file being written.
        const input = Object.fromEntries(
          Object.entries(part.state.input).map(([key, value]) => [
            key,
            typeof value === "string" ? cutMiddle(value, cap) : value,
          ]),
        )
        if (part.state.status !== "completed") return { ...part, state: { ...part.state, input } }
        const shorten = (item: SessionMessage.ToolStateCompleted["content"][number]) =>
          item.type === "text" ? { ...item, text: cutMiddle(item.text, cap) } : item
        const [first, ...rest] = part.state.content
        return { ...part, state: { ...part.state, input, content: [shorten(first), ...rest.map(shorten)] } }
      }),
    }
  if (!every) return message
  if (message.type === "user" || message.type === "synthetic" || message.type === "skill")
    return { ...message, text: cutMiddle(message.text, cap) }
  return message
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff
/** Never ends between the halves of a surrogate pair. */
const safeEnd = (value: string, end: number) => (end > 0 && isHigh(value.charCodeAt(end - 1)) ? end - 1 : end)
/** Never starts on the second half of a surrogate pair. */
const safeStart = (value: string, start: number) =>
  start > 0 && isHigh(value.charCodeAt(start - 1)) ? start + 1 : start
