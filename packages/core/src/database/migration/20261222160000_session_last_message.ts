import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

// Buff (#1231): `time_updated` is now when the chat's last message came, the AI's included. Chats
// answered before that get the end of their last turn, so the lists are right at once.
const migration: DatabaseMigration.Migration = {
  id: "20261222160000_session_last_message",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        `UPDATE \`session_v2\` SET \`time_updated\` = \`time_idle\` WHERE \`time_idle\` > \`time_updated\`;`,
      )
    })
  },
}

export default migration
