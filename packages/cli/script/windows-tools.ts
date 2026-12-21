import { $ } from "bun"
import { createHash } from "node:crypto"
import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import type { WindowsToolsPlan } from "../../core/src/buff/windows-tools/plan"

// Buff (#1135): инструменты командной строки для Windows — bash с утилитами и git, Python, jq и
// zip. В установщик они не кладутся: сборка Windows-цели собирает из закреплённых выпусков
// (версии и sha256 ниже) три архива tar.zst на архитектуру, выпуск публикует их рядом с файлами
// Buff Code, а бинарь, которому вшиты их суммы, сам скачивает нужное при первом запуске.
// Содержимое выпусков не меняется; в каждую часть добавлены тексты лицензий и уведомление.

type Arch = "x64" | "arm64"
type Source = { url: string; sha256: string }

const GIT_TAG = "v2.56.0.windows.2"
const GIT = {
  x64: {
    url: `https://github.com/git-for-windows/git/releases/download/${GIT_TAG}/Git-2.56.0.2-64-bit.tar.bz2`,
    sha256: "16ca394bdb94b372267d79e1e10b68763674f73e03e0648202a7971a8a730a84",
  },
  arm64: {
    url: `https://github.com/git-for-windows/git/releases/download/${GIT_TAG}/Git-2.56.0.2-arm64.tar.bz2`,
    sha256: "221865b66f4e6ce8f86837acd777c4580e23de8bf526e99dda274c2544cab7a0",
  },
} satisfies Record<Arch, Source>

// python-build-standalone — сборки CPython, которые ставит uv: переносимые, с pip.
const PYTHON_RELEASE = "20261211"
const PYTHON_VERSION = "3.14.11"
const python = (triple: string, sha256: string): Source => ({
  url: `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_RELEASE}/cpython-${PYTHON_VERSION}%2B${PYTHON_RELEASE}-${triple}-install_only_stripped.tar.gz`,
  sha256,
})
const PYTHON = {
  x64: python("x86_64-pc-windows-msvc", "5247f95c0eb3fa100b7b74257a224e4a82678c3454f006128c52ddff3ac22b50"),
  arm64: python("aarch64-pc-windows-msvc", "cc92fe2fe5f04d044f9e7e6eb0f0bf816fc43944e5d8afd09bf8e68219df8029"),
} satisfies Record<Arch, Source>

const JQ_VERSION = "1.8.2"
const JQ = {
  x64: {
    url: `https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}/jq-windows-amd64.exe`,
    sha256: "a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627",
  },
  arm64: {
    url: `https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}/jq-windows-arm64.exe`,
    sha256: "083b5377392bc57cf27052b6d20a2d927770683bca844632901ff38b4b7b0ac7",
  },
} satisfies Record<Arch, Source>

// Info-ZIP zip 3.0, сборка GnuWin32: обычная программа Windows (x86 — идёт и на arm64), без среды
// msys — работает и в Git Bash человека, и в PowerShell. Исходники zip — внутри архива.
const ZIP = {
  url: "https://downloads.sourceforge.net/project/gnuwin32/zip/3.0/zip-3.0-bin.zip",
  sha256: "291c7404c728e0714fc95148b526ce471bdc09c45a65a4e0c51bff4a00825ad2",
}
const ZIP_DEP = {
  url: "https://downloads.sourceforge.net/project/gnuwin32/zip/3.0/zip-3.0-dep.zip",
  sha256: "2e60c455e06664ac633507d2d4ccda6a09b78f59a9b70e82201d2c5e8b9305d2",
}

const root = path.resolve(import.meta.dirname, "..", "..", "..")
const licenses = path.join(root, "buff", "windows-tools")
const cache = path.resolve(import.meta.dirname, "..", ".cache", "windows-tools")
const built = new Map<Arch, Promise<WindowsToolsPlan.Pins["components"]>>()

/**
 * Архивы набора для архитектуры — в `<outdir>/windows-tools/`, один раз за сборку; ответ — их
 * имена, суммы и размеры для вшивания в бинарь.
 */
export function windowsTools(arch: Arch, outdir: string) {
  const known = built.get(arch)
  if (known) return known
  const pending = build(arch, path.join(outdir, "windows-tools"))
  built.set(arch, pending)
  return pending
}

/** Строка для define `BUFF_WINDOWS_TOOLS`: адрес выпуска на витрине и архивы. */
export function windowsToolsDefine(site: string, version: string, components: WindowsToolsPlan.Pins["components"]) {
  return JSON.stringify(JSON.stringify({ base: `${site}/downloads/${version}`, components }))
}

async function build(arch: Arch, out: string): Promise<WindowsToolsPlan.Pins["components"]> {
  const stage = path.join(cache, `stage-${arch}`)
  await rm(stage, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  await Promise.all([
    stageGit(arch, path.join(stage, "git")),
    stagePython(arch, path.join(stage, "python")),
    stageUtils(arch, path.join(stage, "utils")),
  ])
  const components = {
    git: await pack(arch, stage, "git", out),
    python: await pack(arch, stage, "python", out),
    utils: await pack(arch, stage, "utils", out),
  }
  await rm(stage, { recursive: true, force: true })
  return components
}

async function stageGit(arch: Arch, dir: string) {
  await mkdir(dir, { recursive: true })
  await $`tar -xjf ${await fetchSource(GIT[arch])} -C ${dir}`
  await expectFiles(dir, ["bin/bash.exe", "cmd/git.exe", "usr/bin/unzip.exe", "usr/bin/grep.exe"])
  await copyFile(path.join(licenses, "git-COPYING.txt"), path.join(dir, "COPYING.txt"))
  await notice(dir, [
    `Git for Windows ${GIT_TAG}, unmodified: ${GIT[arch].url}`,
    "Git and most of the bundled programs are free software under the GNU General Public License,",
    "version 2 (COPYING.txt); the licenses of the other programs are in usr/share/licenses and",
    `${arch === "x64" ? "ucrt64" : "clangarm64"}/share/licenses where the packages ship them.`,
    `Source code: https://github.com/git-for-windows/git/tree/${GIT_TAG} and the packages listed at`,
    "https://github.com/git-for-windows/git-sdk-64 (MSYS2 and MINGW packages of Git for Windows).",
  ])
}

async function stagePython(arch: Arch, dir: string) {
  const unpack = `${dir}.unpack`
  await mkdir(unpack, { recursive: true })
  await $`tar -xzf ${await fetchSource(PYTHON[arch])} -C ${unpack}`
  await rename(path.join(unpack, "python"), dir)
  await rm(unpack, { recursive: true, force: true })
  // На Windows у Python нет `python3`, а в PATH чистой Windows `python3` — заглушка магазина.
  await copyFile(path.join(dir, "python.exe"), path.join(dir, "python3.exe"))
  await expectFiles(dir, ["python.exe", "python3.exe", "LICENSE.txt", "Lib/site-packages/pip/__init__.py"])
  await notice(dir, [
    `Python ${PYTHON_VERSION} from python-build-standalone ${PYTHON_RELEASE}, unmodified except python3.exe,`,
    `a copy of python.exe: ${PYTHON[arch].url}`,
    "Python is distributed under the PSF License Agreement; it and the licenses of the bundled",
    "libraries are in LICENSE.txt. Source code: https://www.python.org/downloads/source/ and",
    "https://github.com/astral-sh/python-build-standalone.",
  ])
}

async function stageUtils(arch: Arch, dir: string) {
  await mkdir(dir, { recursive: true })
  await copyFile(await fetchSource(JQ[arch]), path.join(dir, "jq.exe"))
  const zip = await fetchSource(ZIP)
  await $`unzip -joq ${zip} bin/zip.exe contrib/zip/3.0/zip-3.0-src/LICENSE -d ${dir}`
  await rename(path.join(dir, "LICENSE"), path.join(dir, "zip-LICENSE.txt"))
  await $`unzip -joq ${await fetchSource(ZIP_DEP)} bin/bzip2.dll -d ${dir}`
  await copyFile(path.join(licenses, "jq-COPYING.txt"), path.join(dir, "jq-COPYING.txt"))
  await copyFile(path.join(licenses, "bzip2-LICENSE.txt"), path.join(dir, "bzip2-LICENSE.txt"))
  await expectFiles(dir, ["jq.exe", "zip.exe", "bzip2.dll"])
  await notice(dir, [
    `jq ${JQ_VERSION}, unmodified: ${JQ[arch].url}`,
    "  MIT license, jq-COPYING.txt. Source code: https://github.com/jqlang/jq",
    `Info-ZIP Zip 3.0, GnuWin32 build, unmodified: ${ZIP.url}`,
    "  Info-ZIP license, zip-LICENSE.txt. Source code: inside that archive (contrib/zip/3.0).",
    `bzip2 1.0.5 library (bzip2.dll), GnuWin32 build, unmodified: ${ZIP_DEP.url}`,
    "  BSD-style license, bzip2-LICENSE.txt. Source code: https://sourceware.org/bzip2/",
  ])
}

async function notice(dir: string, lines: string[]) {
  await writeFile(
    path.join(dir, "THIRD-PARTY-NOTICES.txt"),
    ["Downloaded by Buff Code into its own data folder for the commands it runs.", "", ...lines, ""].join("\r\n"),
  )
}

async function expectFiles(dir: string, files: string[]) {
  for (const file of files)
    if (!(await stat(path.join(dir, file)).catch(() => undefined))?.isFile())
      throw new Error(`windows-tools: ${path.basename(dir)} lacks ${file}`)
}

/**
 * Часть — в tar.zst: zstd с длинным окном (27 — предел, который распаковщик принимает без
 * настроек) втрое меньше gzip на дереве Git. Порядок, время и владельцы зафиксированы, жёсткие
 * ссылки развёрнуты в файлы (Windows их из tar не поднимет).
 */
async function pack(arch: Arch, stage: string, part: string, out: string): Promise<WindowsToolsPlan.Pin> {
  const file = `buff-windows-tools-${arch}-${part}.tar.zst`
  const target = path.join(out, file)
  await $`tar --format=gnu --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 --hard-dereference -C ${path.join(stage, part)} -cf - . | zstd -q -19 --long=27 -T0 -f -o ${target}`
  const bytes = new Uint8Array(await Bun.file(target).arrayBuffer())
  return { file, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length }
}

const fetching = new Map<string, Promise<string>>()

/** Исходный выпуск — один раз в кэш пакета, со сверкой суммы; архитектуры собираются разом и делят его. */
function fetchSource(source: Source) {
  const known = fetching.get(source.url)
  if (known) return known
  const pending = download(source)
  fetching.set(source.url, pending)
  return pending
}

async function download(source: Source) {
  const file = path.join(cache, "sources", decodeURIComponent(source.url.split("/").at(-1)!))
  if (await Bun.file(file).exists()) return file
  await mkdir(path.dirname(file), { recursive: true })
  const response = await fetch(source.url)
  if (!response.ok) throw new Error(`windows-tools: ${source.url} — ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (createHash("sha256").update(bytes).digest("hex") !== source.sha256)
    throw new Error(`windows-tools: контрольная сумма ${source.url} не сошлась`)
  await Bun.write(`${file}.part`, bytes)
  await rename(`${file}.part`, file)
  return file
}
