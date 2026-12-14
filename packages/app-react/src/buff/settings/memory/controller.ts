// Memory in settings and /memory (#446, #1137): the memory and instruction files, read through the
// memory RPC and read again on its change events, with the decision on files the project imports
// from outside it.

import { formatServerError } from "@opencode/app/react-reuse/server-errors"
import { BuffMemory } from "@opencode/schema/buff-memory"
import type { Server } from "../../../core/servers"
import { useI18n } from "../../../i18n/provider"
import { showToast } from "../../../shell/notifications/toast"
import { at, useBuffList } from "../rpc"

type MemoryRpc = ReturnType<typeof memoryRpc>
const memoryRpc = (server: Server) => server.api().rpc(BuffMemory.Rpc)

export type MemoryState = {
  list: Awaited<ReturnType<MemoryRpc["list"]>>
  imports?: Awaited<ReturnType<MemoryRpc["imports"]>>
}
export type MemoryController = ReturnType<typeof useMemoryController>

const EMPTY: MemoryState = { list: { enabled: true, files: [] } }

export function useMemoryController(server: Server, directory: string | undefined) {
  const t = useI18n().buff.t
  const rpc = memoryRpc(server)
  const where = at(directory)
  const list = useBuffList({
    server,
    name: "memory",
    directory,
    empty: EMPTY,
    load: async (): Promise<MemoryState> => {
      // The decision on outside files is shown when it loads; the list is the part that must load.
      const [files, imports] = await Promise.all([
        rpc.list(undefined, where),
        rpc.imports({}, where).catch(() => undefined),
      ])
      return { list: files, imports }
    },
    subscribe: (signal) => rpc.events.subscribe("changed", { signal }),
    failure: t("Could not get the list."),
  })
  const failed = (error: unknown) =>
    showToast({ title: t("Memory"), description: formatServerError(error, undefined, t("Could not save.")) })
  return {
    problem: list.problem,
    state: list.value,
    enabled: list.value.list.enabled,
    files: list.value.list.files,
    read: (file: BuffMemory.File) => rpc.read({ path: file.path }, where),
    write: (file: BuffMemory.File, text: string) => rpc.write({ path: file.path, text }, where).then(list.settle),
    enable: (enabled: boolean, file?: BuffMemory.File) =>
      rpc.enable({ ...(file ? { path: file.path } : {}), enabled }, where).then(list.settle, failed),
    decide: (decision: "approved" | "declined") => rpc.imports({ decision }, where).then(list.settle, failed),
  }
}
