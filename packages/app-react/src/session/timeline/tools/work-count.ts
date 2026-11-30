// What a stretch of work came to (#1021): steps — the model's rounds, calls — the tools it called.
// A Code Mode call counts the tool calls made inside it, the way the phone lists them.

import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"

export type WorkCount = { steps: number; calls: number }

/** How many tool calls one call stands for: a code call — the calls made inside it. */
export function toolCalls(tool: SessionMessageAssistantTool): number {
  const metadata = "metadata" in tool.state ? tool.state.metadata : undefined
  const nested = metadata && typeof metadata === "object" ? (metadata as { toolCalls?: unknown }).toolCalls : undefined
  return tool.name === "execute" && Array.isArray(nested) && nested.length > 0 ? nested.length : 1
}

/** A helper's work so far: its transcript's rounds and calls. */
export function helperWork(messages: readonly SessionMessageInfo[]): WorkCount {
  return messages.reduce<WorkCount>(
    (count, message) =>
      message.type !== "assistant"
        ? count
        : {
            steps: count.steps + 1,
            calls:
              count.calls +
              message.content.reduce((sum, part) => sum + (part.type === "tool" ? toolCalls(part) : 0), 0),
          },
    { steps: 0, calls: 0 },
  )
}
