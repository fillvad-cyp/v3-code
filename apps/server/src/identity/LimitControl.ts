import {
  type ModelSelection,
  type OrchestratorMcpTarget,
  type PrincipalLimitControl,
  type PrincipalId,
  type ServerProvider,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as AuditEvents from "../persistence/AuditEvents.ts";
import * as MemberLimits from "../persistence/MemberLimits.ts";

export const DispatchPrincipal = Context.Reference<PrincipalId | undefined>(
  "v3code/identity/DispatchPrincipal",
  { defaultValue: () => undefined },
);

export class LimitControlDenied extends Schema.TaggedError<LimitControlDenied>()(
  "LimitControlDenied",
  {
    message: Schema.String,
  },
) {}

const routes = (profile: PrincipalLimitControl) => [
  ...profile.subscriptionRoutes,
  ...profile.uncensoredRoutes,
];
const permitted = (profile: PrincipalLimitControl, value: string) => {
  const levels = ["none", "minimal", "low", "medium", "high"];
  const rank = levels.indexOf(value);
  return rank >= 0 && rank <= levels.indexOf(profile.maxReasoning);
};

export function filterProviders(
  providers: ReadonlyArray<ServerProvider>,
  profile: PrincipalLimitControl | null,
): ReadonlyArray<ServerProvider> {
  if (!profile) return providers;
  return providers.flatMap((provider) => {
    const allowed = routes(profile).filter((route) => route.instanceId === provider.instanceId);
    if (!allowed.length) return [];
    const models = (catalog: ReadonlyArray<ServerProviderModel>) =>
      catalog.flatMap((model) => {
        const route = allowed.find((entry) => entry.model === model.slug);
        if (!route) return [];
        const optionDescriptors = (model.capabilities?.optionDescriptors ?? []).flatMap(
          (option) => {
            if (
              option.type !== "select" ||
              option.id !== (route.reasoningOptionId ?? "reasoningEffort")
            )
              return [];
            const options = option.options.filter((choice) => permitted(profile, choice.id));
            if (!options.length) return [];
            return [
              {
                ...option,
                options,
                currentValue:
                  option.currentValue && permitted(profile, option.currentValue)
                    ? option.currentValue
                    : options.at(-1)?.id,
                promptInjectedValues: option.promptInjectedValues?.filter((v) =>
                  permitted(profile, v),
                ),
              },
            ];
          },
        );
        return [
          {
            ...model,
            aliases: [],
            isDefault:
              profile.defaultRoute.instanceId === provider.instanceId &&
              profile.defaultRoute.model === model.slug,
            capabilities: model.capabilities === null ? null : { optionDescriptors },
          },
        ];
      });
    return [
      {
        ...provider,
        models: models(provider.models),
        updateRequiredModels: [],
        ...(provider.workspaceSnapshots === undefined
          ? {}
          : {
              workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
                ...snapshot,
                optionDescriptors: [],
                ...(snapshot.models === undefined ? {} : { models: models(snapshot.models) }),
              })),
            }),
      },
    ];
  });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const limits = yield* MemberLimits.MemberLimitsRepository;
  const audit = yield* AuditEvents.AuditEventRepository;
  const admission = yield* Semaphore.make(1);
  const principalFor = Effect.fn("LimitControl.principalFor")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      principal_id: PrincipalId;
    }>`SELECT principal_id FROM thread_principals WHERE thread_id = ${threadId}`.pipe(Effect.orDie);
    return rows[0]?.principal_id;
  });
  const parentFor = Effect.fn("LimitControl.parentFor")(function* (threadId: ThreadId) {
    // Older forks and delegated children only have projection lineage.
    const [row] = yield* sql<{ parent: ThreadId | null }>`
      SELECT COALESCE(
        (SELECT parent_thread_id FROM thread_principals WHERE thread_id = ${threadId}),
        (SELECT json_extract(payload_json, '$.lineage.parentThreadId')
           FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId})
      ) AS parent`.pipe(Effect.orDie);
    return row?.parent ?? undefined;
  });
  const resolve = (id: PrincipalId | undefined) =>
    id === undefined ? Effect.succeed(null) : limits.getControl(id).pipe(Effect.orDie);
  const record = Effect.fn("LimitControl.record")(function* (
    id: PrincipalId,
    threadId: ThreadId | undefined,
    reason: string,
    deny: boolean,
  ) {
    yield* audit
      .append({
        at: DateTime.formatIso(yield* DateTime.now),
        actorPrincipalId: id,
        actorSessionId: null,
        action: deny ? "limit_control.denied" : "limit_control.clamped",
        resourceType: threadId === undefined ? "principal" : "thread",
        resourceId: threadId ?? id,
        projectId: null,
        ip: null,
        userAgent: null,
        outcome: deny ? "deny" : "allow",
        metadata: { reason },
      })
      .pipe(Effect.orDie);
  });
  const deny = (id: PrincipalId, threadId: ThreadId | undefined, reason: string) =>
    record(id, threadId, reason, true).pipe(
      Effect.andThen(Effect.fail(new LimitControlDenied({ message: "Limit control: " + reason }))),
    );

  const bind = Effect.fn("LimitControl.bind")(function* (
    threadId: ThreadId,
    id: PrincipalId,
    parent?: ThreadId,
  ) {
    yield* sql`INSERT INTO thread_principals(thread_id, principal_id, parent_thread_id)
      VALUES (${threadId}, ${id}, ${parent ?? null}) ON CONFLICT(thread_id) DO UPDATE
      SET parent_thread_id = excluded.parent_thread_id
      WHERE thread_principals.principal_id = excluded.principal_id
        AND thread_principals.parent_thread_id IS NULL AND excluded.parent_thread_id IS NOT NULL
        AND excluded.parent_thread_id = (
          SELECT json_extract(payload_json, '$.lineage.parentThreadId')
          FROM orchestration_v2_projection_threads WHERE thread_id = excluded.thread_id
        )`.pipe(Effect.orDie);
    const bound = yield* principalFor(threadId);
    if (bound !== id && ((yield* resolve(id)) || (yield* resolve(bound)))) {
      return yield* deny(id, threadId, "This thread is assigned to another principal.");
    }
  });

  const select = Effect.fn("LimitControl.select")(function* (
    threadId: ThreadId | undefined,
    selection: ModelSelection,
    mode: "explicit" | "stored" | "execution",
    actor?: PrincipalId,
  ) {
    const id = actor ?? (threadId && (yield* principalFor(threadId)));
    if (!id) return selection;
    const profile = yield* resolve(id);
    if (!profile) return selection;
    const found = routes(profile).find(
      (route) => route.instanceId === selection.instanceId && route.model === selection.model,
    );
    if (!found && mode !== "stored")
      return yield* deny(id, threadId, "This provider instance and model are not allowed.");
    const route = found ?? profile.defaultRoute;
    const key = route.reasoningOptionId ?? "reasoningEffort";
    const options = found ? (selection.options ?? []) : [];
    const effort = options.find((option) => option.id === key)?.value;
    const value =
      typeof effort === "string" && permitted(profile, effort) ? effort : profile.maxReasoning;
    if (found && options.length === 1 && effort === value) return selection;
    if (mode === "execution")
      return yield* deny(
        id,
        threadId,
        "The model options changed. Send again with an allowed effort.",
      );
    if (!found || options.length > 0)
      yield* record(id, threadId, found ? "model options" : "stored route", false);
    return {
      instanceId: route.instanceId,
      model: route.model,
      options: [{ id: key, value }],
    } satisfies ModelSelection;
  });

  const enforceDelegateTarget = Effect.fn("LimitControl.enforceDelegateTarget")(function* (
    parent: ThreadId | undefined,
    target: OrchestratorMcpTarget,
    actor?: PrincipalId,
  ) {
    if (target.environmentId === undefined) return;
    const id = actor ?? (parent && (yield* principalFor(parent)));
    if (id && (yield* resolve(id))) {
      return yield* deny(
        id,
        parent,
        "Omit target.environmentId. This profile cannot be transferred to a linked environment.",
      );
    }
  });

  const delegate = Effect.fn("LimitControl.delegate")(function* (
    id: PrincipalId,
    parent: ThreadId,
    child: ThreadId,
  ) {
    const profile = yield* resolve(id);
    if (profile) {
      // Older delegated tasks predate the binding table. Their durable projection still records lineage.
      const [depth] = yield* sql<{ n: number }>`
        WITH RECURSIVE ancestors(id) AS (
          SELECT ${parent} UNION
          SELECT COALESCE(b.parent_thread_id, s.thread_id, json_extract(t.payload_json, '$.lineage.parentThreadId')) FROM ancestors a
          LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = a.id
          LEFT JOIN thread_principals b ON b.thread_id = a.id
          LEFT JOIN orchestration_v2_projection_subagents s ON s.child_thread_id = a.id AND s.origin = 'app_owned'
          WHERE COALESCE(b.parent_thread_id, s.thread_id, json_extract(t.payload_json, '$.lineage.parentThreadId')) IS NOT NULL
        ) SELECT COUNT(*) AS n FROM ancestors`.pipe(Effect.orDie);
      if (depth!.n > profile.maxDelegationDepth)
        return yield* deny(id, parent, "Maximum delegation depth reached.");
      const [active] = yield* sql<{ n: number }>`
        SELECT COUNT(*) AS n FROM (
          SELECT s.child_thread_id AS child_id,
            CASE WHEN s.child_thread_id IS NULL THEN s.subagent_id END AS remote_id
          FROM orchestration_v2_projection_subagents s
          JOIN thread_principals p ON p.thread_id = s.thread_id
          WHERE p.principal_id = ${id} AND s.origin = 'app_owned'
            AND s.status IN ('pending','starting','running','waiting')
          UNION
          SELECT p.thread_id, NULL FROM thread_principals p
          JOIN orchestration_v2_projection_runs r ON r.thread_id = p.thread_id
          WHERE p.principal_id = ${id} AND p.parent_thread_id IS NOT NULL
            AND r.status IN ('queued','preparing','starting','running','waiting')
        ) WHERE child_id IS NOT ${child}`.pipe(Effect.orDie);
      if (active!.n >= profile.maxActiveDelegatedTasks)
        return yield* deny(id, parent, "Maximum active delegated tasks reached.");
    }
    yield* bind(child, id, parent);
  });
  return {
    resolve,
    bind,
    select,
    principalFor,
    parentFor,
    enforceDelegateTarget,
    delegate,
    deny,
    admission,
  };
});

export class LimitControl extends Context.Service<LimitControl, Effect.Success<typeof make>>()(
  "v3code/identity/LimitControl",
) {}
export const layer = Layer.effect(LimitControl, make);
