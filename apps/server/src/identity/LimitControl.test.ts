import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { LimitControl } from "./LimitControl.ts";
import * as Limits from "./LimitControl.testkit.ts";

it.effect("counts an active remote delegation with no local child thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const control = yield* LimitControl;
    const parent = ThreadId.make("parent");
    const child = ThreadId.make("local-child");
    yield* Limits.restrict({ instanceId: ProviderInstanceId.make("codex"), model: "test" });
    yield* control.bind(parent, Limits.employee);
    yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES ('remote', ${parent}, 'node', 'codex', NULL, 'app_owned', 'running', '2026-01-01T00:00:00Z', '{}')`;
    const denial = yield* control.delegate(Limits.employee, parent, child).pipe(Effect.flip);
    assert.include(denial.message, "Maximum active delegated tasks reached");
    assert.isUndefined(yield* control.principalFor(child));
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed' WHERE subagent_id = 'remote'`;
    yield* control.delegate(Limits.employee, parent, child);
  }).pipe(Effect.provide(Limits.layer)),
);

it.effect(
  "counts distinct remote tasks, deduplicates local runs and excludes the current child",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const control = yield* LimitControl;
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      const next = ThreadId.make("next");
      yield* Limits.restrict({ instanceId: ProviderInstanceId.make("codex"), model: "test" }, 2);
      yield* control.bind(parent, Limits.employee);
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES ('a', ${parent}, 'node', 'codex', NULL, 'app_owned', 'running', '2026-01-01T00:00:00Z', '{}'),
             ('b', ${parent}, 'node', 'codex', NULL, 'app_owned', 'waiting', '2026-01-01T00:00:00Z', '{}')`;
      const denial = yield* control.delegate(Limits.employee, parent, child).pipe(Effect.flip);
      assert.include(denial.message, "Maximum active delegated tasks reached");
      assert.isUndefined(yield* control.principalFor(child));

      yield* control.bind(child, Limits.employee, parent);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET child_thread_id = ${child} WHERE subagent_id = 'a'`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('run', ${child}, 1, 'codex', 'running', '2026-01-01T00:00:00Z', '{}')`;
      yield* control.delegate(Limits.employee, parent, child);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed' WHERE subagent_id = 'b'`;
      yield* control.delegate(Limits.employee, parent, next);
      assert.equal(yield* control.principalFor(next), Limits.employee);
    }).pipe(Effect.provide(Limits.layer)),
);
