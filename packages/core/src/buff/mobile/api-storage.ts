// Buff (#969): хранилище человека на облачной машине — её дом целиком. Клиент листает его, читает
// и пишет файлы, заводит и убирает папки; на своём компьютере эти команды отказывают — там телефон
// по-прежнему видит только известные проекты. Здесь же «Результаты»: файлы, которые агент отдал.
//
// Граница — дом машины: путь не выходит из него ни точками, ни абсолютным адресом, ни ссылкой
// (проверяется настоящий путь, как у `send_file`). Настроек и переписки Buff Code в доме нет
// (#1053): они лежат в служебной папке машины, вне его. Скрытое в самом доме — кэши и настройки
// программ, которые ставил агент (.npm, .cache, .local): в списке дома их нет никогда.
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile, open } from "node:fs/promises"
import path from "node:path"
import type { BuffArtifacts } from "@opencode/schema/buff-artifacts"
import { BuffSendFile } from "@opencode/schema/buff-send-file"
import { Effect } from "effect"
import { FSUtil } from "@opencode/util/fs-util"
import * as Photon from "../../image/photon.js"
import { isProjectOf, rpc, str, within, type Kit, type MachineLimits, type Ops } from "./api-kit.js"
import { projectOfDirectory } from "./api-chats.js"
import { cutFile, inline, type IsText } from "./file-parts.js"
import { FILE_ID, tokenOf, type FilesDoor } from "./files-door.js"
import { phoneRefusal } from "./refusal.js"
import { rarePicture, shownType } from "./picture-type.js"
import { orientationOf, SCREEN_WORTH, screenPicture } from "./screen-picture.js"

/** Абсолютный путь внутри `home` для того, что назвал клиент; undefined — путь из дома выходит. */
export function insideHome(home: string, given: string): string | undefined {
  if (given.includes("\0")) return undefined
  const whole = path.resolve(home, given.startsWith("/") ? given : `./${given}`)
  return within(home, whole) ? whole : undefined
}

/** Меняется ли путь отсюда: всё, кроме самого дома. */
export function changeable(home: string, whole: string): boolean {
  return path.relative(home, whole) !== ""
}

/**
 * Попадает ли имя в список папки (#1053). Скрытое в самом доме — служебное программ машины, его
 * нет никогда; глубже (.git, .env проекта) — своё человека: видно, когда он просит скрытое.
 */
export function listed(home: string, folder: string, name: string, hidden: boolean): boolean {
  if (name === "lost+found") return false
  if (!name.startsWith(".")) return true
  return hidden && folder !== home
}

/** Часть файла хранилища для клиента — как у `files.read`. */
export async function readPart(
  whole: string,
  shown: string,
  args: Record<string, unknown>,
  part: number,
  isText: IsText,
) {
  const given = { path: shown, mime: BuffSendFile.mimeOf(whole), from: args.from }
  return inline(await cutFile(whole, given, part), args.raw === true, isText)
}

/**
 * A file handed to the file gateway (#1080): the reply names it there, the client takes it over
 * HTTP. The same answer as a read's, without the content; `text` — the read would have come as
 * text (asked not raw, and the file's beginning reads as text), so the client decodes it the same.
 */
export async function handOver(
  door: FilesDoor,
  token: string,
  whole: string,
  shown: string,
  args: Record<string, unknown>,
  isText: IsText,
) {
  const info = await stat(whole).catch(() => undefined)
  if (!info?.isFile()) throw phoneRefusal("No such file")
  const mime = BuffSendFile.mimeOf(whole)
  const handle = await open(whole, "r")
  const head = Buffer.alloc(Math.min(65536, info.size))
  try {
    await handle.read(head, 0, head.length, 0)
  } finally {
    await handle.close()
  }
  const kept = await door.give(token, whole, { name: path.basename(whole), type: mime })
  return { path: shown, mime, size: kept.size, file_id: kept.id, text: args.raw !== true && isText(mime, head) }
}

/** A preview's longest side and the heaviest picture decoded for one, unless the machine's limits name theirs. */
const THUMB_SIDE = 480
const THUMB_SOURCE_MAX = 32 * 1024 * 1024
/** A preview's size: small enough for one relay reply — the relay's part, not a setting. */
const THUMB_BASE64 = 80 * 1024
/** Previews kept ready in memory, each under its file's version: a rewritten file never meets its old one. */
const THUMB_KEPT = 48
/** The resizer, loaded once: the photon wasm the model's pictures already go through. */
let resizer: Promise<Effect.Success<typeof Photon.make>> | undefined
const kept = new Map<string, { mime: string; base64: string }>()
/**
 * Making a picture holds the whole process, so the pictures wait for each other (#1212), and between
 * two of them there is a moment for the other commands: a chat does not stand while its previews are made.
 */
const BREATH_MS = 10
let making: Promise<unknown> = Promise.resolve()
const inTurn = <T>(make: () => Promise<T>): Promise<T> => {
  const turn = making.then(make)
  making = turn.catch(() => undefined).then(() => new Promise((done) => setTimeout(done, BREATH_MS)))
  return turn
}

/** A file's version (#1033): its size and the moment it was last written. A rewritten file has another. */
export const versionOf = (info: { size: number; mtimeMs: number }): string => `${info.size}-${Math.round(info.mtimeMs)}`

/**
 * A picture made small (#969): a card of «Результаты» and a chat's row (#1033) draw it without the
 * whole original. The reply names the file's version; a client that holds a preview says which
 * (`known`) and gets the bytes only when the file has changed since.
 */
export async function thumbnail(whole: string, shown: string, options: { known?: unknown; limits?: MachineLimits } = {}) {
  const info = await stat(whole).catch(() => undefined)
  if (!info?.isFile()) throw phoneRefusal("No such file")
  const mime = BuffSendFile.mimeOf(whole)
  if (!mime.startsWith("image/") || info.size > (options.limits?.thumbSourceMaxBytes || THUMB_SOURCE_MAX))
    throw phoneRefusal("No preview for this file")
  const version = versionOf(info)
  if (options.known === version) return { path: shown, version, same: true as const }
  const picture = { name: shown, mime, limits: options.limits }
  const small = await smallPicture([whole, version].join("\0"), picture, async () => (await readFile(whole)).toString("base64"))
  if (!small) throw phoneRefusal("No preview for this file")
  return { path: shown, version, ...small }
}

/** A picture made small, kept ready under its `key`; `load` — its base64. None — it cannot be made. */
export async function smallPicture(
  key: string,
  picture: SmallOf,
  load: () => Promise<string>,
): Promise<{ mime: string; base64: string } | undefined> {
  const side = picture.limits?.thumbSide || THUMB_SIDE
  const at = [key, side].join("\0")
  return kept.get(at) ?? inTurn(async () => kept.get(at) ?? makeSmall(at, side, picture, load))
}

interface SmallOf {
  name: string
  mime: string
  limits?: MachineLimits
}

async function makeSmall(at: string, side: number, picture: SmallOf, load: () => Promise<string>) {
  resizer ??= Effect.runPromise(Photon.make)
  const normalize = await resizer
  const content = { uri: picture.name, content: await load(), encoding: "base64" as const, mime: picture.mime }
  if ((content.content.length * 3) / 4 > (picture.limits?.thumbSourceMaxBytes || THUMB_SOURCE_MAX) + 2) return undefined
  // Снимок, повёрнутый по EXIF (#1296): уменьшение EXIF теряет, и в ленте он лежал бы на боку.
  const own = Buffer.from(content.content, "base64")
  const upright = orientationOf(own) === 1 ? undefined : await screenPicture(own, { side, bytes: (THUMB_BASE64 * 3) / 4 })
  const small = upright ? { mime: upright.mime, content: upright.base64 } : await Effect.runPromise(
    normalize(picture.name, content, { autoResize: true, maxWidth: side, maxHeight: side, maxBase64Bytes: THUMB_BASE64 }),
  ).catch(() => undefined)
  if (!small) return undefined
  const made = { mime: small.mime, base64: small.content }
  kept.set(at, made)
  for (const old of kept.keys()) {
    if (kept.size <= THUMB_KEPT) break
    kept.delete(old)
  }
  return made
}

/** The last pictures made for a screen, by their file and its version: one looked at again is ready. */
const SCREENS_KEPT = 6
const screens = new Map<string, Promise<{ mime: string; base64: string } | undefined>>()

/**
 * A picture asked for by a screen (`screen`, #1296): a light copy in one reply, the file's own size
 * beside it. Undefined — the file is light itself, is no picture or one that cannot be read: the
 * caller answers with the file, as ever.
 */
export async function screenCopy(
  key: string,
  file: { path: string; mime: string; size: number },
  args: Record<string, unknown>,
  limits: MachineLimits | undefined,
  load: () => Promise<Uint8Array>,
) {
  if (args.screen !== true || !file.mime.startsWith("image/") || (file.size <= SCREEN_WORTH && !rarePicture(file.mime))) return undefined
  if (file.size > (limits?.thumbSourceMaxBytes || THUMB_SOURCE_MAX)) return undefined
  const copy = screens.get(key) ?? inTurn(async () => screenPicture(await load()))
  screens.delete(key)
  screens.set(key, copy)
  for (const old of screens.keys()) {
    if (screens.size <= SCREENS_KEPT) break
    screens.delete(old)
  }
  const made = await copy.catch(() => undefined)
  return made && { ...file, from: 0, ...made, screen: true as const }
}

/** The same for a public link's page: the copy's own bytes. */
export async function shareScreen(key: string, { file, bytes }: { file: { mime: string; size: number }; bytes: Uint8Array }) {
  // Файл могли переписать: копия — этих байтов, а не прежних.
  const version = createHash("sha256").update(bytes).digest("hex")
  const copy = await screenCopy(["share", key, version].join("\n"), { path: "", ...file }, { screen: true }, undefined, async () => bytes)
  return copy && { mime: copy.mime, bytes: new Uint8Array(Buffer.from(copy.base64, "base64")) }
}

/** The same for a file on the disk. */
export async function screenOfFile(
  whole: string,
  file: { path: string; mime: string },
  args: Record<string, unknown>,
  limits: MachineLimits | undefined,
) {
  if (args.screen !== true) return undefined
  const info = await stat(whole).catch(() => undefined)
  if (!info?.isFile()) return undefined
  return screenCopy([whole, versionOf(info)].join("\0"), { ...file, size: info.size }, args, limits, () => readFile(whole))
}

/** A chat's file by its path inside the chat's folder; a path or a link that leaves it is refused. */
export async function insideFolder(folder: string, given: string): Promise<string> {
  const root = await realpath(folder)
  const whole = path.resolve(root, given.replace(/^\.?\/+/, ""))
  if (given.includes("\0") || !within(root, whole)) throw phoneRefusal("Only inside the project")
  const resolved = await realpath(whole).catch(() => undefined)
  if (resolved === undefined) throw phoneRefusal("No such file")
  if (resolved === root || !within(root, resolved)) throw phoneRefusal("Only inside the project")
  return resolved
}

export function storageOps(
  kit: Kit,
  extra: { part: number; isText: IsText },
): Ops {
  const home = kit.machine.home
  const cloudOnly = () => {
    if (!kit.machine.cloud) throw phoneRefusal("Available in Buff with an account only")
  }
  // Настоящий путь самого глубокого существующего предка: ссылка, ведущая из дома, — отказ.
  const real = async (whole: string): Promise<void> => {
    const root = await realpath(home)
    for (let at = whole; ; at = path.dirname(at)) {
      const resolved = await realpath(at).catch(() => undefined)
      if (resolved === undefined) {
        if (at === path.dirname(at)) break
        continue
      }
      if (!within(root, resolved)) throw phoneRefusal("Only inside your storage")
      return
    }
  }
  const place = async (args: Record<string, unknown>, key = "path", change = false): Promise<string> => {
    cloudOnly()
    const given = typeof args[key] === "string" ? (args[key] as string) : ""
    const whole = insideHome(home, given || ".")
    if (!whole) throw phoneRefusal("Only inside your storage")
    await real(whole)
    if (change && !changeable(home, whole)) throw phoneRefusal("Only inside your storage")
    return whole
  }
  const shown = (whole: string) => path.relative(home, whole)
  return {
    "storage.list": async (args) => {
      const whole = await place(args)
      const names = await readdir(whole).catch(() => {
        throw phoneRefusal("No such folder")
      })
      const entries = (
        await Promise.all(
          names
            .filter((name) => listed(home, whole, name, args.hidden === true))
            .map(async (name) => {
              // Ссылка, ведущая из дома, и то, что не прочиталось, в список не входят.
              const info = await real(path.join(whole, name))
                .then(() => stat(path.join(whole, name)))
                .catch(() => undefined)
              if (!info || (!info.isFile() && !info.isDirectory())) return []
              return [
                {
                  name,
                  type: info.isDirectory() ? ("directory" as const) : ("file" as const),
                  size: info.isDirectory() ? 0 : info.size,
                  modified: Math.round(info.mtimeMs),
                },
              ]
            }),
        )
      ).flat()
      return {
        entries: entries.toSorted((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1,
        ),
      }
    },
    "storage.read": async (args) => {
      const whole = await place(args)
      const file = { path: shown(whole), mime: shownType(FSUtil.mimeType(whole)) }
      const copy = await screenOfFile(whole, file, args, kit.machine.limits)
      if (copy) return copy
      if (kit.door && args.via === "gateway")
        return handOver(kit.door, tokenOf(args), whole, shown(whole), args, extra.isText)
      return readPart(whole, shown(whole), args, extra.part, extra.isText)
    },
    "storage.thumb": async (args) => {
      const whole = await place(args)
      return thumbnail(whole, shown(whole), { known: args.known, limits: kit.machine.limits })
    },
    // Файл приходит частями (`attachment_upload`), сюда — уже целиком.
    "storage.write": async (args) => {
      const whole = await place(args, "path", true)
      // Из шлюза файлов (#1080): воркер кладёт файл прямо на место, мимо канала и этого процесса.
      if (kit.door && args.file_id !== undefined) {
        const id = str(args, "file_id")
        if (!FILE_ID.test(id)) throw phoneRefusal("The file did not upload completely — attach it again")
        await kit.door.take(tokenOf(args), id, whole, kit.machine.limits.uploadMaxBytes)
        return {}
      }
      const upload = kit.takeUpload(str(args, "upload_id"))
      await mkdir(path.dirname(whole), { recursive: true })
      await writeFile(whole, upload.bytes)
      return {}
    },
    "storage.mkdir": async (args) => {
      await mkdir(await place(args, "path", true), { recursive: true })
      return {}
    },
    "storage.remove": async (args) => {
      const whole = await place(args, "path", true)
      if (!(await stat(whole).catch(() => undefined))) throw phoneRefusal("No such file")
      await rm(whole, { recursive: true, force: true })
      return {}
    },
    "storage.rename": async (args) => {
      const from = await place(args, "path", true)
      const to = await place(args, "to", true)
      if (!(await stat(from).catch(() => undefined))) throw phoneRefusal("No such file")
      if (await stat(to).catch(() => undefined)) throw phoneRefusal("A file with this name is already there")
      await mkdir(path.dirname(to), { recursive: true })
      await rename(from, to)
      return {}
    },
    // Результаты: файлы, отданные агентом, свежие первыми. `project` не назван — все; null — из
    // чатов вне проектов; id — из чатов этого проекта.
    "artifacts.list": async (args) => {
      cloudOnly()
      const at = await kit.home()
      // #1049: папки чатов вне проектов — не проекты: их файлы — «вне проектов».
      const projects = (await kit.projects().catch(() => [])).filter((p) => isProjectOf(kit.machine, at, p))
      const wanted =
        args.project === null
          ? { directories: [at.directory], except: projects.map((p) => p.canonical) }
          : typeof args.project === "string"
            ? { directories: [(await kit.project(args.project)).canonical] }
            : {}
      const offset = typeof args.cursor === "string" ? Number(args.cursor) || 0 : 0
      const page = await rpc<{ items: BuffArtifacts.Item[]; next?: number }>(kit, at.directory, "buff.artifacts", "list", {
        ...(typeof args.session === "string" && args.session ? { sessionID: args.session } : {}),
        ...wanted,
        limit: Number(args.limit ?? 50) || 50,
        offset,
      })
      const items = await Promise.all(
        (page?.items ?? []).map(async (item) => {
          const whole = path.resolve(item.directory ?? at.directory, item.file)
          return {
            id: item.id,
            session: item.sessionID,
            sessionTitle: item.title ?? "",
            project: projectOfDirectory(item.directory, at, projects),
            path: whole,
            name: item.name,
            mime: item.mime,
            bytes: item.bytes,
            ...(item.note ? { note: item.note } : {}),
            time: item.time,
            exists: Boolean(insideHome(home, whole)) && Boolean(await stat(whole).catch(() => undefined)),
          }
        }),
      )
      // Нарисованную картинку агент нередко отдаёт ещё раз (`send_file`): один файл в одном чате —
      // один результат, по самой свежей записи.
      const seen = new Set<string>()
      const once = items.filter((item) => {
        const key = `${item.session}\u0000${item.path}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      return { items: once, ...(page?.next !== undefined ? { cursor: String(page.next) } : {}) }
    },
  }
}
