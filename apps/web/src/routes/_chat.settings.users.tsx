import { createFileRoute } from "@tanstack/react-router";
import { PrincipalId } from "@t3tools/contracts";

import { UsersSettingsPage } from "../components/settings/UsersSettings";

function SettingsUsersRoute() {
  const search = Route.useSearch();
  return <UsersSettingsPage initialPrincipalId={search.user ?? null} />;
}

export const Route = createFileRoute("/_chat/settings/users")({
  validateSearch: (raw: Record<string, unknown>): { readonly user?: PrincipalId } =>
    typeof raw.user === "string" && raw.user.trim().length > 0
      ? { user: PrincipalId.make(raw.user.trim()) }
      : {},
  component: SettingsUsersRoute,
});
