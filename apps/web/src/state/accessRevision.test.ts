import {
  EnvironmentId,
  ProviderInstanceId,
  type AuthSessionState,
  type PrincipalLimitControl,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { advanceAccessRevision, subscribeToLimitChanges } from "./accessRevision";
import { environmentSession } from "./session";

it("refreshes only the affected session on profile assignment, edits and removal", () => {
  const id = EnvironmentId.make("limited");
  const route = { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" };
  const profile = {
    subscriptionRoutes: [route],
    uncensoredRoutes: [],
    defaultRoute: route,
    maxReasoning: "medium",
    maxActiveDelegatedTasks: 1,
    maxDelegationDepth: 1,
  } satisfies PrincipalLimitControl;
  const config = Atom.make<{ principalLimitControl?: PrincipalLimitControl } | null>({});
  let revision = 5;
  const session = Atom.make(() =>
    AsyncResult.success<AuthSessionState>({
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      accessRevision: revision,
    }),
  ).pipe(Atom.swr({ staleTime: 30_000, revalidateOnMount: true }));
  using sessionFor = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(session);
  const readRevision = () => AsyncResult.getOrThrow(appAtomRegistry.get(session)).accessRevision;
  const unmount = appAtomRegistry.mount(session);
  const unsubscribe = subscribeToLimitChanges(id, config);
  try {
    expect(readRevision()).toBe(5);
    revision = 6;
    appAtomRegistry.set(config, { principalLimitControl: profile });
    expect(readRevision()).toBe(6);
    revision = 7;
    appAtomRegistry.set(config, { principalLimitControl: structuredClone(profile) });
    expect(readRevision()).toBe(6);
    appAtomRegistry.set(config, { principalLimitControl: profile });
    route.model = "todo-list";
    appAtomRegistry.set(config, { principalLimitControl: profile });
    expect(readRevision()).toBe(7);
    revision = 8;
    appAtomRegistry.set(config, null);
    expect(readRevision()).toBe(7);
    appAtomRegistry.set(config, {});
    expect(readRevision()).toBe(8);
    expect(sessionFor.mock.calls).toEqual([[id], [id], [id]]);
  } finally {
    unsubscribe();
    unmount();
  }
});

describe("advanceAccessRevision", () => {
  it("records the initial revision without triggering a redundant refresh", () => {
    expect(advanceAccessRevision(null, { snapshotRevision: 3, sessionRevision: 3 })).toEqual({
      nextRevision: 3,
      refreshSession: false,
      refreshMembers: false,
    });
  });

  it("refreshes both session and members when the access snapshot revision advances", () => {
    expect(advanceAccessRevision(3, { snapshotRevision: 4, sessionRevision: 3 })).toEqual({
      nextRevision: 4,
      refreshSession: true,
      refreshMembers: true,
    });
  });

  it("does not trigger a duplicate member refresh when session catches up to the same revision", () => {
    expect(advanceAccessRevision(4, { snapshotRevision: 4, sessionRevision: 4 })).toEqual({
      nextRevision: 4,
      refreshSession: false,
      refreshMembers: false,
    });
  });

  it("refreshes members when session state observes a newer revision on its own", () => {
    expect(advanceAccessRevision(4, { snapshotRevision: undefined, sessionRevision: 5 })).toEqual({
      nextRevision: 5,
      refreshSession: false,
      refreshMembers: true,
    });
  });

  it("ignores older or missing revisions", () => {
    expect(advanceAccessRevision(5, { snapshotRevision: 4, sessionRevision: 3 })).toEqual({
      nextRevision: 5,
      refreshSession: false,
      refreshMembers: false,
    });
    expect(
      advanceAccessRevision(null, { snapshotRevision: undefined, sessionRevision: undefined }),
    ).toEqual({
      nextRevision: null,
      refreshSession: false,
      refreshMembers: false,
    });
  });
});
