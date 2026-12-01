import { afterEach, describe, expect, test } from "bun:test"
import { Effect, ManagedRuntime } from "effect"
import { type Dependencies, isNewer, layerWith, Service } from "./index"

const dispose: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(dispose.splice(0).map((run) => run()))
})

// Drives the updater the way the app does: start or check, then install like a button click. `calls` records the platform
// operations in order; downloads record whether a differential download was allowed and installs record the staged
// version they would apply.
function setup(input?: {
  currentVersion?: string
  ready?: { version: string }
  latest?: () => string
  stage?: () => Promise<void>
  install?: () => Promise<never>
  external?: boolean
  open?: () => Promise<void>
}) {
  const calls: string[] = []
  let ready = input?.ready
  const dependencies: Dependencies = {
    currentVersion: input?.currentVersion ?? "1.0.0",
    platform: {
      checkForUpdate: Effect.try({
        try: () => {
          calls.push("check")
          const version = input?.latest?.() ?? "2.0.0"
          return input?.external
            ? { mode: "external" as const, version, url: `https://files.test/${version}.dmg` }
            : { mode: "restart" as const, version }
        },
        catch: (error) => error,
      }),
      stageUpdate: (options) =>
        Effect.tryPromise(async () => {
          calls.push(options.differential ? "download" : "download:full")
          await input?.stage?.()
        }),
      installAndRestart: Effect.suspend(() => {
        calls.push(`install:${ready?.version}`)
        return Effect.tryPromise({
          try: () => input?.install?.() ?? new Promise<never>(() => {}),
          catch: (error) => error,
        })
      }),
      externalInstall: input?.external
        ? (url) =>
            Effect.tryPromise(async () => {
              calls.push(`external:${url}`)
              await input.open?.()
            })
        : undefined,
      dispose: () => {},
    },
    prepareToRestart: Effect.sync(() => {
      calls.push("prepare")
    }),
    persistence: {
      get: Effect.sync(() => ready),
      set: (value) =>
        Effect.sync(() => {
          ready = value
        }),
      clear: Effect.sync(() => {
        ready = undefined
      }),
    },
  }
  const runtime = ManagedRuntime.make(layerWith(dependencies))
  dispose.push(() => runtime.dispose())
  const run = <A, E>(effect: (updater: Service) => Effect.Effect<A, E>) =>
    runtime.runPromise(Service.pipe(Effect.flatMap(effect)))
  const updater = {
    start: () => run((updater) => updater.started),
    check: () => run((updater) => updater.check),
    install: () => run((updater) => updater.install),
    installFork: () => runtime.runFork(Service.pipe(Effect.flatMap((updater) => updater.install))),
    getState: () => run((updater) => updater.state),
  }
  return { updater, calls, getReady: () => ready }
}

describe("isNewer", () => {
  test("only a later release number is newer", () => {
    expect(isNewer("0.29.1", "0.29.0")).toBe(true)
    expect(isNewer("0.30.0", "0.29.9")).toBe(true)
    expect(isNewer("1.0.0", "0.99.99")).toBe(true)
    expect(isNewer("0.29.0", "0.29.0")).toBe(false)
    expect(isNewer("0.28.0", "0.29.0")).toBe(false)
    expect(isNewer("0.29", "0.29.0")).toBe(false)
    expect(isNewer("0.29.0-beta.2", "0.29.0")).toBe(false)
    expect(isNewer("2.0.11-buff.29", "2.0.10-buff.40")).toBe(true)
  })

  // #848: a window still on the earlier numbering must reach the releases numbered the new way.
  test("the earlier numbering is older than any release numbered the new way", () => {
    expect(isNewer("0.24.0", "2.0.11-buff.40")).toBe(true)
    expect(isNewer("0.30.0", "2.0.11-buff.40")).toBe(true)
    expect(isNewer("2.0.11-buff.40", "0.30.0")).toBe(false)
    expect(isNewer("2.0.11-buff.41", "2.0.11-buff.40")).toBe(true)
    expect(isNewer("2.0.11-buff.40", "2.0.11-buff.40")).toBe(false)
    expect(isNewer("2.0.11-buff.39", "2.0.11-buff.40")).toBe(false)
  })
})

describe("updater", () => {
  test("stages an update found at launch and shows it as ready", async () => {
    const app = setup()

    await app.updater.start()

    expect(app.calls).toEqual(["check", "download"])
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "2.0.0" })
    expect(app.getReady()).toEqual({ version: "2.0.0" })
  })

  test("offers an external installer without staging or preparing to restart", async () => {
    const app = setup({ external: true })

    await app.updater.start()
    expect(app.calls).toEqual(["check"])
    expect(await app.updater.getState()).toEqual({ status: "download-required", version: "2.0.0" })
    expect(app.getReady()).toBeUndefined()

    await app.updater.install()
    expect(app.calls).toEqual(["check", "check", "external:https://files.test/2.0.0.dmg"])
    expect(await app.updater.getState()).toEqual({ status: "download-required", version: "2.0.0" })
  })

  test("offers an external installer when its version equals the running beta", async () => {
    const app = setup({ currentVersion: "2.0.0", external: true })

    await app.updater.start()

    expect(await app.updater.getState()).toEqual({ status: "download-required", version: "2.0.0" })
  })

  test("keeps an external installer available when a refresh fails", async () => {
    let offline = false
    const app = setup({
      external: true,
      latest: () => {
        if (offline) throw new Error("offline")
        return "2.0.0"
      },
    })
    await app.updater.start()

    offline = true
    await app.updater.check()

    expect(await app.updater.getState()).toEqual({ status: "download-required", version: "2.0.0" })
  })

  test("opens an external installer once for concurrent clicks", async () => {
    let release = () => {}
    const app = setup({
      external: true,
      open: () => new Promise<void>((resolve) => (release = resolve)),
    })
    await app.updater.start()

    const first = app.updater.install()
    const second = app.updater.install()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(app.calls).toEqual(["check", "check", "external:https://files.test/2.0.0.dmg"])
    release()
    await Promise.all([first, second])
    expect(await app.updater.getState()).toEqual({ status: "download-required", version: "2.0.0" })
  })

  // #1030: the channel moves only when a release is promoted. A build newer than the channel (installed
  // straight from the release) must not be offered the channel's older version as an "update".
  test("a channel that points at an older release is not an update", async () => {
    const app = setup({ currentVersion: "0.29.0", latest: () => "0.28.0" })
    await app.updater.start()
    expect(app.calls).toEqual(["check"])
    expect(await app.updater.getState()).toEqual({ status: "up-to-date" })
  })

  test("a window on the earlier numbering takes a release numbered the new way (#848)", async () => {
    const app = setup({ currentVersion: "2.0.11-buff.40", latest: () => "0.30.0" })
    await app.updater.start()
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "0.30.0" })
  })

  test("a staged update is kept when the channel falls back to an older release", async () => {
    let latest = "0.30.0"
    const app = setup({ currentVersion: "0.29.0", latest: () => latest })
    await app.updater.start()
    latest = "0.28.0"
    expect(await app.updater.check()).toEqual({ status: "ready", version: "0.30.0" })
    expect(app.calls).toEqual(["check", "download", "check"])
  })

  test("reports up to date and clears the record once the update is installed", async () => {
    const app = setup({ currentVersion: "2.0.0", ready: { version: "2.0.0" } })

    await app.updater.start()

    expect(await app.updater.getState()).toEqual({ status: "up-to-date" })
    expect(app.calls).toEqual(["check"])
    expect(app.getReady()).toBeUndefined()
  })

  test("revalidates a persisted target through the updater cache on launch without a differential download", async () => {
    const app = setup({ ready: { version: "2.0.0" } })

    await app.updater.start()

    expect(app.calls).toEqual(["check", "download:full"])
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "2.0.0" })
  })

  test("keeps differential downloads after the persisted target was installed", async () => {
    const app = setup({ currentVersion: "2.0.0", ready: { version: "2.0.0" }, latest: () => "3.0.0" })

    await app.updater.start()

    expect(app.calls).toEqual(["check", "download"])
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "3.0.0" })
    expect(app.getReady()).toEqual({ version: "3.0.0" })
  })

  test("downloads newer releases in full once one is staged", async () => {
    let latest = "2.0.0"
    const app = setup({ latest: () => latest })
    await app.updater.start()

    latest = "3.0.0"
    await app.updater.check()

    expect(app.calls).toEqual(["check", "download", "check", "download:full"])
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "3.0.0" })
  })

  test("concurrent checks share one platform check", async () => {
    const app = setup()

    await Promise.all([app.updater.check(), app.updater.check(), app.updater.check()])

    expect(app.calls).toEqual(["check", "download"])
  })

  test("clicking install twice checks once and installs the staged version once", async () => {
    const app = setup()
    await app.updater.start()

    app.updater.installFork()
    app.updater.installFork()

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(app.calls).toEqual(["check", "download", "check", "prepare", "install:2.0.0"])
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "2.0.0" })
  })

  test("ignores checks while an installation is in progress", async () => {
    const app = setup()
    await app.updater.start()
    app.updater.installFork()

    await app.updater.check()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(app.calls).toEqual(["check", "download", "check", "prepare", "install:2.0.0"])
  })

  test("clicking install downloads and installs a newer release", async () => {
    let latest = "2.0.0"
    const app = setup({ latest: () => latest })
    await app.updater.start()

    latest = "3.0.0"
    app.updater.installFork()

    expect(await app.updater.getState()).toEqual({ status: "installing", version: "2.0.0" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(app.calls).toEqual(["check", "download", "check", "download:full", "prepare", "install:3.0.0"])
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "3.0.0" })
  })

  test("clicking install uses the staged release when the final check fails", async () => {
    let offline = false
    const app = setup({
      latest: () => {
        if (offline) throw new Error("offline")
        return "2.0.0"
      },
    })
    await app.updater.start()

    offline = true
    app.updater.installFork()

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(app.calls).toEqual(["check", "download", "check", "prepare", "install:2.0.0"])
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "2.0.0" })
  })

  test("later checks stay silent while ready and pick up newer versions", async () => {
    let latest = "2.0.0"
    const app = setup({ latest: () => latest })
    await app.updater.start()

    await app.updater.check()
    // Nothing new was published: the install button never hid.

    latest = "3.0.0"
    await app.updater.check()
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "3.0.0" })
    expect(app.getReady()).toEqual({ version: "3.0.0" })
  })

  test("keeps the staged update installable when a silent re-check fails", async () => {
    let offline = false
    const app = setup({
      latest: () => {
        if (offline) throw new Error("offline")
        return "2.0.0"
      },
    })
    await app.updater.start()

    offline = true
    await app.updater.check()

    expect(await app.updater.getState()).toEqual({ status: "ready", version: "2.0.0" })
    expect(app.getReady()).toEqual({ version: "2.0.0" })
  })

  test("install during a silent refresh waits for the download, then installs the newer version", async () => {
    let latest = "2.0.0"
    let slowStage = false
    let releaseStage = () => {}
    const app = setup({
      latest: () => latest,
      stage: () => {
        if (!slowStage) return Promise.resolve()
        return new Promise<void>((resolve) => {
          releaseStage = resolve
        })
      },
    })
    await app.updater.start()

    latest = "3.0.0"
    slowStage = true
    const refresh = app.updater.check()
    await new Promise((resolve) => setTimeout(resolve, 0))

    app.updater.installFork()
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "2.0.0" })

    releaseStage()
    await refresh
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "3.0.0" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(app.calls).toEqual(["check", "download", "check", "download:full", "prepare", "install:3.0.0"])
  })

  test("returns to ready after a failed installation and allows a retry", async () => {
    let attempts = 0
    const app = setup({
      install() {
        attempts++
        if (attempts === 1) return Promise.reject(new Error("install failed"))
        return new Promise<never>(() => {})
      },
    })
    await app.updater.start()

    await expect(app.updater.install()).rejects.toThrow("install failed")
    expect(await app.updater.getState()).toEqual({ status: "ready", version: "2.0.0" })

    app.updater.installFork()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(attempts).toBe(2)
    expect(await app.updater.getState()).toEqual({ status: "installing", version: "2.0.0" })
  })
})
