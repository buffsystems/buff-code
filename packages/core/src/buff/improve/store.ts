// Buff (#1237): что машина помнит о переданных чатах — ответ на предложение, счёт новых чатов,
// очередь отправки и отпечатки принятого. Файл в каталоге Buff Code, только владельцу: очередь
// переживает перезапуск.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"

/** Чат, который человек передал, а сервер ещё не принял. */
export interface Queued {
  readonly chat: string
  readonly title: string
  /** Миг согласия, эпоха в мс: уходит только то, что было в чате тогда. */
  readonly consentAt: number
  /** Аккаунт, от которого дано согласие; null — без входа. */
  readonly login: string | null
  /** Следующая попытка, эпоха в мс; 0 — сейчас. */
  readonly nextAt: number
}

/** Чат, который сервер принял. */
export interface Accepted {
  readonly fingerprint: string
  /** По какой миг чат передан, эпоха в мс. */
  readonly until: number
}

export interface State {
  /** «Не буду делиться». */
  readonly off: boolean
  /** Чатов, начатых на машине, — всего; только растёт. */
  readonly total: number
  /** До какого момента чаты сосчитаны, эпоха в мс. */
  readonly countedTo: number
  /** Сколько их было, когда человек ответил в последний раз. */
  readonly base: number
  readonly queue: readonly Queued[]
  readonly accepted: Readonly<Record<string, Accepted>>
}

export const EMPTY: State = { off: false, total: 0, countedTo: 0, base: 0, queue: [], accepted: {} }

export interface Store {
  get(): Promise<State>
  /** Изменить состояние; изменения идут по одному. */
  change(next: (state: State) => State): Promise<State>
}

function serial(read: () => Promise<State>, write: (state: State) => Promise<void>): Store {
  let last: Promise<unknown> = Promise.resolve()
  return {
    get: () => last.then(read, read),
    change(next) {
      const run = async () => {
        const state = next(await read())
        await write(state)
        return state
      }
      const done = last.then(run, run)
      last = done
      return done
    },
  }
}

export function fileStore(dir: string): Store {
  const file = path.join(dir, "improve.json")
  const read = async (): Promise<State> => {
    const text = await readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return undefined
      // Не прочитали — не значит «ничего нет»: пустое состояние стёрло бы отказ и очередь.
      throw err
    })
    const saved: Partial<State> = text === undefined ? {} : JSON.parse(text)
    return { ...EMPTY, ...saved }
  }
  return serial(read, async (state) => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(`${file}.tmp`, JSON.stringify(state) + "\n", { mode: 0o600 })
    await rename(`${file}.tmp`, file)
  })
}

export function memStore(state: State = EMPTY): Store {
  return serial(
    async () => state,
    async (next) => void (state = next),
  )
}
