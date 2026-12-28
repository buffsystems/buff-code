// The Buff Code window also reads the Buff server's own RPCs (/api/rpc/buff.*) on every screen.
// The mock answers them like a freshly signed-in install: no marks, skills, hooks or MCP servers,
// a clean git checkout — so the specs see the window as a Buff user does, without failed requests.
// A method the table does not know fails the way the real server answers one it has no handler for.

/** The Buff sign-in, as the integration list reports it: a stored credential for the Buff account. */
export const buffIntegration = {
  id: "buff-account",
  name: "Buff",
  methods: [],
  connections: [{ type: "credential", label: "e2e@buff.test" }],
}

const marks = { pinned: [], archived: [], groups: [], membership: {} }

// The phone (#640): the service runs and one phone is paired. An offer waits for a phone (a spec
// routes `buff.mobile/view` itself to have one claim it); a confirmed one is paired.
const phone = { device: "phone-1", display: "Pixel 8", paired: 1_700_000_000, online: true, seen: 1_700_000_100 }
const offer = (kind: "qr" | "code") => ({
  offerId: `offer-${kind}`,
  state: "offered",
  kind,
  link: "https://buff.systems/pair/e2e",
  ...(kind === "code" ? { code: "ABCD-EFGH" } : {}),
  expiresAt: Math.floor(Date.now() / 1000) + 300,
})
const kindOf = (input: unknown) => ((input as { offerId?: string })?.offerId === "offer-code" ? "code" : "qr")

const outputs: Record<string, (input: unknown) => unknown> = {
  "buff.session-marks/get": () => marks,
  "buff.session-marks/change": () => marks,
  "buff.locale/get": () => "en",
  "buff.locale/set": (input) => input,
  "buff.trust/get": () => ({ askFirst: true }),
  "buff.trust/set": (input) => input,
  "buff.skill/list": () => ({ skills: [], sources: [] }),
  "buff.custom/list": () => [],
  "buff.hook/list": () => [],
  "buff.mcp/list": () => [],
  "buff.memory/list": () => ({ enabled: true, files: [] }),
  "buff.memory/imports": () => ({ state: "none", paths: [] }),
  "buff.chat-plugin/list": () => ({ plugins: [] }),
  "buff.model-prefs/prefs": () => ({ user: [] }),
  "buff.model-prefs/setPrefs": () => undefined,
  // Nothing of another client's to bring over, and no wish asked of the person.
  "buff.harnessImport/scan": () => ({ scope: "machine", groups: [], answer: "declined", importable: false, offer: false }),
  "buff.harnessImport/chats": () => null,
  // No tools of ours to fetch (not Windows) and no Claude Code on the machine.
  "buff.windows-tools/status": () => ({ state: "off", parts: [] }),
  "buff.claude-code/status": () => ({ state: "missing", windows: [], apiKey: false }),
  "buff.subscription/get": () => ({
    login: "e2e",
    plan: { status: "active", name: "Базовый", nameEn: "Basic", activeUntil: null },
    windows: [],
  }),
  "buff.subscription/tiers": () => ({ tiers: [] }),
  "buff.news/offer": () => ({ show: false, suggest: null, policy: "https://buff.systems/privacy" }),
  "buff.news/status": () => ({
    open: false,
    state: "none",
    email: null,
    suggest: null,
    policy: "https://buff.systems/privacy",
  }),
  "buff.improve/status": () => ({ available: false, offer: false, off: false, signedIn: true, every: 0 }),
  "buff.snapshot-git/status": () => ({ ready: true, repository: true }),
  "buff.git/state": () => ({ branch: "main", ahead: 0, behind: 0, changes: [] }),
  "buff.git/branches": () => ["main"],
  "buff.git/log": () => [],
  "buff.goal/get": () => ({}),
  "buff.side/list": () => ({ sides: [] }),
  "buff.automation/list": () => ({ automations: [] }),
  "buff.workflow/list": () => ({ saved: [], invalid: [] }),
  "buff.search/sessions": () => [],
  "buff.turn/preview": () => ({ snapshots: true, files: [] }),
  "buff.mobile/status": () => ({
    gateway: "buff.systems",
    connected: true,
    problem: null,
    phones: 1,
    running: true,
  }),
  "buff.mobile/phones": () => [phone],
  "buff.mobile/offer": (input) => offer((input as { kind: "qr" | "code" }).kind),
  "buff.mobile/view": (input) => offer(kindOf(input)),
  "buff.mobile/offers": () => [],
  "buff.mobile/confirm": (input) => ({ ...offer(kindOf(input)), state: "paired", phone: phone.display }),
  "buff.mobile/cancel": () => ({}),
  "buff.mobile/revoke": () => ({}),
  "buff.mobile/rename": () => ({}),
}

export type BuffRpcResult = { output: unknown } | { error: { type: string; message: string } }

export function buffRpc(rpcID: string, method: string, input: unknown): BuffRpcResult {
  const output = outputs[`${rpcID}/${method}`]
  if (output) return { output: output(input) }
  return { error: { type: "rpc.method_not_found", message: `No mock for RPC ${rpcID}.${method}` } }
}

/** The same answers for a spec that routes /api/** itself: the HTTP reply for an /api/rpc/ path. */
export function buffRpcReply(pathname: string, body: unknown) {
  const match = pathname.match(/^\/api\/rpc\/([^/]+)\/([^/]+)$/)
  if (!match) return
  const input = typeof body === "object" && body !== null && "input" in body ? body.input : undefined
  const result = buffRpc(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!), input)
  if ("error" in result) return { status: 400, json: { _tag: "RpcError", ...result.error } }
  return { status: 200, json: { output: result.output } }
}
