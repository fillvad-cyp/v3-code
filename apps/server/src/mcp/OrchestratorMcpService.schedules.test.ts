import * as Limits from "../identity/LimitControl.testkit.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OWNER_PRINCIPAL_ID } from "../identity/InvitationService.ts";
import { DispatchPrincipal, LimitControl } from "../identity/LimitControl.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import { HandlersLayer } from "./McpToolAccess.ts";
import { liveThreadsLayer } from "./McpToolAccess.testkit.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { McpInvocationContext, type McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(Projects.ProjectService)({}),
  Layer.mock(Providers.ProviderRegistry)({}),
  Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
  liveThreadsLayer,
  Layer.mock(Launch.ThreadLaunchService)({}),
  Layer.mock(Git.GitVcsDriver)({}),
  Layer.mock(Secrets.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

const layer = Schedules.layer.pipe(Layer.provideMerge(dependencies));

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = {
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    };
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect("Limit Control prevents an MCP client from rewriting an unassigned schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    yield* Limits.restrict({ instanceId: ProviderInstanceId.make("codex"), model: "test" });
    const mcp = yield* Mcp.OrchestratorMcpService;
    const failure = yield* mcp
      .updateScheduledTask(
        { ...client, client: { ...client.client!, principalId: Limits.employee } },
        { scheduledTaskId: id, prompt: "Changed" },
      )
      .pipe(Effect.flip);
    expect(failure.message).toContain("not assigned");
    expect((yield* schedules.list()).tasks[0]?.prompt).toBe("Review");
  }).pipe(
    Effect.provide(Mcp.layer.pipe(Layer.provideMerge(layer), Layer.provideMerge(Limits.layer))),
  ),
);

it.effect("run_scheduled_task_now rejects owner and legacy tasks for limited MCP callers", () =>
  Effect.gen(function* () {
    const control = yield* LimitControl;
    const legacy = yield* fixture;
    const owner = yield* fixture.pipe(Effect.provideService(DispatchPrincipal, OWNER_PRINCIPAL_ID));
    const thread = {
      threadId: ThreadId.make("bound"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerSessionId: "test",
    };
    yield* Limits.restrict({ instanceId: thread.providerInstanceId, model: "test" });
    yield* control.bind(thread.threadId, Limits.employee);
    const toolkit = yield* ThreadToolkit;
    for (const scope of [
      { ...client, client: { ...client.client!, principalId: Limits.employee } },
      { ...client, client: undefined, thread },
      {
        ...client,
        client: undefined,
        thread: {
          ...thread,
          threadId: ThreadId.make("explicit"),
          principalId: Limits.employee,
        },
      },
    ]) {
      for (const { id } of [legacy, owner]) {
        const parts = yield* toolkit
          .handle("run_scheduled_task_now", { taskId: id })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provideService(McpInvocationContext, scope),
          );
        expect(parts.at(-1)?.result).toMatchObject({
          code: "orchestration_error",
          message: "Limit control: This scheduled task is not assigned to you.",
        });
      }
    }
    expect((yield* legacy.schedules.list()).tasks.map((task) => task.runCount)).toEqual([0, 0]);
  }).pipe(
    Effect.provide(
      HandlersLayer.layer(ThreadHandlers.layer).pipe(
        Layer.provideMerge(layer),
        Layer.provideMerge(Limits.layer),
        Layer.provideMerge(Layer.mock(ThreadSearch.ThreadSearch)({})),
      ),
    ),
  ),
);

it.effect("limited callers see and control only their own webhook endpoints", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const mcp = yield* Mcp.OrchestratorMcpService;
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
    yield* Limits.restrict(modelSelection);
    const create = schedules.upsert({
      title: "Webhook",
      prompt: "Review",
      projectId: ProjectId.make("project"),
      schedule: { type: "webhook" },
      enabled: true,
      workspaceStrategy: { type: "root" },
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    const limited = Effect.provideService(DispatchPrincipal, Limits.employee);
    const legacy = (yield* create).task;
    const owner = (yield* create.pipe(Effect.provideService(DispatchPrincipal, OWNER_PRINCIPAL_ID)))
      .task;
    const own = (yield* create.pipe(limited)).task;
    const [snapshot] = yield* schedules
      .subscribeList()
      .pipe(
        Stream.provideService(DispatchPrincipal, Limits.employee),
        Stream.take(1),
        Stream.runCollect,
      );
    expect(snapshot!.tasks).toHaveLength(3);
    expect(own.webhook?.url).toBeTruthy();
    expect(snapshot!.tasks.find((task) => task.id === own.id)?.webhook).toEqual(own.webhook);
    for (const task of [legacy, owner]) {
      const id = task.id;
      expect(snapshot!.tasks.find((row) => row.id === id)?.webhook).toBeUndefined();
      const denial = "Limit control: This scheduled task is not assigned to you.";
      expect((yield* schedules.rotateWebhookToken({ id }).pipe(limited, Effect.flip)).message).toBe(
        denial,
      );
      expect(
        (yield* schedules.setEnabled({ id, enabled: false }).pipe(limited, Effect.flip)).message,
      ).toBe(denial);
      expect((yield* schedules.runNow({ id }).pipe(limited, Effect.flip)).message).toBe(denial);
      const refused = yield* schedules
        .triggerWebhook({
          hookId: id,
          token: task.webhook!.path.split("/").at(-1)!,
          method: "POST",
          path: "/api/hooks/" + id,
          query: "",
          headers: {},
          body: new Uint8Array(),
          bodyText: "",
        })
        .pipe(limited, Effect.flip);
      expect(refused.message).toBe(denial);
      const deletion = yield* mcp
        .deleteScheduledTask(
          { ...client, client: { ...client.client!, principalId: Limits.employee } },
          { scheduledTaskId: id },
        )
        .pipe(Effect.flip);
      expect(deletion.message).toContain(denial);
      const visible = yield* schedules
        .list()
        .pipe(Effect.provideService(DispatchPrincipal, OWNER_PRINCIPAL_ID));
      expect(visible.tasks.find((row) => row.id === id)).toEqual(task);
    }
    const rotated = yield* schedules.rotateWebhookToken({ id: own.id }).pipe(limited);
    expect(rotated.task.webhook?.url).toBeTruthy();
    expect(rotated.task.webhook?.url).not.toEqual(own.webhook?.url);
    const unrestricted = yield* schedules
      .rotateWebhookToken({ id: legacy.id })
      .pipe(Effect.provideService(DispatchPrincipal, OWNER_PRINCIPAL_ID));
    expect(unrestricted.task.webhook?.url).not.toEqual(legacy.webhook?.url);
  }).pipe(
    Effect.provide(Mcp.layer.pipe(Layer.provideMerge(layer), Layer.provideMerge(Limits.layer))),
    Effect.provideService(
      Schedules.ScheduledTaskWebhookOrigin,
      Effect.succeed({ relayHookBaseUrl: "https://hooks.example.test" }),
    ),
  ),
);
