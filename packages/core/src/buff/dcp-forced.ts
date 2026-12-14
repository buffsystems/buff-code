export * as BuffDcpForced from "./dcp-forced.js"

import type { SessionMessage } from "../session/message.js"

/**
 * Buff (#1142): what happens when the history reaches the backstop (90% of the window). With the
 * pruning plugin loaded, the model is first made to call the plugin's `compress` tool: it replaces
 * ranges of the history with its own summaries and keeps the rest word for word. The built-in
 * compaction retells the whole history and runs only when that could not be done or did not help.
 *
 * The plugin applies a compression when a request is built, so the size it left is known only from
 * the usage of the next request — hence `measure`.
 */

export const TOOL = "compress"

export type Decision =
  /** Make the model call `compress` in this request. */
  | "compress"
  /** The model has just compressed: send an ordinary request and judge by its usage. */
  | "measure"
  /** Retell the history with the built-in compaction. */
  | "summarise"

const compression = (message: SessionMessage.Info | undefined) =>
  message?.type === "assistant"
    ? message.content.find((part) => part.type === "tool" && part.name === TOOL)
    : undefined

export const decide = (messages: readonly SessionMessage.Info[], tools: readonly string[]): Decision => {
  if (!tools.includes(TOOL)) return "summarise"
  const answers = messages.filter((message) => message.type === "assistant")
  const last = compression(answers.at(-1))
  if (last?.type === "tool") return last.state.status === "completed" ? "measure" : "summarise"
  return compression(answers.at(-2)) ? "summarise" : "compress"
}
