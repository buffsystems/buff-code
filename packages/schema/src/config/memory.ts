export * as ConfigMemory from "./memory.js"

import { Schema } from "effect"
import { NonNegativeInt, PositiveInt, optional } from "../schema.js"

/**
 * Buff (#1137): limits of the memory index — the one file of memory a chat starts with. Each has a
 * built-in default; none refuses a write: past a limit the index is loaded in part and the model is
 * told to shorten it. And the switches of the two background passes.
 */
export class Info extends Schema.Class<Info>("Config.Memory")({
  index_max_lines: PositiveInt.pipe(optional).annotate({
    description: "Lines of a memory index loaded into a chat (default 200)",
  }),
  index_max_bytes: PositiveInt.pipe(optional).annotate({
    description: "Bytes of a memory index loaded into a chat (default 25000)",
  }),
  index_target_lines: PositiveInt.pipe(optional).annotate({
    description: "Lines the model is asked to bring an index over the limit down to (default 140)",
  }),
  index_near_percent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
    .pipe(optional)
    .annotate({
      description: "Share of a limit, in percent, from which the model is reminded to shorten the index (default 90)",
    }),
  index_line_soft_chars: PositiveInt.pipe(optional).annotate({
    description: "Length of an index line the model is asked to keep to (default 150)",
  }),
  index_line_warn_chars: PositiveInt.pipe(optional).annotate({
    description: "Length of an index line from which the model is told the line is too long (default 200)",
  }),
  extraction: Schema.Boolean.pipe(optional).annotate({
    description:
      "After a turn, a separate restricted pass saves memories the model missed (default true); BUFF_MEMORY_EXTRACTION=0|1 overrides",
  }),
  extraction_gate: Schema.Boolean.pipe(optional).annotate({
    description:
      "Before an extraction pass, one short request asks the model whether there is likely something to save; the pass runs only on yes (default true)",
  }),
  extraction_messages: PositiveInt.pipe(optional).annotate({
    description: "How many of the most recent chat messages an extraction pass looks at (default 20)",
  }),
  extraction_max_steps: PositiveInt.pipe(optional).annotate({
    description: "Steps an extraction pass may take before it stops (default 6)",
  }),
  extraction_max_chars: PositiveInt.pipe(optional).annotate({
    description:
      "Characters of the chat handed to an extraction pass, a second guard after the message window (default 24000)",
  }),
  consolidation: Schema.Boolean.pipe(optional).annotate({
    description:
      "From time to time a separate pass merges duplicate memories, fixes stale ones and keeps the index within its limits (default true); BUFF_MEMORY_CONSOLIDATION=0|1 overrides",
  }),
  consolidation_min_hours: PositiveInt.pipe(optional).annotate({
    description: "Consolidation runs no more often than once in this many hours (default 24)",
  }),
  consolidation_min_chats: PositiveInt.pipe(optional).annotate({
    description: "Consolidation runs only after this many chats since the last one (default 5)",
  }),
  idle_minutes: NonNegativeInt.pipe(optional).annotate({
    description: "Background passes of a chat run after it has been idle this many minutes; 0 — right after the turn (default 15)",
  }),
  min_interval_minutes: NonNegativeInt.pipe(optional).annotate({
    description:
      "Background passes of one chat run no more often than once in this many minutes; 0 — no interval (default 60)",
  }),
  usage_max_percent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
    .pipe(optional)
    .annotate({
      description:
        "Background passes run only while the Buff subscription window is used up to this percent (default 75)",
    }),
}) {}
