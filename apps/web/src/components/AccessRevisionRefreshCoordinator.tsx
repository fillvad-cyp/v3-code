import { AuthAccessReadScope, type EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { subscribeToLimitChanges, useSyncAccessRevision } from "../state/accessRevision";
import { useEnvironments } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { supportsMembersCapability } from "./settings/MembersSettings.logic";

/** Refreshes session and member caches whenever a multi-user environment's access revision advances. */
export function AccessRevisionRefreshCoordinator() {
  const { environments } = useEnvironments();
  return environments.map((environment) =>
    environment.connection.phase === "connected" ? (
      <EnvironmentAccessRevisionSync
        key={environment.environmentId}
        environmentId={environment.environmentId}
        supportsMembers={supportsMembersCapability(
          environment.serverConfig?.environment.capabilities,
        )}
      />
    ) : null,
  );
}

function EnvironmentAccessRevisionSync({
  environmentId,
  supportsMembers,
}: {
  readonly supportsMembers: boolean;
  readonly environmentId: EnvironmentId;
}) {
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  useSyncAccessRevision(environmentId, supportsMembers && canReadAccess);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- profile pushes invalidate the HTTP session even without access:read
  useEffect(
    () => subscribeToLimitChanges(environmentId, serverEnvironment.configValueAtom(environmentId)),
    [environmentId],
  );
  return null;
}
