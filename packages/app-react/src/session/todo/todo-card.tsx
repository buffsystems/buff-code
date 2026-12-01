// The agent's to-do list in the window (#463, #1043): the design system's card, the phone's look —
// «Дела · 2 из 6 · the current item», the items by the phone's marks; the line folds it.
// The same card stands in the timeline of both layouts and in the strip over the box.

import { TodoCard } from "@buff/ui/react"
import { BuffTodo } from "@opencode/schema/buff-todo"
import { useI18n } from "../../i18n/provider"

export function BuffTodoCard(props: { items: readonly BuffTodo.Item[]; defaultOpen?: boolean; className?: string }) {
  const t = useI18n().buff.t
  const state = BuffTodo.progress(props.items)
  return (
    <TodoCard
      title={t("To-dos")}
      progress={t("{n} of {total}", { n: state.done, total: state.total })}
      current={state.current ?? t("all done")}
      items={props.items.map((item) => ({ content: item.content, status: item.status }))}
      statusLabels={{ completed: t("completed"), in_progress: t("in progress"), pending: t("pending") }}
      defaultOpen={props.defaultOpen}
      className={props.className}
    />
  )
}
