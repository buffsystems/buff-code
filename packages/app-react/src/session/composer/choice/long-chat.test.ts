import { expect, test } from "bun:test"
import type { ConfigEntry } from "@opencode/client/promise"
import { longChatSettings } from "./long-chat"

const document = (experimental: Record<string, unknown>) => ({ type: "document", info: { experimental } }) as unknown as ConfigEntry

// #1145: the window reads the long-chat settings from the server's config, key by key, defaults otherwise.
test("the long-chat settings come from the config documents, the later one winning per key", () => {
  expect(longChatSettings([])).toEqual({
    warnings: true,
    tokens: 100_000,
    idleMinutes: 30,
    userMessageTokens: 2000,
    pause: "ask",
  })
  const directory = { type: "directory", path: "/p" } as unknown as ConfigEntry
  expect(
    longChatSettings([
      document({ long_chat_tokens: 50_000 }),
      directory,
      document({ long_chat_warnings: false, compress_user_message_tokens: 500, long_chat_pause: "compress" }),
    ]),
  ).toEqual({ warnings: false, tokens: 50_000, idleMinutes: 30, userMessageTokens: 500, pause: "compress" })
})
