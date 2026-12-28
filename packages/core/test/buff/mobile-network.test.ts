// #1296: включённый или выключенный VPN виден по адресам компьютера, контейнеры — нет.
import { expect, test } from "bun:test"
import type os from "node:os"
import { addresses, watchNetwork } from "../../src/buff/mobile/network"

type Interfaces = ReturnType<typeof os.networkInterfaces>
const net = (...list: [string, string, boolean?][]) =>
  Object.fromEntries(list.map(([name, address, internal = false]) => [name, [{ address, internal }]])) as unknown as Interfaces

test("only addresses that say which network the computer is on count", () => {
  const home = net(["lo", "127.0.0.1", true], ["eth0", "192.168.1.5"])
  expect(addresses(home)).toBe("eth0 192.168.1.5")
  expect(addresses(net(["eth0", "192.168.1.5"], ["veth1", "fe80::1"]))).toBe(addresses(home))
  expect(addresses(net(["eth0", "192.168.1.5"], ["tun0", "100.64.0.2"]))).not.toBe(addresses(home))
})

test("a VPN switched on and off is told of once each time", async () => {
  let now = net(["eth0", "192.168.1.5"])
  let told = 0
  const stop = watchNetwork(() => told++, () => now, 5)
  await Bun.sleep(25)
  expect(told).toBe(0)
  now = net(["eth0", "192.168.1.5"], ["tun0", "100.64.0.2"])
  await Bun.sleep(25)
  expect(told).toBe(1)
  now = net(["eth0", "192.168.1.5"])
  await Bun.sleep(25)
  expect(told).toBe(2)
  stop()
  now = net()
  await Bun.sleep(25)
  expect(told).toBe(2)
})
