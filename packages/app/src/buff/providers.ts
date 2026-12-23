/**
 * Экран «Providers» в Buff Code (#466). У апстрима подключённым считается провайдер, у которого есть
 * модели; у аккаунта Buff моделей нет без действующей подписки, а вход выполнен. Поэтому
 * подключение — это вход: строка есть сразу, и из неё можно выйти.
 */
interface Named {
  readonly id: string
  readonly name: string
}
interface Integration extends Named {
  readonly connections: readonly { readonly type: string; readonly label?: string }[]
}

/** Строка списка подключений; `pending` — вход выполнен, моделей ещё нет; `account` — чей вход (#470). */
export interface ConnectedRow extends Named {
  readonly pending: boolean
  readonly account?: string
}

const signedIn = (integration: Integration) => integration.connections.some((item) => item.type === "credential")

export function connectedRows(providers: readonly Named[], integrations: readonly Integration[]): ConnectedRow[] {
  const listed = new Set(providers.map((provider) => provider.id))
  const account = (id: string) => {
    const label = integrations
      .find((integration) => integration.id === id)
      ?.connections.find((item) => item.type === "credential")?.label
    return label ? { account: label } : {}
  }
  return [
    ...providers.map(({ id, name }) => ({ id, name, pending: false, ...account(id) })),
    ...integrations
      .filter((integration) => signedIn(integration) && !listed.has(integration.id))
      .map(({ id, name }) => ({ id, name, pending: true, ...account(id) })),
  ]
}

/** Личный аккаунт Buff (#966): вход своим аккаунтом buff.systems, модели — уровни подписки. */
export const BUFF_ACCOUNT = "buff-account"

/** Чей вход личным аккаунтом Buff выполнен; входа нет — ничего. Без подписи — пустая строка. */
export function accountSignedIn(integrations: readonly Integration[]): string | undefined {
  const connection = integrations
    .find((integration) => integration.id === BUFF_ACCOUNT)
    ?.connections.find((item) => item.type === "credential")
  return connection ? (connection.label ?? "") : undefined
}

/** Вход в аккаунт Buff предлагается, пока его нет. */
export function accountSignInOffered(integrations: readonly Integration[]): boolean {
  return integrations.some((integration) => integration.id === BUFF_ACCOUNT && !signedIn(integration))
}

/** Подпись способа подключения: вход в Buff — не ключ API; английская строка, переводит экран (#472). */
export function providerTag(id: string): string | undefined {
  return id === BUFF_ACCOUNT ? "Sign-in with a Buff account" : undefined
}

/** Почему у выполненного входа ещё нет моделей; английская строка, переводит экран. */
export const PENDING_NOTE = "Models will appear when the account has an active subscription"
