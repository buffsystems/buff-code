// Заливка выпуска в реестр (#764): файл, который в реестре уже лежит ТЕМИ ЖЕ байтами, не льётся
// заново; лежащий другой сборкой — заменяется. Перевыпуск той же версии (исправления в рамках
// выпуска) иначе оставлял на зеркале файлы и суммы первой сборки, а на GitHub — новые.
import { expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"

const lib = join(import.meta.dir, "..", "publish-lib.sh")

/** push_one с поддельным oras: манифест в реестре несёт `registryDigest` (пусто — тега нет). */
function pushOne(content: string, registryDigest: string) {
  const dir = mkdtempSync(join(tmpdir(), "publish-"))
  const log = join(dir, "oras.log")
  const oras = join(dir, "oras")
  writeFileSync(
    oras,
    `#!/usr/bin/env bash
echo "$*" >> ${log}
if [ "$1 $2" = "manifest fetch" ]; then
  [ -n "${registryDigest}" ] || exit 1
  echo '{"schemaVersion":2,"layers":[{"mediaType":"application/octet-stream","digest":"${registryDigest}","size":3,"annotations":{"org.opencontainers.image.title":"a.txt"}}]}'
fi
`,
  )
  chmodSync(oras, 0o755)
  writeFileSync(join(dir, "a.txt"), content)
  const run = Bun.spawnSync(["bash", "-c", `source ${lib}; push_one a.txt`], {
    cwd: dir,
    env: { PATH: `${dir}:${process.env.PATH}`, VERSION: "0.28.0", REGISTRY: "r", REPO: "buff/downloads", ORAS_OPTS: "", PUBLISH_ATTEMPTS: "1" },
  })
  const calls = (() => {
    try {
      return readFileSync(log, "utf8")
    } catch {
      return ""
    }
  })()
  return { out: run.stdout.toString(), code: run.exitCode, pushed: calls.includes("push ") }
}

const sha = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex")

test("тех же байт в реестре — не льётся", () => {
  const r = pushOne("abc", sha("abc"))
  expect(r.code).toBe(0)
  expect(r.pushed).toBe(false)
  expect(r.out).toContain("уже в реестре")
})

test("в реестре другая сборка того же файла — заменяется", () => {
  const r = pushOne("abc", sha("old build"))
  expect(r.code).toBe(0)
  expect(r.pushed).toBe(true)
  expect(r.out).toContain("заменяю")
})

test("файла в реестре нет — льётся", () => {
  const r = pushOne("abc", "")
  expect(r.code).toBe(0)
  expect(r.pushed).toBe(true)
})

// В реестр — только мелкие файлы (#1162): сборки лежат на GitHub, витрина отправляет за ними туда.
const here = join(import.meta.dir, "..")

/** Выпуск во временном каталоге и поддельные oras/curl: журнал вызовов и код выхода скрипта. */
function runScript(script: "publish.sh" | "promote.sh", onGithub: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "release-"))
  const rel = join(root, "buff/release/0.45.0")
  const bin = join(root, "bin")
  Bun.spawnSync(["mkdir", "-p", rel, bin])
  const files = ["buff-linux-x64.tar.gz", "buff-code-desktop-win-x64.exe", "buff-code-desktop-win-x64.exe.blockmap", "buff-windows-tools-x64-git.tar.zst", "latest.yml", "update-cli-npm.json", "changelog.json", "install"]
  for (const f of files) writeFileSync(join(rel, f), f)
  writeFileSync(join(rel, "SHA256SUMS"), files.map((f) => `${"0".repeat(64)}  ${f}`).join("\n") + "\n")
  writeFileSync(join(rel, "SHA256SUMS.sig"), "sig")
  const log = join(root, "calls.log")
  // Реестр знает всё, что в него залили: манифест есть у каждого тега.
  writeFileSync(join(bin, "oras"), `#!/usr/bin/env bash\necho "oras $*" >> ${log}\n[ "$1 $2" = "manifest fetch" ] && echo '{"digest":"sha256:x"}'\nexit 0\n`)
  writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash\necho "curl $*" >> ${log}\nfor f in ${onGithub.join(" ")}; do [[ "\${@: -1}" == */$f ]] && exit 0; done\nexit 22\n`)
  chmodSync(join(bin, "oras"), 0o755)
  chmodSync(join(bin, "curl"), 0o755)
  const run = Bun.spawnSync(["bash", join(here, script), "0.45.0", ...(script === "promote.sh" ? ["latest"] : []), root], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, PUBLISH_ATTEMPTS: "1" },
  })
  const calls = (() => {
    try {
      return readFileSync(log, "utf8")
    } catch {
      return ""
    }
  })()
  return { code: run.exitCode, err: run.stderr.toString(), calls, files }
}

test("в реестр уезжают только мелкие файлы: суммы, подпись, install, ответы обновлений", () => {
  const r = runScript("publish.sh")
  expect(r.code).toBe(0)
  const pushed = [...r.calls.matchAll(/oras push \S+:0\.45\.0-(\S+) /g)].map((m) => m[1]).sort()
  expect(pushed).toEqual(["changelog.json", "install", "latest.yml", "sha256sums", "sha256sums.sig", "update-cli-npm.json"])
})

test("канал открывается, когда мелкие файлы в реестре, а сборки — на GitHub", () => {
  const builds = ["buff-linux-x64.tar.gz", "buff-code-desktop-win-x64.exe", "buff-code-desktop-win-x64.exe.blockmap", "buff-windows-tools-x64-git.tar.zst"]
  const ok = runScript("promote.sh", builds)
  expect(ok.code).toBe(0)
  expect(ok.calls).toContain("channel-latest-code")
  expect(ok.calls).toContain("https://github.com/buffsystems/buff-code/releases/download/0.45.0/buff-code-desktop-win-x64.exe")
  // Мелкие файлы GitHub не спрашивают: их отдаёт витрина из реестра.
  expect(ok.calls).not.toContain("download/0.45.0/latest.yml")
  const lost = runScript("promote.sh", builds.slice(1))
  expect(lost.code).toBe(1)
  expect(lost.err).toContain("на GitHub нет: buff-linux-x64.tar.gz")
  expect(lost.calls).not.toContain("channel-latest-code")
})
