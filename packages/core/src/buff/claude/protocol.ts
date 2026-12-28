// Buff (#1174): язык, которым Buff Code говорит с установленным у человека Claude Code.
//
// `claude -p --input-format stream-json --output-format stream-json` — строка JSON на событие в обе
// стороны. Наружу идут сообщения человека и управляющие запросы (`control_request`), внутрь — ход
// модели (`stream_event` — события Messages API как есть), итог хода (`result`), лимиты, фоновые
// задачи и встречные запросы: разрешение на инструмент и вызовы наших инструментов (`mcp_message`).
// Формат Anthropic описывает слабо и меняет между версиями, поэтому здесь читается только то, что
// нужно движку, а незнакомое пропускается; разбор закреплён тестами на записанных потоках.
export * as ClaudeProtocol from "./protocol.js"

import { Option, Schema } from "effect"

const Fields = Schema.Record(Schema.String, Schema.Unknown)
const Parent = Schema.optional(Schema.NullOr(Schema.String))

export const Usage = Schema.Struct({
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cache_creation_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  output_tokens_details: Schema.optional(
    Schema.NullOr(Schema.Struct({ thinking_tokens: Schema.optional(Schema.Number) })),
  ),
})
export type Usage = typeof Usage.Type

const Init = Schema.Struct({
  type: Schema.tag("system"),
  subtype: Schema.tag("init"),
  session_id: Schema.String,
  model: Schema.String,
  permissionMode: Schema.optional(Schema.String),
  claude_code_version: Schema.optional(Schema.String),
  apiKeySource: Schema.optional(Schema.String),
})

const TaskStarted = Schema.Struct({
  type: Schema.tag("system"),
  subtype: Schema.tag("task_started"),
  task_id: Schema.String,
  tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.String),
  is_backgrounded: Schema.optional(Schema.Boolean),
  /** `local_agent` — субагент, `local_bash` — команда. */
  task_type: Schema.optional(Schema.String),
  subagent_type: Schema.optional(Schema.String),
  /** Что поручено субагенту. */
  prompt: Schema.optional(Schema.String),
})

const TaskNotification = Schema.Struct({
  type: Schema.tag("system"),
  subtype: Schema.tag("task_notification"),
  task_id: Schema.String,
  tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.String,
  summary: Schema.optional(Schema.String),
})

const CompactBoundary = Schema.Struct({
  type: Schema.tag("system"),
  subtype: Schema.tag("compact_boundary"),
})

const ApiRetry = Schema.Struct({
  type: Schema.tag("system"),
  subtype: Schema.tag("api_retry"),
  attempt: Schema.optional(Schema.Number),
  max_retries: Schema.optional(Schema.Number),
  retry_delay_ms: Schema.optional(Schema.Number),
  error_status: Schema.optional(Schema.NullOr(Schema.Number)),
  error: Schema.optional(Schema.String),
})

const StreamEvent = Schema.Struct({
  type: Schema.tag("stream_event"),
  event: Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [Fields]),
  parent_tool_use_id: Parent,
})

const Assistant = Schema.Struct({
  type: Schema.tag("assistant"),
  uuid: Schema.optional(Schema.String),
  message: Schema.Struct({
    id: Schema.optional(Schema.String),
    content: Schema.Array(Fields),
    stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
    usage: Schema.optional(Usage),
  }),
  parent_tool_use_id: Parent,
  error: Schema.optional(Schema.String),
})

const User = Schema.Struct({
  type: Schema.tag("user"),
  uuid: Schema.optional(Schema.String),
  message: Schema.Struct({ content: Schema.Union([Schema.String, Schema.Array(Fields)]) }),
  parent_tool_use_id: Parent,
  isReplay: Schema.optional(Schema.Boolean),
  tool_use_result: Schema.optional(Schema.Unknown),
})

const Result = Schema.Struct({
  type: Schema.tag("result"),
  subtype: Schema.String,
  is_error: Schema.Boolean,
  result: Schema.optional(Schema.NullOr(Schema.String)),
  errors: Schema.optional(Schema.Array(Schema.String)),
  terminal_reason: Schema.optional(Schema.NullOr(Schema.String)),
  api_error_status: Schema.optional(Schema.NullOr(Schema.Number)),
  usage: Schema.optional(Usage),
  total_cost_usd: Schema.optional(Schema.Number),
  credential_expires_at: Schema.optional(Schema.NullOr(Schema.String)),
})

/** Окно лимита подписки: доля 0..1 и когда обнулится (секунды Unix). */
const Window = Schema.Struct({
  utilization: Schema.optional(Schema.NullOr(Schema.Number)),
  resetsAt: Schema.optional(Schema.NullOr(Schema.Number)),
  status: Schema.optional(Schema.String),
})

const RateLimit = Schema.Struct({
  type: Schema.tag("rate_limit_event"),
  rate_limit_info: Schema.Struct({
    status: Schema.optional(Schema.String),
    rateLimitType: Schema.optional(Schema.String),
    resetsAt: Schema.optional(Schema.NullOr(Schema.Number)),
    unifiedWindows: Schema.optional(Schema.Record(Schema.String, Window)),
  }),
})

const ControlRequest = Schema.Struct({
  type: Schema.tag("control_request"),
  request_id: Schema.String,
  request: Schema.StructWithRest(Schema.Struct({ subtype: Schema.String }), [Fields]),
})

const ControlResponse = Schema.Struct({
  type: Schema.tag("control_response"),
  response: Schema.Struct({
    subtype: Schema.String,
    request_id: Schema.String,
    response: Schema.optional(Schema.NullOr(Fields)),
    error: Schema.optional(Schema.NullOr(Schema.String)),
  }),
})

/**
 * Судьба сообщения, посланного в идущий ход (#1298): `queued` — отложено, `started` — модель его
 * получила. Версии без этого события о сообщении молчат.
 */
const Lifecycle = Schema.Struct({
  type: Schema.tag("command_lifecycle"),
  command_uuid: Schema.String,
  state: Schema.String,
})

export const Output = Schema.Union([
  Lifecycle,
  Init,
  TaskStarted,
  TaskNotification,
  CompactBoundary,
  ApiRetry,
  StreamEvent,
  Assistant,
  User,
  Result,
  RateLimit,
  ControlRequest,
  ControlResponse,
])
export type Output = typeof Output.Type
export type Init = typeof Init.Type
export type Result = typeof Result.Type
export type RateLimit = typeof RateLimit.Type
export type ControlRequest = typeof ControlRequest.Type

const decodeOutput = Schema.decodeUnknownOption(Schema.fromJsonString(Output))

/** Одна строка вывода `claude`; незнакомое событие и не-JSON (отладочная строка) — `undefined`. */
export function decode(line: string): Output | undefined {
  if (!line.trim()) return undefined
  return Option.getOrUndefined(decodeOutput(line))
}

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image"
      readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string }
    }
  | {
      readonly type: "document"
      readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string }
      readonly title?: string
    }

/**
 * Сообщение человека. `priority: "next"` — доставить на ближайшей границе между вызовами
 * инструментов, а не после всего хода: так Claude Code принимает сообщение, набранное на ходу;
 * под именем `uuid` он говорит, что с сообщением стало.
 */
export const user = (content: ReadonlyArray<ContentBlock>, next?: { readonly uuid: string }) =>
  JSON.stringify({
    type: "user",
    message: { role: "user", content },
    ...(next ? { priority: "next", uuid: next.uuid } : {}),
  })

export type Control =
  | { readonly subtype: "initialize"; readonly sdkMcpServers?: ReadonlyArray<string> }
  | { readonly subtype: "interrupt" }
  | { readonly subtype: "get_usage" }
  | { readonly subtype: "set_model"; readonly model: string }
  | { readonly subtype: "set_permission_mode"; readonly mode: string }
  /** Остановить фоновую задачу: субагента или команду. */
  | { readonly subtype: "stop_task"; readonly task_id: string }

export const control = (id: string, request: Control) =>
  JSON.stringify({ type: "control_request", request_id: id, request })

/** Ответ на встречный запрос `claude` (разрешение, вызов нашего инструмента). */
export const respond = (id: string, response: Record<string, unknown>) =>
  JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } })

export const refuse = (id: string, error: string) =>
  JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: id, error } })

/** Запрос разрешения на вызов инструмента. */
export const CanUseTool = Schema.Struct({
  subtype: Schema.tag("can_use_tool"),
  tool_name: Schema.String,
  input: Fields,
  tool_use_id: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
})
export type CanUseTool = typeof CanUseTool.Type

/** Сообщение MCP нашему встроенному серверу инструментов. */
export const McpMessage = Schema.Struct({
  subtype: Schema.tag("mcp_message"),
  server_name: Schema.String,
  message: Schema.Struct({
    method: Schema.optional(Schema.String),
    id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
    params: Schema.optional(Fields),
  }),
})
export type McpMessage = typeof McpMessage.Type

export const allow = (input: Record<string, unknown>) => ({ behavior: "allow", updatedInput: input })
export const deny = (message: string, interrupt = false) => ({ behavior: "deny", message, interrupt })

/** Что `claude` сообщает о себе на `initialize`: модели с уровнями размышления и чей это вход. */
export const ListedModel = Schema.Struct({
  value: Schema.String,
  resolvedModel: Schema.optional(Schema.String),
  displayName: Schema.String,
  description: Schema.optional(Schema.String),
  supportedEffortLevels: Schema.optional(Schema.Array(Schema.String)),
})
export type ListedModel = typeof ListedModel.Type

export const Initialized = Schema.Struct({
  models: Schema.Array(ListedModel),
  account: Schema.optional(
    Schema.Struct({
      subscriptionType: Schema.optional(Schema.NullOr(Schema.String)),
      apiProvider: Schema.optional(Schema.String),
    }),
  ),
  claude_code_version: Schema.optional(Schema.String),
})
export type Initialized = typeof Initialized.Type

/** Ответ на `get_usage`: окна лимита подписки (проценты 0..100); окна, которого у плана нет, — `null`. */
export const UsageReport = Schema.Struct({
  subscription_type: Schema.optional(Schema.NullOr(Schema.String)),
  rate_limits_available: Schema.optional(Schema.Boolean),
  /** `five_hour`, `seven_day`, а у части планов и окна по моделям (`seven_day_opus`, …). */
  rate_limits: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})
export type UsageReport = typeof UsageReport.Type
