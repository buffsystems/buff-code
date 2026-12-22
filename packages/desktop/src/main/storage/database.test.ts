import { describe, expect, test } from "bun:test"
import { DatabaseSync } from "node:sqlite"
import path from "node:path"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-sqlite"
import { migrate, openDatabase } from "./database"
import { migrations } from "./migration.gen"

const tables = (db: ReturnType<typeof drizzle>) =>
  db
    .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .map((row) => row.name)

describe("database", () => {
  test("bootstraps every table on a fresh database and is idempotent", () => {
    const database = openDatabase(":memory:")
    expect(tables(database.db)).toEqual(["blob", "document", "migration", "state"])
    expect(migrate(database.db)).toEqual([])
    database.close()
  })

  test("adopts a drafts.sqlite created before the journal existed", () => {
    const native = new DatabaseSync(":memory:")
    native.exec(
      "CREATE TABLE document (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE blob (id TEXT PRIMARY KEY, data BLOB NOT NULL); INSERT INTO document VALUES ('k', 'v')",
    )
    const db = drizzle({ client: native })
    expect(migrate(db)).toEqual(migrations.map((migration) => migration.id))
    expect(tables(db)).toEqual(["blob", "document", "migration", "state"])
    expect(db.all<{ value: string }>(sql`SELECT value FROM document`)).toEqual([{ value: "v" }])
    expect(migrate(db)).toEqual([])
  })

  // Buff (#1178): tabs, drafts and the history of an earlier version keep their rows.
  test("renames the namespaces an earlier version stored under upstream's name", () => {
    const native = new DatabaseSync(":memory:")
    const db = drizzle({ client: native })
    migrate(db)
    native.exec(`
      DELETE FROM migration WHERE id LIKE '%_buff-names';
      INSERT INTO state VALUES ('opencode.window.w1.dat', 'tabs', '[1]', 5), ('opencode.global.dat', 'model', 'old', 5),
        ('buff.global.dat', 'model', 'new', 6), ('default.dat', 'settings.v3', '{}', 5);
      INSERT INTO document VALUES ('opencode.draft.a.1.dat:draft:prompt', '{}'), ('default:x', 'x');
    `)

    expect(migrate(db)).toHaveLength(1)
    expect(
      native
        .prepare("SELECT name, key, value, updated_at FROM state ORDER BY name")
        .all()
        .map((row) => ({ ...row })),
    ).toEqual([
      { name: "buff.global.dat", key: "model", value: "new", updated_at: 6 },
      { name: "buff.window.w1.dat", key: "tabs", value: "[1]", updated_at: 5 },
      { name: "default.dat", key: "settings.v3", value: "{}", updated_at: 5 },
    ])
    expect(
      native
        .prepare("SELECT key FROM document ORDER BY key")
        .all()
        .map((row) => ({ ...row })),
    ).toEqual([{ key: "buff.draft.a.1.dat:draft:prompt" }, { key: "default:x" }])
  })

  test("rendered registry matches the drizzle-kit output on disk", async () => {
    const directory = path.join(import.meta.dirname, "migration")
    const ids = (await Array.fromAsync(new Bun.Glob("*/migration.sql").scan({ cwd: directory })))
      .map((file) => path.dirname(file))
      .sort()
    expect(migrations.map((migration) => migration.id)).toEqual(ids)
    for (const migration of migrations) {
      const source = (await Bun.file(path.join(directory, migration.id, "migration.sql")).text()).replaceAll(
        "\r\n",
        "\n",
      )
      for (const statement of migration.statements) expect(source).toContain(statement)
    }
  })
})
