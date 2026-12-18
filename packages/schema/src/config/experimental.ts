export * as ConfigExperimental from "./experimental.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "../schema.js"
import { ConfigPolicy } from "./policy.js"

export class Info extends Schema.Class<Info>("ConfigExperimental.Info")({
  portable_shell_scanner: Schema.Boolean.pipe(optional).annotate({
    description: "Enable the experimental portable shell permission scanner. Defaults to false.",
  }),
  subagent_depth: NonNegativeInt.pipe(optional).annotate({
    description: "Maximum subagent nesting depth. Defaults to 1.",
  }),
  shell_timeout_ms: NonNegativeInt.pipe(optional).annotate({
    description:
      "Default timeout for foreground shell commands in milliseconds; 0 disables it. Defaults to 120000. A call's own timeout always wins.",
  }),
  // Buff (#1142)
  code_mode_only: Schema.Boolean.pipe(optional).annotate({
    description:
      "Offer the built-in file, search, shell and edit tools only inside Code Mode (`execute`), not as direct tools. Defaults to false: both ways are offered.",
  }),
  // Buff (#1145)
  long_chat_warnings: Schema.Boolean.pipe(optional).annotate({
    description:
      "Warn before continuing a long chat after a pause and before switching the mode of a long chat. Defaults to true.",
  }),
  long_chat_tokens: NonNegativeInt.pipe(optional).annotate({
    description: "From what context size, in tokens, a chat counts as long for those warnings. Defaults to 100000.",
  }),
  long_chat_idle_minutes: NonNegativeInt.pipe(optional).annotate({
    description:
      "After how many minutes without an answer continuing a long chat is warned about: the provider's cache is gone by then. Defaults to 30.",
  }),
  // Buff (#1157)
  long_chat_pause: Schema.Literals(["ask", "compress", "continue"]).pipe(optional).annotate({
    description:
      "What to do when a long chat is continued after a pause: ask, shorten it first (compress) or continue as is. Defaults to ask.",
  }),
  compress_user_message_tokens: NonNegativeInt.pipe(optional).annotate({
    description:
      "How many tokens of each of the person's messages a compression of the history keeps word for word. Defaults to 2000.",
  }),
  policies: ConfigPolicy.Info.pipe(Schema.Array, optional).annotate({
    description: "Ordered policies controlling access to configured resources",
  }),
}) {}
