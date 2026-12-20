import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE member_limits ADD COLUMN limit_control_json TEXT`;
  yield* sql`CREATE TABLE thread_principals (
    thread_id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL REFERENCES principals(id),
    parent_thread_id TEXT
  )`;
  yield* sql`CREATE INDEX thread_principals_principal ON thread_principals(principal_id)`;
});
