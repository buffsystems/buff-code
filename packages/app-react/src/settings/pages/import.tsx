// «Settings → Import»: a Claude Code and Codex setup brought over (#1138) — the offer of the first
// start, by hand — and (#973) chats of ChatGPT, Claude, DeepSeek and Grok become chats of this
// machine. The archive goes to the machine in parts — the server may be another computer, where a
// local path means nothing — and the machine's import service (`buff.chatImport`) does the rest;
// the page follows a running import until it ends.

import { ChatImport, HarnessImportSection } from "@buff/ui/react"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { useCallback, useEffect, useRef, useState } from "react"
import { useHarness } from "../../buff/harness-import/use-harness"
import { useI18n } from "../../i18n/provider"
import { usePlatform } from "../../platform/context"
import { showToast } from "../../shell/notifications/toast"
import { SettingsBody, SettingsHeader } from "../kit"
import { useSettingsScope } from "../scope"

/** How often a running import is asked about. */
const FOLLOW_MS = 1500
/** Raw bytes per part: the window talks to its server directly, no relay frame to fit. */
const PART_BYTES = 3 * 1024 * 1024

const words = (error: unknown, fallback: string) =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : fallback

const base64 = (bytes: Uint8Array) => {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

export function SettingsImport() {
  const i18n = useI18n()
  const t = i18n.buff.t
  const platform = usePlatform()
  const scope = useSettingsScope()
  const [rpc] = useState(() => scope.server.api().rpc(BuffChatImport.Rpc))
  const input = useRef<HTMLInputElement>(null)
  const [imports, setImports] = useState<readonly BuffChatImport.Import[] | "failed" | null>(null)
  const [prompt, setPrompt] = useState<string>()
  const [uploading, setUploading] = useState<{ name: string; progress: number }>()
  const harness = useHarness(scope.server)
  const say = (err: unknown, fallback: string) =>
    showToast({ title: t("Import"), description: t(words(err, fallback)) })

  const load = useCallback(async () => {
    try {
      setImports(await rpc.list(undefined))
    } catch {
      setImports((was) => (Array.isArray(was) ? was : "failed"))
    }
  }, [rpc])
  useEffect(() => {
    void load()
    rpc.memoryPrompt(undefined).then(
      (got) => setPrompt(got.text),
      () => undefined,
    )
  }, [rpc, load])
  const running = Array.isArray(imports) && imports.some((i) => i.state === "running")
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load(), FOLLOW_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const upload = async (file: File) => {
    setUploading({ name: file.name, progress: 0 })
    try {
      const id = `imp${Date.now().toString(36)}`
      const of = Math.max(1, Math.ceil(file.size / PART_BYTES))
      for (let seq = 0; seq < of; seq++) {
        const bytes = new Uint8Array(await file.slice(seq * PART_BYTES, (seq + 1) * PART_BYTES).arrayBuffer())
        await rpc.upload({ id, seq, of, name: file.name, data: base64(bytes) })
        setUploading({ name: file.name, progress: (seq + 1) / of })
      }
      await rpc.start({ upload: id })
      await load()
    } catch (err) {
      say(err, "The import did not start.")
    } finally {
      setUploading(undefined)
    }
  }
  const act = (call: Promise<unknown>, fallback: string) => void call.then(load, (err) => say(err, fallback))

  return (
    <>
      <SettingsHeader title={t("Import")} />
      <SettingsBody>
        {/* Claude Code and Codex (#1138): the same offer as on the first start, whatever was answered. */}
        <HarnessImportSection
          disabled={!harness.connected}
          onFind={() => void harness.harness.find(scope.project?.worktree)}
        />
        <input
          ref={input}
          type="file"
          accept=".zip,.json,application/zip,application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) void upload(file)
          }}
        />
        <ChatImport
          imports={Array.isArray(imports) ? [...imports] : []}
          loading={imports === null}
          failed={imports === "failed"}
          {...(uploading ? { uploading } : {})}
          {...(prompt !== undefined ? { memoryPrompt: prompt } : {})}
          when={(ms) =>
            new Date(ms).toLocaleString(i18n.locale === "ru" ? "ru-RU" : "en-GB", {
              day: "numeric",
              month: "long",
              hour: "2-digit",
              minute: "2-digit",
            })
          }
          onChoose={() => input.current?.click()}
          onDropFile={(file) => void upload(file)}
          onOpenLink={(url) => platform.openExternal(url)}
          onRenameProject={(projectID, name) =>
            act(scope.server.api().project.update({ projectID, name }), "The project was not renamed.")
          }
          onRemove={(id) => act(rpc.remove({ id }), "The import was not removed.")}
          onMemoryAdd={async (text) => {
            try {
              return (await rpc.memoryAdd({ text })).added
            } catch (err) {
              say(err, "The notes were not added.")
              throw err
            }
          }}
          onRetry={() => {
            setImports(null)
            void load()
          }}
        />
      </SettingsBody>
    </>
  )
}
