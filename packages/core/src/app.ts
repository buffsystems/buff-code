export * as App from "./app.js"

import { Context, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"

export interface Info {
  readonly name: string
  readonly version: string
  readonly channel: string
}

export const Metadata = Context.Reference<Info>("@opencode/App", {
  defaultValue: () => make(),
})

export function make(input: Partial<Info> = {}): Info {
  return {
    name: input.name ?? "buff-code",
    version: input.version ?? "unknown",
    channel: input.channel ?? "unknown",
  }
}

export function useragent(app: Info) {
  return `buff/${app.channel}/${app.version}/${app.name}`
}

/**
 * Buff (#1177): вход через ChatGPT и xAI идёт под чужими приложениями, как и вход Copilot на
 * GitHub Enterprise и входы Copilot, сделанные до нашего приложения. Они получают прежние байты —
 * иначе вход перестанет работать. Больше этим именем никто не называется.
 */
export function legacyUseragent(app: Info) {
  return `opencode/${app.channel}/${app.version}/${app.name}`
}

export const layer = (input?: Partial<Info>) => Layer.succeed(Metadata, make(input))

export const configured = (input?: Partial<Info>) =>
  makeGlobalNode({ service: Metadata, layer: layer(input), deps: [] })

export const node = configured()
