import { type ModelSelection, PrincipalId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as AuditEvents from "../persistence/AuditEvents.ts";
import * as MemberLimits from "../persistence/MemberLimits.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LimitControl from "./LimitControl.ts";

export const layer = LimitControl.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(MemberLimits.layer, AuditEvents.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

export const employee = PrincipalId.make("limited-employee");

export const restrict = Effect.fn("test.restrict")(function* (
  { instanceId, model }: ModelSelection,
  maxActiveDelegatedTasks = 1,
  maxDelegationDepth = 1,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT OR IGNORE INTO principals (id,kind,display_name,status,created_at,updated_at)
      VALUES (${employee},'member','Member','active',0,0)`;
  const limits = yield* MemberLimits.MemberLimitsRepository;
  yield* limits.setControl(employee, {
    subscriptionRoutes: [{ instanceId, model }],
    uncensoredRoutes: [],
    defaultRoute: { instanceId, model },
    maxReasoning: "low",
    maxActiveDelegatedTasks,
    maxDelegationDepth,
  });
});
