#!/usr/bin/env bash
# Тесты пакетов Buff Code в окружении, где они проходят целиком — как у пользователя и в CI:
#   buff/unit.sh [пакет…]   (без пакетов — все, у которых есть сценарий test или каталог test)
# Что задаёт окружение и почему:
#  - без обхода прав файлов (root в контейнере игнорирует chmod — тесты прав врут);
#  - init — убирает осиротевшие процессы (иначе «убитый» потомок жив как зомби);
#  - виртуальный дисплей с оконным менеджером — окна Electron и перетаскивание X11;
#  - Electron без песочницы root и без GPU (рисует программно), общая память побольше;
#  - локаль UTF-8 — пути с не-ASCII именами; HOME не во /tmp — пути /tmp не сокращаются до ~.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${IMAGE:-buff-code-build:local}"
# Рабочее дерево git (worktree) называет свой каталог git путём хоста: без него в контейнере git
# отвечает «not a git repository» и падают тесты, которые зовут git в дереве (Npm.add и др.).
mounts=(-v "$ROOT:/src")
if [ -f "$ROOT/.git" ]; then
  common="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)"
  mounts+=(-v "$common:$common")
fi
cd "$ROOT/packages"
packages=("$@")
if [ ${#packages[@]} -eq 0 ]; then
  for dir in */; do
    { grep -q '"test":' "$dir/package.json" 2>/dev/null || [ -d "$dir/test" ]; } && packages+=("${dir%/}")
  done
fi
# Один пакет — в своём контейнере; его вывод целиком печатается, когда он закончил.
logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
test_one() {
  local pkg=$1 run
  # Свой сценарий test (у core — изоляция HOME); без него — тесты пакета напрямую.
  run="bun test"; grep -q '"test":' "$pkg/package.json" && run="bun run test"
  docker run --rm --init --shm-size=1g --cap-drop DAC_OVERRIDE --cap-drop DAC_READ_SEARCH \
    -e LANG=C.UTF-8 -e HOME=/root -e ELECTRON_DISABLE_SANDBOX=1 -e BUFF_TEST_NO_GPU=1 \
    "${mounts[@]}" -w "/src/packages/$pkg" "$IMAGE" \
    xvfb-run -a -s "-screen 0 1920x1080x24" sh -c "openbox >/dev/null 2>&1 & $run" >"$logs/$pkg.log" 2>&1 \
    || touch "$logs/$pkg.failed"
  { echo "== $pkg"; cat "$logs/$pkg.log"; } >"$logs/$pkg.out"
  cat "$logs/$pkg.out"
}
# Две самые долгие очереди (cli и core — по нескольку минут) идут рядом с остальными пакетами (#1204):
# прогон длится как самая долгая из них, а не как их сумма.
rest=()
for pkg in "${packages[@]}"; do
  case "$pkg" in
    cli | core) test_one "$pkg" & ;;
    *) rest+=("$pkg") ;;
  esac
done
for pkg in ${rest[@]+"${rest[@]}"}; do test_one "$pkg"; done
wait
failed=()
for pkg in "${packages[@]}"; do if [ -f "$logs/$pkg.failed" ]; then failed+=("$pkg"); fi; done
if [ ${#failed[@]} -gt 0 ]; then echo "НЕ ПРОШЛИ: ${failed[*]}"; exit 1; fi
echo "ВСЕ ПРОШЛИ: ${packages[*]}"
