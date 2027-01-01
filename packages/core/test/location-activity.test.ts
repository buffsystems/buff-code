import { describe, expect } from "bun:test"
import { Context, Deferred, Duration, Effect, Exit, Fiber, Layer, LayerMap, RcMap, Schema } from "effect"
import { TestClock } from "effect/testing"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Form } from "@opencode/core/form"
import { BuffSecret } from "@opencode/core/buff/secret"
import { fakeKV } from "./buff/fake-kv"
import { Location } from "@opencode/core/location"
import { LocationActivity } from "@opencode/core/location-activity"
import { LocationServiceMap, type LocationServices } from "@opencode/core/location-services"
import { Permission } from "@opencode/core/permission"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { Pty } from "@opencode/core/pty"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionRunner } from "@opencode/core/session/runner/index"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { Shell } from "@opencode/core/shell"
import { testEffect } from "./lib/effect"

// Keep real execution ownership, location caching, forms, and eviction. The fixture
// runner waits on a form instead of making a model request before asking a question.
/** What else the location holds open, set by a test. */
const held = { permissions: 0, commands: 0, terminals: [] as Array<"running" | "exited"> }
const listed = (count: number) => Effect.succeed(Array.from({ length: count }, () => ({})))
const locations = Layer.effect(
  LocationServiceMap.Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const map = yield* LayerMap.make(
      (ref: Location.Ref) =>
        // The fixture only exercises these Location services.
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
        Layer.mergeAll(
          Layer.mock(Permission.Service, { list: () => Effect.suspend(() => listed(held.permissions)) as never }),
          Layer.mock(Shell.Service, { list: () => Effect.suspend(() => listed(held.commands)) as never }),
          Layer.mock(Pty.Service, {
            list: () => Effect.sync(() => held.terminals.map((status) => ({ status })) as never),
          }),
          Layer.succeed(
            Location.Service,
            Location.Service.of({
              directory: ref.directory,
              workspaceID: ref.workspaceID,
              project: { id: Project.ID.global, directory: ref.directory, canonical: ref.directory },
            }),
          ),
          Layer.effect(
            SessionRunner.Service,
            Effect.gen(function* () {
              const forms = yield* Form.Service
              return SessionRunner.Service.of({
                drain: ({ sessionID }) =>
                  forms
                    .ask({
                      sessionID,
                      title: "Questions",
                      fields: [{ key: "runtime", type: "string" }],
                    })
                    .pipe(Effect.orDie, Effect.as(SessionRunner.DrainResult.Complete())),
              })
            }),
          ),
        ).pipe(
          Layer.provideMerge(Form.layer),
          // Buff (#765): секреты форм — в памяти.
          Layer.provide(Layer.succeed(BuffSecret.Service, BuffSecret.make(fakeKV()))),
          Layer.provide(Layer.succeed(Bus.Service, bus)),
          Layer.fresh,
        ) as unknown as Layer.Layer<LocationServices>,
      { idleTimeToLive: Duration.infinity },
    )
    return {
      ...map,
      get: (ref: Location.Ref) => map.get(LocationServiceMap.canonical(ref)),
      contextEffect: (ref: Location.Ref) => map.contextEffect(LocationServiceMap.canonical(ref)),
      contextEffectOption: (ref: Location.Ref) => map.contextEffectOption(LocationServiceMap.canonical(ref)),
      invalidate: (ref: Location.Ref) => map.invalidate(LocationServiceMap.canonical(ref)),
    }
  }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionStore.node,
      LocationServiceMap.node,
      SessionExecution.node,
      LocationActivity.node,
    ]),
    [
      LocationServiceMap.node.replace(
        makeGlobalNode({
          service: LocationServiceMap.Service,
          layer: locations,
          deps: [Bus.node],
        }),
      ),
    ],
  ),
)

const project = LocationServiceMap.canonical({ directory: AbsolutePath.make("/project") })

describe("LocationActivity eviction", () => {
  // Buff (#1312): a person answers when they can; the wait has no deadline.
  it.effect("a question waits for its answer for days, and the turn goes on with it", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const bus = yield* Bus.Service
      const map = yield* LocationServiceMap.Service
      const execution = yield* SessionExecution.Service
      const sessionID = Session.ID.make("ses_waiting_question")
      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: project.directory, sandboxes: [] })
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: Project.ID.global,
          slug: "question",
          directory: project.directory,
          title: "Waiting question",
          version: "test",
        })
        .run()
        .pipe(Effect.orDie)

      const asked = yield* Deferred.make<Form.Info>()
      const interrupted: string[] = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.gen(function* () {
          if (event.type === SessionEvent.Execution.Interrupted.type) interrupted.push(event.type)
          if (event.type === Form.Event.Created.type)
            yield* Deferred.succeed(asked, Schema.decodeUnknownSync(Form.Event.Created.data)(event.data).form)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)
      const running = yield* execution.resume(sessionID).pipe(Effect.exit, Effect.forkScoped)
      const form = yield* Deferred.await(asked)
      const forms = Context.get(yield* map.contextEffect(project).pipe(Effect.scoped), Form.Service)

      yield* TestClock.adjust("3 days")
      expect(yield* forms.state(form.id)).toEqual({ status: "pending" })
      expect(Array.from(yield* execution.active)).toEqual([sessionID])

      yield* forms.reply({ id: form.id, answer: { runtime: "bun" } })
      expect(Exit.isSuccess(yield* Fiber.join(running))).toBe(true)
      expect(interrupted).toEqual([])

      yield* TestClock.adjust("62 minutes")
      expect(Array.from(yield* RcMap.keys(map.rcMap))).toEqual([])
    }),
  )

  for (const [what, hold] of [
    ["a permission request", { permissions: 1 }],
    ["a running background command", { commands: 1 }],
    ["an open terminal", { terminals: ["exited", "running"] as const }],
  ] as const) {
    it.effect(`${what} keeps the location, and it is evicted once that is over`, () =>
      Effect.gen(function* () {
        const map = yield* LocationServiceMap.Service
        const release = Effect.sync(() => Object.assign(held, { permissions: 0, commands: 0, terminals: ["exited"] }))
        yield* Effect.addFinalizer(() => release)
        Object.assign(held, hold)
        yield* Location.Service.pipe(Effect.provide(map.get(project)), Effect.scoped)

        yield* TestClock.adjust("3 days")
        expect(Array.from(yield* RcMap.keys(map.rcMap))).toEqual([project])

        yield* release
        yield* TestClock.adjust("62 minutes")
        expect(Array.from(yield* RcMap.keys(map.rcMap))).toEqual([])
      }),
    )
  }
})
