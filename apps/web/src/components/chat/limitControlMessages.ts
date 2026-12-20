import type { PrincipalLimitControl, ServerProvider } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export function limitControlBlockReason(
  profile: PrincipalLimitControl | undefined,
  providerCatalogKnown: boolean,
  providers: ReadonlyArray<Pick<ServerProvider, "models">>,
  resolve: MessageResolver,
): string | null {
  return profile &&
    providerCatalogKnown &&
    providers.every((provider) => provider.models.length === 0)
    ? resolve(msg("No models are available under the owner's limits."))
    : null;
}

export function limitControlTooltip(
  profile: PrincipalLimitControl,
  resolve: MessageResolver,
): string {
  return resolve(
    msg(
      "Reasoning up to {effort}, up to {tasks, plural, one {{tasks} active delegated task} other {{tasks} active delegated tasks}} and {depth, plural, one {{depth} level of delegation} other {{depth} levels of delegation}}.",
      {
        effort: profile.maxReasoning,
        tasks: profile.maxActiveDelegatedTasks,
        depth: profile.maxDelegationDepth,
      },
    ),
  );
}
