import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261222170000_session_unread",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session_v2\` ADD \`unread\` integer DEFAULT 0 NOT NULL;`)
      // Until now few clients marked views: every chat there is counts as seen, or they would all light up (#1233).
      yield* tx.run(`UPDATE \`session_v2\` SET \`time_viewed\` = \`time_idle\` WHERE \`time_idle\` IS NOT NULL;`)
    })
  },
}

export default migration
