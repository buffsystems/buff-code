// Buff (#1296): сеть компьютера сменилась — включили или выключили VPN, перешли на другой Wi-Fi.
// Связь со шлюзом при этом умирает молча: ничего не приходит, и ничто об этом не говорит, а телефон
// ждёт ответа. Общего для всех систем события об этом нет, поэтому адреса сверяются раз в две секунды.
import os from "node:os"

const LOOK_MS = 2_000

type Interfaces = ReturnType<typeof os.networkInterfaces>

/** Адреса, по которым видно смену сети; служебные (сам компьютер, fe80:: контейнеров) не считаются. */
export function addresses(interfaces: Interfaces): string {
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list ?? []).filter((a) => !a.internal && !a.address.startsWith("fe80:")).map((a) => `${name} ${a.address}`))
    .sort()
    .join("\n")
}

/** Зовёт `changed` при каждой смене адресов; возвращает отмену. */
export function watchNetwork(changed: () => void, look: () => Interfaces = os.networkInterfaces, everyMs = LOOK_MS): () => void {
  let before = addresses(look())
  const timer = setInterval(() => {
    const now = addresses(look())
    if (now === before) return
    before = now
    changed()
  }, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
