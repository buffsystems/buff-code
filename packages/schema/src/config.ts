export * as Config from "./config.js"

import { Schema } from "effect"
import { ephemeral, inventory } from "./event.js"
import { Permission } from "./permission.js"
import { AbsolutePath, optional, NonNegativeInt } from "./schema.js"
import { ConfigAgent } from "./config/agent.js"
import { ConfigMedia } from "./config/media.js"
import { ConfigCompaction } from "./config/compaction.js"
import { ConfigCommand } from "./config/command.js"
import { ConfigExperimental } from "./config/experimental.js"
import { ConfigFormatter } from "./config/formatter.js"
import { ConfigLSP } from "./config/lsp.js"
import { ConfigMCP } from "./config/mcp.js"
import { ConfigMemory } from "./config/memory.js"
import { ConfigInstructionFiles } from "./config/instruction-files.js"
import { ConfigModel } from "./config/model.js"
import { ConfigPlugin } from "./config/plugin.js"
import { ConfigProvider } from "./config/provider.js"
import { ConfigReference } from "./config/reference.js"
import { ConfigThinkingBudget } from "./config/thinking-budget.js"
import { ConfigWebSearch } from "./config/websearch.js"
import { ConfigToolOutput } from "./config/tool-output.js"
import { ConfigWatcher } from "./config/watcher.js"
import { ConfigWarming } from "./config/warming.js"
import { ConfigWorktree } from "./config/worktree.js"

export class Info extends Schema.Class<Info>("Config.Info")({
  $schema: optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.String.pipe(optional).annotate({
    description: "Default shell to use for terminal and shell tool execution",
  }),
  model: ConfigModel.Selection.pipe(optional).annotate({
    description: "Default model to use when no session or agent model is selected",
  }),
  default_agent: Schema.String.pipe(optional).annotate({
    description: "Default primary agent to use when no session agent is selected",
  }),
  thinking: Schema.String.pipe(optional).annotate({
    description: "Default thinking level (model variant id) for a new session when it names none",
  }),
  // Buff (#1301)
  subagent_thinking: Schema.String.pipe(optional).annotate({
    description:
      "Thinking level (model variant id) every subagent runs at, whatever the level of the chat that started it; absent, a subagent takes the chat's own",
  }),
  // Buff (#1301): thinking without end within one step — closed with what has been thought so far.
  thinking_budget: ConfigThinkingBudget.Info.pipe(optional).annotate({
    description: "How many tokens a model may think within one step, per thinking level; absent, there is no limit",
  }),
  context: NonNegativeInt.pipe(optional).annotate({
    description: "Default context window cap in tokens for a new session; 0 or absent — the model's whole window",
  }),
  update: Schema.Literals(["disable", "notify", "auto"]).pipe(optional).annotate({
    description: "Disable updates, notify when one is available, or install updates automatically",
  }),
  share: Schema.Literals(["manual", "auto", "disabled"]).pipe(optional).annotate({
    description: "Control whether sessions may be shared manually, automatically, or not at all",
  }),
  enterprise: Schema.Struct({
    url: Schema.String.pipe(optional),
  })
    .pipe(optional)
    .annotate({
      description: "Enterprise sharing service configuration",
    }),
  username: Schema.String.pipe(optional).annotate({
    description: "Username displayed in conversations and used for telemetry identity",
  }),
  permissions: Permission.Ruleset.pipe(optional).annotate({
    description: "Ordered tool permission rules applied to agent tool use",
  }),
  agents: Schema.Record(Schema.String, ConfigAgent.Info).pipe(optional).annotate({
    description: "Named built-in agent overrides and custom agent definitions",
  }),
  snapshots: Schema.Boolean.pipe(optional).annotate({
    description: "Enable snapshots used for undo and revert behavior",
  }),
  watcher: ConfigWatcher.Info.pipe(optional).annotate({
    description: "Filesystem watcher configuration",
  }),
  formatter: ConfigFormatter.Info.pipe(optional).annotate({
    description: "Enable built-in formatters or configure formatter overrides",
  }),
  lsp: ConfigLSP.Info.pipe(optional).annotate({
    description: "Enable built-in language servers or configure server overrides",
  }),
  media: ConfigMedia.Info.pipe(optional).annotate({
    description: "Media processing configuration",
  }),
  tool_output: ConfigToolOutput.Info.pipe(optional).annotate({
    description: "Tool output truncation thresholds",
  }),
  mcp: ConfigMCP.Info.pipe(optional).annotate({
    description: "MCP server configuration",
  }),
  compaction: ConfigCompaction.Info.pipe(optional).annotate({
    description: "Conversation compaction behavior",
  }),
  // Buff (#1184): the same tool call repeated with the same result — told at the limit, ended at twice it.
  tool_repeat_limit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
    .pipe(optional)
    .annotate({
      description:
        "How many identical tool calls in a row (same tool, same arguments, same result) make the model be told it is repeating itself; at twice the number the turn ends. 5 by default, 0 switches the guard off",
    }),
  // Buff (#1137): limits of the memory index.
  memory: ConfigMemory.Info.pipe(optional).annotate({
    description: "Limits of the memory index a chat starts with",
  }),
  // Buff (#1137): how instruction files are found and loaded.
  instruction_files: ConfigInstructionFiles.Info.pipe(optional).annotate({
    description: "How instruction files (AGENTS.md and compatible names) are found and loaded",
  }),
  skills: Schema.String.pipe(Schema.Array, optional).annotate({
    description: "Additional paths or URLs to discover skills from",
  }),
  commands: Schema.Record(Schema.String, ConfigCommand.Info).pipe(optional).annotate({
    description: "Named slash command definitions",
  }),
  instructions: Schema.String.pipe(Schema.Array, optional).annotate({
    description: "Additional paths or URLs supplying ambient instructions",
  }),
  references: ConfigReference.Info.pipe(optional).annotate({
    description: "Named local directories or Git repositories available as external context",
  }),
  websearch: ConfigWebSearch.Selection.pipe(optional).annotate({
    description: "Web search provider selection",
  }),
  plugins: ConfigPlugin.Plugins.pipe(optional).annotate({
    description: "Ordered plugin enablement directives and external package declarations",
  }),
  worktree: ConfigWorktree.Info.pipe(optional).annotate({
    description: "Directory defaults for local worktree creation",
  }),
  warming: ConfigWarming.Warming.pipe(optional).annotate({
    description: "Keep recently active sessions warm with transient model requests (default: false)",
  }),
  providers: Schema.Record(Schema.String, ConfigProvider.Info).pipe(optional),
  experimental: ConfigExperimental.Info.pipe(optional),
}) {}

export const Patch = Schema.Struct({
  shell: Schema.NullOr(Schema.String).pipe(optional),
  thinking: Schema.NullOr(Schema.String).pipe(optional),
  context: Schema.NullOr(NonNegativeInt).pipe(optional),
  // Buff (#1137): numbers of memory and instruction files by their config key; null removes the key.
  memory: Schema.Record(Schema.String, Schema.NullOr(Schema.Number)).pipe(optional),
  instruction_files: Schema.Record(Schema.String, Schema.NullOr(Schema.Number)).pipe(optional),
  // Buff (#1142): switches of the experimental section by their config key; null removes the key.
  // Buff (#1145): the long-chat warnings and the length of the person's messages kept by a compression.
  experimental: Schema.Struct({
    code_mode_only: Schema.NullOr(Schema.Boolean).pipe(optional),
    long_chat_warnings: Schema.NullOr(Schema.Boolean).pipe(optional),
    long_chat_tokens: Schema.NullOr(NonNegativeInt).pipe(optional),
    long_chat_idle_minutes: Schema.NullOr(NonNegativeInt).pipe(optional),
    // Buff (#1157): the remembered answer after a pause; null — ask again.
    long_chat_pause: Schema.NullOr(Schema.Literals(["compress", "continue"])).pipe(optional),
    compress_user_message_tokens: Schema.NullOr(NonNegativeInt).pipe(optional),
  }).pipe(optional),
}).annotate({ identifier: "Config.Patch" })
export interface Patch extends Schema.Schema.Type<typeof Patch> {}

export class Document extends Schema.Class<Document>("Config.Document")({
  type: Schema.Literal("document"),
  path: AbsolutePath.pipe(optional),
  info: Info,
}) {}

export class Directory extends Schema.Class<Directory>("Config.Directory")({
  type: Schema.Literal("directory"),
  path: AbsolutePath,
}) {}

export const Entry = Schema.Union([Document, Directory]).annotate({
  identifier: "Config.Entry",
})
export type Entry = typeof Entry.Type

const Updated = ephemeral({
  type: "config.updated",
  schema: {},
})

export const Event = { Updated, Definitions: inventory(Updated) }
