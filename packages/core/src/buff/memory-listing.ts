export * as BuffMemoryListing from "./memory-listing.js"

import { Effect, Option } from "effect"
import type { BuffMemory } from "@opencode/schema/buff-memory"
import type { FSUtil } from "@opencode/util/fs-util"
import type { InstructionExtras } from "../instructions/extras.js"
import type { InstructionFiles } from "../instructions/files.js"
import { BuffMemoryFiles } from "./memory-files.js"

/**
 * Список файлов памяти для клиентов (#446, #1137): места, где файл инструкций может лежать, и
 * файлы, которые подключили другие файлы или правила, — у каждого вид, кто его подключил и тот же
 * выключатель.
 */
export const files = Effect.fnUntraced(function* (input: {
  readonly fs: FSUtil.Interface
  readonly places: ReturnType<typeof BuffMemoryFiles.places>
  readonly brought: readonly InstructionExtras.Brought[]
  readonly enabled: (path: string) => boolean
  /** Как читаются имена другого клиента: при `none` их файлы не показываются. */
  readonly compat?: InstructionFiles.Compat
}) {
  const modified = (path: string) =>
    input.fs.stat(path).pipe(
      Effect.map((info) => (info.type === "File" ? Option.getOrUndefined(info.mtime)?.getTime() : undefined)),
      Effect.orElseSucceed(() => undefined),
    )
  const dated = (path: string, time: number | undefined) => ({
    path,
    exists: time !== undefined,
    ...(time === undefined ? {} : { modified: time }),
    enabled: input.enabled(path),
  })
  const times = new Map<string, number>()
  for (const item of input.places) {
    const time = yield* modified(item.path)
    if (time !== undefined) times.set(item.path, time)
  }
  const listed = BuffMemoryFiles.shown(input.places, new Set(times.keys()), input.compat).map(
    (item): BuffMemory.File => ({
      ...dated(item.path, times.get(item.path)),
      scope: item.scope,
      ...(item.notes ? { notes: true } : {}),
    }),
  )
  // Файлы, подключённые другими, и правила: их нет среди мест памяти, но выключатель у них тот же.
  const seen = new Set(listed.map((file) => file.path))
  for (const item of input.brought) {
    if (seen.has(item.path)) continue
    seen.add(item.path)
    listed.push({
      ...dated(item.path, yield* modified(item.path)),
      scope: item.scope === "global" ? "user" : "project",
      kind: item.kind,
      ...(item.from ? { from: item.from } : {}),
      ...(item.paths ? { paths: [...item.paths] } : {}),
    })
  }
  return listed
})
