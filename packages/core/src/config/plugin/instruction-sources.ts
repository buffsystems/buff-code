export * as ConfigInstructionSources from "./instruction-sources.js"

import path from "node:path"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"
import { InstructionDiscovery } from "../../instruction-discovery.js"
import { InstructionExtras } from "../../instructions/extras.js"
import { InstructionFiles } from "../../instructions/files.js"
import { Instructions } from "../../instructions/index.js"
import { InstructionRead } from "../../instructions/read.js"
import type { Reference } from "../../reference.js"
import { AbsolutePath } from "../../schema.js"

/**
 * Buff (#1137): what a chat gets at its start, read from disk — the user's files, the project's
 * files from the top directory down, the rules without `paths`, and what each of them imports.
 * The plugin beside this file decides WHEN to read (watchers, config, the user's decisions);
 * this one knows WHAT is read and in which order.
 */
export interface Context {
  readonly fs: FSUtil.Interface
  readonly settings: () => InstructionFiles.Settings
  /** The user's own files; absent — the global scope is off. */
  readonly global: { readonly file: string; readonly compat: string } | undefined
  /** The walk from the working directory up; absent — the project scope is off. */
  readonly project:
    | { readonly start: string; readonly stop: string; readonly directories: readonly string[] }
    | undefined
  readonly globalFile: string
  /** The project's additional directories, read only when the settings say so. */
  readonly extra: Effect.Effect<readonly string[]> | undefined
  readonly rules: Pick<InstructionExtras.RuleContext, "config" | "home" | "project">
  readonly home: string
  readonly root: string
  readonly approved: () => boolean
}

export interface Composed {
  readonly files: InstructionDiscovery.File[]
  readonly ours: boolean
  readonly conditional: readonly InstructionExtras.Conditional[]
  readonly external: readonly string[]
  readonly brought: readonly InstructionExtras.Brought[]
  readonly warnings: InstructionFiles.Warning[]
}

type Read = { readonly item: InstructionFiles.Candidate; readonly result: InstructionRead.Result }

export const extraDirectories = (references: Reference.Interface) =>
  references.list().pipe(
    Effect.map((list) => list.flatMap((item) => ("path" in item && typeof item.path === "string" ? [item.path] : []))),
    Effect.catchCause(() => Effect.succeed([] as string[])),
  )

/** What a skipped file is worth telling the user about. */
export function warningsOf(results: readonly InstructionRead.Result[], limit: number): InstructionFiles.Warning[] {
  return results.flatMap((result): InstructionFiles.Warning[] => {
    if (InstructionRead.isRead(result)) return []
    if (result.skipped === "too-large")
      return [{ kind: "too-large", path: result.path, bytes: result.bytes ?? 0, limit }]
    // A link that leads out of the project is not followed; the user is told which.
    if (result.skipped === "external") return [{ kind: "outside-link", path: result.path, target: result.real ?? "" }]
    return []
  })
}

export function make(context: Context) {
  const { fs, settings } = context
  const read = (item: InstructionFiles.Candidate, within: readonly string[] | undefined) =>
    Effect.promise(
      (): Promise<Read> =>
        InstructionRead.read(item.path, {
          ...(within ? { within } : {}),
          excluded: InstructionFiles.excluder(settings().exclude),
          maxFileBytes: settings().limits.maxFileBytes,
        }).then((result) => ({ item, result })),
    )
  const filesOf = (results: readonly Read[]) =>
    results.flatMap(({ item, result }) => (InstructionRead.isRead(result) ? [{ ...result, scope: item.scope }] : []))
  const present = (found: readonly Read[]) =>
    new Set(found.filter((entry) => InstructionRead.isRead(entry.result)).map((entry) => entry.item.path))
  const kept = (found: readonly Read[], chosen: ReadonlySet<string>) =>
    found.filter((entry) => chosen.has(entry.item.path) || !InstructionRead.isRead(entry.result))

  const globalSource = Effect.fn("ConfigInstructionPlugin.globalSource")(function* () {
    if (!context.global || !settings().sources.user) return { results: [] as Read[] }
    const places = InstructionFiles.startup({ global: [context.global.file, context.global.compat], directories: [] })
    const found = yield* Effect.forEach(places, (item) => read(item, undefined), { concurrency: "unbounded" })
    const selected = InstructionFiles.select(places, present(found), settings().compat)
    return { results: kept(found, new Set(selected.map((item) => item.path))) }
  })

  const projectSource = Effect.fn("ConfigInstructionPlugin.projectSource")(function* () {
    const project = context.project
    if (!project) return { results: [] as Read[], ours: false }
    const walked = new Set(yield* fs.up({ targets: InstructionFiles.NAMES, start: project.start, stop: project.stop }))
    const extra = settings().extraDirectories && context.extra ? yield* context.extra : []
    const places = [
      ...InstructionFiles.startup({ global: [], directories: project.directories })
        .filter((item) => walked.has(item.path))
        .map((item) => ({ ...item, within: project.stop })),
      ...extra.flatMap((directory) =>
        InstructionFiles.inDirectory(directory).map((item) => ({ ...item, within: directory })),
      ),
    ]
      .filter((item) => context.global !== undefined || item.path !== context.globalFile)
      .filter((item) => InstructionFiles.allowed(settings(), item.scope))
    const found = yield* Effect.forEach(places, (item) => read(item, [item.within]), { concurrency: "unbounded" })
    // A file the walk saw and the read did not: it vanished in between — keep what was loaded.
    const vanished = found.some(
      (entry) =>
        walked.has(entry.item.path) && !InstructionRead.isRead(entry.result) && entry.result.skipped === "missing",
    )
    if (vanished) return Instructions.unavailable
    const selected = InstructionFiles.select(places, present(found), settings().compat)
    return {
      results: kept(found, new Set(selected.map((item) => item.path))),
      ours: selected.some((item) => !item.compat),
    }
  })

  const isolate = <A, E, R>(source: string, effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to load instruction source", { source, cause }).pipe(
          Effect.as(Instructions.unavailable),
        ),
      ),
    )

  /** Everything for a start, in reading order; nothing — a source could not be read right now. */
  const load = Effect.fn("ConfigInstructionPlugin.load")(function* () {
    const sources = yield* Effect.all({
      global: isolate("global", globalSource()),
      project: isolate("project", projectSource()),
    })
    if (!("results" in sources.global) || !("results" in sources.project)) return undefined
    const limits = settings().limits
    // Rules without `paths` load at the start — the user's after the user's files, the project's
    // after the project's top files; then what each file imports; the same content is loaded once.
    // The rules of a source that is switched off are not read at all.
    const on = settings().sources
    const rules = yield* Effect.promise(() =>
      InstructionExtras.rules({
        ...context.rules,
        config: on.user ? context.rules.config : undefined,
        project: on.project ? context.rules.project : undefined,
        settings: settings(),
      }),
    )
    // The project's rules stand right after the project's own files of the top directory —
    // before any private file and before the files of directories below.
    const ofProject = filesOf(sources.project.results)
    const below = ofProject.findIndex((file) => file.scope === "local" || path.dirname(file.path) !== context.root)
    const top = below === -1 ? ofProject.length : below
    const ruled = [
      ...filesOf(sources.global.results),
      ...rules.startup.filter((rule) => rule.scope === "global"),
      ...ofProject.slice(0, top),
      ...rules.startup.filter((rule) => rule.scope === "project"),
      ...ofProject.slice(top),
    ]
    const imported = yield* Effect.promise(() =>
      InstructionExtras.withImports(ruled, {
        settings: settings(),
        home: context.home,
        project: context.root,
        approved: context.approved(),
      }),
    )
    const files = InstructionFiles.unique(imported.files)
    const combined = InstructionFiles.startupWarning(files, limits)
    const composed: Composed = {
      files: files.map(
        (file) =>
          new InstructionDiscovery.File({
            path: AbsolutePath.make(file.path),
            content: file.content,
            scope: file.scope,
            ...(file.origin ? { origin: file.origin } : {}),
            ...(file.from ? { from: file.from } : {}),
          }),
      ),
      ours: sources.project.ours,
      conditional: rules.conditional,
      external: imported.external,
      brought: InstructionExtras.brought(files, rules.conditional),
      warnings: [
        ...warningsOf(
          [...sources.global.results, ...sources.project.results].map((entry) => entry.result),
          limits.maxFileBytes,
        ),
        ...warningsOf(rules.skipped, limits.maxFileBytes),
        ...(combined ? [combined] : []),
      ],
    }
    return composed
  })

  return { load }
}
