// The to-do progress above the composer (#463, #1043): the latest to-do list of the session as the
// design system's card, folded to its line «Дела · 3 из 7 · the current one»; a click unfolds it.

import { BuffTodo } from "@opencode/schema/buff-todo"
import { useServerData } from "../../../react/core"
import { BuffTodoCard } from "../../todo/todo-card"
import type { BuffScope } from "./scope"
import "./buff.css"

export function TodoBar(props: { scope: BuffScope }) {
  const sessionID = props.scope.sessionID
  const messages = useServerData(props.scope.server, (state) =>
    sessionID ? state.session.message[sessionID] : undefined,
  )
  const items = messages ? BuffTodo.latest(messages) : undefined
  if (!items?.length) return null
  return (
    <div data-component="buff-todo-bar">
      <BuffTodoCard items={items} defaultOpen={false} className="buff-todo-strip" />
    </div>
  )
}
