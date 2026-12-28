# Buff e2e suite (#561 / #584 / #1306)

The app's Playwright suite is the acceptance contract of the Buff Code window (React,
`packages/app-react`). Every spec must be green: a change that breaks one fixes the window, or
brings the spec to what the window deliberately became, with a `Buff (#…)` comment saying why.
A spec of something the window no longer has is removed with it.

## Command

```sh
cd packages/app
# The window as it ships: build it, then run the suite against the build.
PLAYWRIGHT_APP_DIR=../app-react PLAYWRIGHT_BUILD=1 PLAYWRIGHT_PORT=<port> bunx playwright test
# Against a build that is already served (`VITE_OPENCODE_TEST_FIXTURES=1 vite build`, `vite preview`):
PLAYWRIGHT_APP_DIR=../app-react PLAYWRIGHT_BUILD=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:<port> bunx playwright test
```

`PLAYWRIGHT_APP_DIR` is needed in both: some specs ask it which window they check.
`performance/**` and `service-worker/**` are excluded by the config (set `OPENCODE_PERFORMANCE=1`
for the benches). On a host busy with other work a spec may time out waiting for the window
to appear: run it again alone before reading it as a regression.

The numbers of one theme, text size and weight are those of the BUILT window:
`vite.buff-text-scale.js` and `vite.buff-font-weight.js` rewrite CSS only in the build, so the dev
window fails the specs that assert them.

## What the harness does

- `e2e/utils/storage-state.ts` (wired as `use.storageState` in `playwright.config.ts`): every
  context starts in English (`buff.global.dat:language` = `{"locale":"en"}`) with titlebar
  tabs (`settings.v3` = `{"appearance":{"tabLayout":"horizontal"}}`) — upstream's defaults, which
  Buff changed (#471 Russian, #470 vertical column). Both windows read these keys before their
  first render. A spec that stores its own value overrides it; a fixture that writes
  `settings.v3` must merge into what is stored, not replace it.
- `e2e/utils/mock-buff.ts`: the mock server answers Buff's RPCs (`/api/rpc/buff.*`) like a
  freshly signed-in install — the `buff` credential in the integration list, organization `e2e`
  as context, a funded balance, no marks/skills/hooks/MCP servers, a clean checkout — and fails
  an unknown method as the real server does (400 `RpcError`). A spec that routes `/api/**`
  itself uses `buffRpcReply`.
- `e2e/utils/mock-server.ts`: a model without a stated price is a paid one (Buff sends only with
  a paid model, #457); the session diff endpoint is served.
- Specs that assert something Buff deliberately changed (cabinet look, Geist, About page, pasted
  text chips, rewind preview, MCP status words, no RTL/German locales, export switched off, …) are
  adapted with a `Buff (#…)` comment saying why.
