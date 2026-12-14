export * as ConfigInstructionFiles from "./instruction-files.js"

import { Schema } from "effect"
import { PositiveInt, optional } from "../schema.js"

/**
 * Buff (#1137): how instruction files (AGENTS.md and the names of other clients) are found and
 * loaded. Every value has a built-in default.
 */
export class Info extends Schema.Class<Info>("Config.InstructionFiles")({
  compat: Schema.Literals(["fallback", "both", "none"]).pipe(optional).annotate({
    description:
      "CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md: read only where no AGENTS.md is found (fallback, the default), read beside AGENTS.md (both), or never (none)",
  }),
  exclude: Schema.String.pipe(Schema.Array, optional).annotate({
    description:
      "Glob patterns of instruction files to skip, matched against absolute paths; merged across config files",
  }),
  sources: Schema.Literals(["user", "project", "local"]).pipe(Schema.Array, optional).annotate({
    description:
      "Whose instruction files are read: the user's own (user), the project's (project), the private ones inside a project (local). Default: all three; an empty list reads none. Memory is not affected. BUFF_INSTRUCTION_SOURCES overrides",
  }),
  max_file_bytes: PositiveInt.pipe(optional).annotate({
    description: "An instruction file larger than this is skipped with a warning (default 4194304)",
  }),
  startup_warn_chars: PositiveInt.pipe(optional).annotate({
    description:
      "A warning is shown when the instructions loaded at the start of a chat exceed this many characters in total (default 40000)",
  }),
  on_demand_max_chars: PositiveInt.pipe(optional).annotate({
    description:
      "A nested instruction file loaded on demand is cut to this many characters, with a note to read the rest (default 40000)",
  }),
  extra_directories: Schema.Boolean.pipe(optional).annotate({
    description: "Also load the instruction files of the project's additional directories (default false)",
  }),
  import_depth: PositiveInt.pipe(optional).annotate({
    description: "How deep @path imports inside instruction files are followed (default 4)",
  }),
  rules_max_expanded_patterns: PositiveInt.pipe(optional).annotate({
    description:
      "How many patterns the brace groups in one rule's paths may expand to; a pattern past the budget is used unexpanded (default 1000)",
  }),
  rules_max_expanded_bytes: PositiveInt.pipe(optional).annotate({
    description: "How many bytes the expanded patterns of one rule's paths may take (default 4194304)",
  }),
}) {}
