import { ProviderInstanceId, type PrincipalLimitControl } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import { isComposerSubmissionBlocked } from "./composerSubmission";
import { limitControlBlockReason, limitControlTooltip } from "./limitControlMessages";

const route = { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" };
const profile: PrincipalLimitControl = {
  subscriptionRoutes: [route],
  uncensoredRoutes: [],
  defaultRoute: route,
  maxReasoning: "medium",
  maxActiveDelegatedTasks: 1,
  maxDelegationDepth: 1,
};

describe("limit control messages", () => {
  it("blocks Send when the only ready provider has no models after filtering", () => {
    const ready = { instanceId: route.instanceId, enabled: true, status: "ready", models: [] };
    const missing = { ...route, model: "qa-no-such-model" };
    const restricted = { ...profile, subscriptionRoutes: [missing], defaultRoute: missing };
    const reason = limitControlBlockReason(restricted, true, [ready], m);
    expect(reason).toBe("No models are available under the owner's limits.");
    expect(
      isComposerSubmissionBlocked({
        submissionTarget: "provider-turn",
        noProviderAvailable: false,
        sendDisabledReason: reason,
        attachmentBlockReason: null,
        environmentUnavailable: false,
      }),
    ).toBe(true);
    expect(limitControlBlockReason(undefined, true, [ready], m)).toBeNull();
    expect(limitControlBlockReason(restricted, false, [ready], m)).toBeNull();
  });

  it("explains an empty restricted catalog only after discovery", () => {
    expect(limitControlBlockReason(profile, true, [], m)).toBe(
      "No models are available under the owner's limits.",
    );
    expect(limitControlBlockReason(undefined, true, [], m)).toBeNull();
    expect(limitControlBlockReason(profile, false, [], m)).toBeNull();
    const model = { slug: route.model, name: "Showcase", capabilities: null, isCustom: false };
    expect(
      limitControlBlockReason(profile, true, [{ models: [] }, { models: [model] }], m),
    ).toBeNull();
  });

  it.each([
    [1, 1, "1 active delegated task and 1 level of delegation"],
    [0, 1, "0 active delegated tasks and 1 level of delegation"],
    [1, 2, "1 active delegated task and 2 levels of delegation"],
    [2, 3, "2 active delegated tasks and 3 levels of delegation"],
  ] as const)("pluralizes %i tasks and %i levels independently", (tasks, depth, expected) => {
    expect(
      limitControlTooltip(
        { ...profile, maxActiveDelegatedTasks: tasks, maxDelegationDepth: depth },
        m,
      ),
    ).toBe(`Reasoning up to medium, up to ${expected}.`);
  });
});
