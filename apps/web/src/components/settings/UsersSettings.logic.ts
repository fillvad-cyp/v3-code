import {
  type AuthSessionState,
  type Invitation,
  type MemberWithMemberships,
  type MembershipState,
  type Principal,
  type PrincipalId,
  type PrincipalKind,
  type ProjectId,
  type ProjectMembership,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { normalizeSearchText } from "../../lib/utils";
import type { InviteProjectOption } from "./MemberInviteDialog";
import {
  ASSIGNABLE_PROJECT_ROLES,
  CEILING_TEMPLATE_LABELS,
  PRINCIPAL_STATUS_LABELS,
  PROJECT_ROLE_LABELS,
  deriveProjectMemberPermissions,
  inferCeilingTemplate,
  isSessionOwner,
  type AssignableProjectRole,
} from "./MembersSettings.logic";

export const PRINCIPAL_KIND_LABELS: Readonly<Record<PrincipalKind, string>> = {
  owner: msg("Owner", { $context: "principal kind" }),
  member: msg("Member", { $context: "principal kind" }),
  external: msg("External", { $context: "principal kind" }),
  service: msg("Service", { $context: "principal kind" }),
};

const MEMBERSHIP_STATE_SORT_ORDER: Readonly<Record<MembershipState, number>> = {
  active: 0,
  invited: 1,
  suspended: 2,
  removed: 3,
};

export type UsersPageMode =
  | "loading-session"
  | "session-error"
  | "unauthenticated"
  | "owner"
  | "member";

export interface UsersPageGate {
  readonly mode: UsersPageMode;
  readonly isOwner: boolean;
  readonly multiUserEnabled: boolean;
  readonly showMultiUserExplainer: boolean;
  readonly canToggleMultiUser: boolean;
  readonly shouldFetchMembers: boolean;
  readonly showUsersWorkspace: boolean;
  readonly showMyAccess: boolean;
}

export function deriveUsersPageGate(input: {
  readonly session: AuthSessionState | null;
  readonly sessionPending: boolean;
  readonly sessionHasError: boolean;
  readonly canUpdateMultiUserSetting: boolean;
  readonly canReadMembers: boolean;
  readonly membersSupported: boolean;
  readonly settingsMultiUser?: boolean | undefined;
}): UsersPageGate {
  const multiUserEnabled =
    input.settingsMultiUser !== undefined ? input.settingsMultiUser : input.membersSupported;

  if (input.sessionHasError && input.session === null) {
    return {
      mode: "session-error",
      isOwner: false,
      multiUserEnabled,
      showMultiUserExplainer: false,
      canToggleMultiUser: false,
      shouldFetchMembers: false,
      showUsersWorkspace: false,
      showMyAccess: false,
    };
  }

  if (input.sessionPending && input.session === null) {
    return {
      mode: "loading-session",
      isOwner: false,
      multiUserEnabled,
      showMultiUserExplainer: false,
      canToggleMultiUser: false,
      shouldFetchMembers: false,
      showUsersWorkspace: false,
      showMyAccess: false,
    };
  }

  if (!input.session?.authenticated) {
    return {
      mode: "unauthenticated",
      isOwner: false,
      multiUserEnabled,
      showMultiUserExplainer: false,
      canToggleMultiUser: false,
      shouldFetchMembers: false,
      showUsersWorkspace: false,
      showMyAccess: false,
    };
  }

  const isOwner = isSessionOwner(input.session);
  const canQueryMembers = input.canReadMembers && (multiUserEnabled || input.membersSupported);

  if (isOwner) {
    return {
      mode: "owner",
      isOwner: true,
      multiUserEnabled,
      showMultiUserExplainer: !multiUserEnabled,
      canToggleMultiUser: input.canUpdateMultiUserSetting,
      shouldFetchMembers: canQueryMembers,
      showUsersWorkspace: canQueryMembers,
      showMyAccess: false,
    };
  }

  return {
    mode: "member",
    isOwner: false,
    multiUserEnabled,
    showMultiUserExplainer: false,
    canToggleMultiUser: false,
    shouldFetchMembers: canQueryMembers,
    showUsersWorkspace: canQueryMembers,
    showMyAccess: true,
  };
}

export function principalInitials(displayName: string): string {
  const tokens = displayName
    .trim()
    .split(/[\s._-]+/u)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return "?";
  if (tokens.length === 1) {
    const chars = Array.from(tokens[0]!);
    return chars.slice(0, 2).join("").toUpperCase();
  }
  const first = Array.from(tokens[0]!)[0] ?? "";
  const second = Array.from(tokens[1]!)[0] ?? "";
  return `${first}${second}`.toUpperCase() || "?";
}

export function filterUsersList(
  members: ReadonlyArray<MemberWithMemberships>,
  query: string,
  projectTitleById: ReadonlyMap<ProjectId, string>,
  resolve: MessageResolver = m,
): ReadonlyArray<MemberWithMemberships> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return members;
  const tokens = normalizedQuery.split(" ");

  return members.filter((entry) => {
    const ceilingTemplate = inferCeilingTemplate(entry.principal.ceiling);
    const fields = [
      entry.principal.displayName,
      entry.principal.email ?? "",
      entry.principal.id,
      entry.principal.kind,
      resolve(PRINCIPAL_KIND_LABELS[entry.principal.kind]),
      entry.principal.status,
      resolve(PRINCIPAL_STATUS_LABELS[entry.principal.status]),
      ceilingTemplate ?? "",
      ceilingTemplate ? resolve(CEILING_TEMPLATE_LABELS[ceilingTemplate]) : "",
      ...entry.memberships.flatMap((membership) => [
        projectTitleById.get(membership.projectId) ?? membership.projectId,
        membership.role,
        resolve(PROJECT_ROLE_LABELS[membership.role]),
      ]),
    ].map(normalizeSearchText);

    return tokens.every((token) => fields.some((field) => field.includes(token)));
  });
}

export function resolveSelectedPrincipalId(
  members: ReadonlyArray<MemberWithMemberships>,
  preferredPrincipalId: PrincipalId | null,
): PrincipalId | null {
  if (
    preferredPrincipalId !== null &&
    members.some((entry) => entry.principal.id === preferredPrincipalId)
  ) {
    return preferredPrincipalId;
  }
  return members[0]?.principal.id ?? null;
}

export function sortPrincipalMemberships(
  memberships: ReadonlyArray<ProjectMembership>,
  projectTitleById: ReadonlyMap<ProjectId, string>,
): ReadonlyArray<ProjectMembership> {
  return memberships
    .filter((entry) => entry.state !== "removed")
    .toSorted((left, right) => {
      const stateDiff =
        MEMBERSHIP_STATE_SORT_ORDER[left.state] - MEMBERSHIP_STATE_SORT_ORDER[right.state];
      if (stateDiff !== 0) return stateDiff;
      const leftTitle = projectTitleById.get(left.projectId) ?? left.projectId;
      const rightTitle = projectTitleById.get(right.projectId) ?? right.projectId;
      return leftTitle.localeCompare(rightTitle);
    });
}

export function pendingInvitationsForPrincipal(
  invitations: ReadonlyArray<Invitation>,
  principal: Principal,
  nowMs?: number,
): ReadonlyArray<Invitation> {
  const normalizedEmail = principal.email?.trim().toLowerCase() ?? null;

  return invitations
    .filter((invitation) => {
      if (invitation.acceptedAt !== null || invitation.revokedAt !== null) return false;
      if (nowMs !== undefined) {
        const expiresAtMs = Date.parse(invitation.expiresAt);
        if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) return false;
      }
      if (invitation.principalId === principal.id) return true;
      if (
        normalizedEmail !== null &&
        normalizedEmail.length > 0 &&
        invitation.email !== null &&
        invitation.email.trim().toLowerCase() === normalizedEmail
      ) {
        return true;
      }
      return false;
    })
    .toSorted((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

export function assignableProjectsForMember(
  projects: ReadonlyArray<InviteProjectOption>,
  member: MemberWithMemberships,
): ReadonlyArray<InviteProjectOption> {
  const existingProjectIds = new Set(
    member.memberships
      .filter((membership) => membership.state !== "removed")
      .map((membership) => membership.projectId),
  );
  return projects.filter((project) => !existingProjectIds.has(project.id));
}

export function deriveActorManageableProjects(input: {
  readonly session: AuthSessionState | null;
  readonly canWriteAccess: boolean;
  readonly members: ReadonlyArray<MemberWithMemberships>;
  readonly projects: ReadonlyArray<InviteProjectOption>;
}): {
  readonly manageableProjects: ReadonlyArray<InviteProjectOption>;
  readonly canManageAnyProject: boolean;
  readonly grantableRoles: ReadonlyArray<AssignableProjectRole>;
} {
  const isOwner = isSessionOwner(input.session);
  if (isOwner) {
    return {
      manageableProjects: input.projects,
      canManageAnyProject: input.canWriteAccess,
      grantableRoles: input.canWriteAccess ? ASSIGNABLE_PROJECT_ROLES : [],
    };
  }

  if (!input.canWriteAccess) {
    return {
      manageableProjects: [],
      canManageAnyProject: false,
      grantableRoles: [],
    };
  }

  const manageableProjects: Array<InviteProjectOption> = [];
  const grantableSet = new Set<AssignableProjectRole>();
  for (const project of input.projects) {
    const perms = deriveProjectMemberPermissions({
      session: input.session,
      canWriteAccess: input.canWriteAccess,
      projectId: project.id,
      members: input.members,
    });
    if (perms.canManage) {
      manageableProjects.push(project);
      for (const role of perms.grantableRoles) {
        grantableSet.add(role);
      }
    }
  }

  return {
    manageableProjects,
    canManageAnyProject: manageableProjects.length > 0,
    grantableRoles: ASSIGNABLE_PROJECT_ROLES.filter((role) => grantableSet.has(role)),
  };
}
