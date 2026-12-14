import { createResource, createSignal, onCleanup, onMount, type Accessor } from "solid-js"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import { useBuffText } from "../i18n"

/**
 * Память в настройках и /memory (#446, #1137): файлы памяти и инструкций — одним чтением через rpc
 * памяти и заново по его событию, с решением о файлах, которые проект подключает извне.
 */

type Rpc = ReturnType<typeof memoryRpc>
const memoryRpc = (sdk: ReturnType<typeof useServerSDK>) => sdk.api.rpc(BuffMemory.Rpc)

export type MemoryState = {
  list: Awaited<ReturnType<Rpc["list"]>>
  imports?: Awaited<ReturnType<Rpc["imports"]>>
}
export type MemoryController = ReturnType<typeof createMemoryController>

const EMPTY: MemoryState = { list: { enabled: true, files: [] } }

export function createMemoryController(directory: Accessor<string | undefined>) {
  const sdk = useServerSDK()
  const { t } = useBuffText()
  const rpc = memoryRpc(sdk)
  const at = () => {
    const value = directory()
    return value ? { location: { directory: value } } : undefined
  }
  // Решение о файлах извне показывается, когда загрузилось; список файлов загрузиться обязан.
  const load = async (): Promise<MemoryState> => {
    const [files, imports] = await Promise.all([
      rpc.list(undefined, at()),
      rpc.imports({}, at()).catch(() => undefined),
    ])
    return { list: files, imports }
  }
  // Сбой загрузки — не «пусто»: причина показывается над списком.
  const [problem, setProblem] = createSignal<string>()
  const [state, { refetch }] = createResource(
    () => (sdk.connection.status() === "connected" ? (directory() ?? "") : undefined),
    () =>
      load().then(
        (result) => {
          setProblem(undefined)
          return result
        },
        (error: unknown) => {
          setProblem(formatServerError(error, undefined, t("Could not get the list.")))
          return EMPTY
        },
      ),
    { initialValue: EMPTY },
  )
  onMount(() => {
    const stop = new AbortController()
    onCleanup(() => stop.abort())
    void (async () => {
      for await (const _ of rpc.events.subscribe("changed", { signal: stop.signal })) void refetch()
    })().catch(() => undefined)
  })
  const settle = () => void refetch()
  const failed = (error: unknown) =>
    showToast({ title: t("Memory"), description: formatServerError(error, undefined, t("Could not save.")) })
  const now = () => state.latest ?? EMPTY

  return {
    problem,
    state: now,
    enabled: () => now().list.enabled,
    files: () => now().list.files,
    read: (file: BuffMemory.File) => rpc.read({ path: file.path }, at()),
    write: (file: BuffMemory.File, text: string) => rpc.write({ path: file.path, text }, at()).then(settle),
    enable: (enabled: boolean, file?: BuffMemory.File) =>
      rpc.enable({ ...(file ? { path: file.path } : {}), enabled }, at()).then(settle, failed),
    decide: (decision: "approved" | "declined") => rpc.imports({ decision }, at()).then(settle, failed),
  }
}
