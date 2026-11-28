import { useAtomValue } from "@effect/atom-react";
import {
  EnvironmentId,
  type Invitation,
  type InvitationId,
  type MemberLoginCodeResult,
  type MemberWithMemberships,
  type Principal,
  type PrincipalId,
  type ProjectId,
  type ProjectMembership,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Link, useSearch } from "@tanstack/react-router";
import {
  KeyRoundIcon,
  Link2Icon,
  PlusIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useSyncAccessRevision } from "../../state/accessRevision";
import { authEnvironment } from "../../state/auth";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentSession, useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatExpiresInLabel } from "../../timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME } from "./itemRows";
import { type InviteProjectOption, MemberInviteDialog } from "./MemberInviteDialog";
import { MemberLoginCodeDialog } from "./MemberLoginCodeDialog";
import {
  CEILING_TEMPLATE_DESCRIPTIONS,
  CEILING_TEMPLATE_LABELS,
  CEILING_TEMPLATES,
  MEMBERSHIP_STATE_LABELS,
  PRINCIPAL_STATUS_LABELS,
  PROJECT_ROLE_LABELS,
  deriveProjectMemberPermissions,
  environmentMembersList,
  formatMembershipErrorMessage,
  inferCeilingTemplate,
  isAssignableProjectRole,
  isCeilingTemplate,
  pendingInvitationsList,
  supportsMembersCapability,
} from "./MembersSettings.logic";
import { MyAccessSection } from "./MyAccessSettings";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useAccessEnvironment } from "./useAccessEnvironment";
import {
  PRINCIPAL_KIND_LABELS,
  assignableProjectsForMember,
  deriveActorManageableProjects,
  deriveUsersPageGate,
  filterUsersList,
  pendingInvitationsForPrincipal,
  principalInitials,
  resolveSelectedPrincipalId,
  sortPrincipalMemberships,
} from "./UsersSettings.logic";

const EMPTY_MEMBERS: ReadonlyArray<MemberWithMemberships> = [];
const EMPTY_INVITATIONS: ReadonlyArray<Invitation> = [];

function statusBadgeVariant(status: Principal["status"] | ProjectMembership["state"]) {
  if (status === "active") return "success" as const;
  if (status === "suspended") return "warning" as const;
  if (status === "invited") return "info" as const;
  return "secondary" as const;
}

interface PendingProjectRemoval {
  readonly principal: Principal;
  readonly membership: ProjectMembership;
  readonly projectTitle: string;
}

type InviteDialogState =
  | { readonly mode: "closed" }
  | { readonly mode: "general"; readonly nonce: number }
  | {
      readonly mode: "member";
      readonly nonce: number;
      readonly member: MemberWithMemberships;
      readonly projects: ReadonlyArray<InviteProjectOption>;
    };

function UsersSettingsContent({
  environmentId,
  initialPrincipalId = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialPrincipalId?: PrincipalId | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowSecond();
  const session = useEnvironmentSessionState(environmentId);
  const environment = useEnvironment(environmentId);
  const allProjects = useProjects();

  const environmentProjects: ReadonlyArray<InviteProjectOption> = allProjects
    .filter((project) => project.environmentId === environmentId)
    .map((project) => ({ id: project.id, label: project.title }));
  const projectTitleById = new Map<ProjectId, string>(
    environmentProjects.map((project) => [project.id, project.label]),
  );

  const membersSupported = supportsMembersCapability(
    environment?.serverConfig?.environment.capabilities,
  );
  const currentMultiUser = environment?.serverConfig?.settings.multiUser;
  const nextMultiUserValue = !(currentMultiUser ?? membersSupported);

  const canUpdateMultiUserSetting = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId, {
      patch: { multiUser: nextMultiUserValue },
    }),
  );
  const canReadMembers = useAtomValue(authEnvironment.listMembers.permissionAtom(environmentId));
  const canUpdateMembers = useAtomValue(authEnvironment.updateMember.permissionAtom(environmentId));
  const canRemoveMembers = useAtomValue(authEnvironment.removeMember.permissionAtom(environmentId));
  const canCreateInvitation = useAtomValue(
    authEnvironment.createInvitation.permissionAtom(environmentId),
  );
  const canListInvitations = useAtomValue(
    authEnvironment.listInvitations.permissionAtom(environmentId),
  );
  const canRevokeInvitation = useAtomValue(
    authEnvironment.revokeInvitation.permissionAtom(environmentId),
  );
  const canIssueLoginCodeCommand = useAtomValue(
    authEnvironment.issueMemberLoginCode.permissionAtom(environmentId),
  );

  const gate = deriveUsersPageGate({
    session: session.data,
    sessionPending: session.isPending,
    sessionHasError: session.hasError,
    canUpdateMultiUserSetting,
    canReadMembers,
    membersSupported,
    settingsMultiUser: currentMultiUser,
  });

  useSyncAccessRevision(environmentId, gate.shouldFetchMembers);

  const membersQuery = useEnvironmentQuery(
    gate.shouldFetchMembers ? authEnvironment.listMembers({ environmentId, input: null }) : null,
    m,
  );
  const rawMembers = membersQuery.data ?? EMPTY_MEMBERS;
  const members = environmentMembersList(rawMembers);

  const manageable = deriveActorManageableProjects({
    session: session.data,
    canWriteAccess: canUpdateMembers,
    members: rawMembers,
    projects: environmentProjects,
  });

  const shouldFetchInvitations =
    (gate.multiUserEnabled || membersSupported) &&
    canListInvitations &&
    (gate.isOwner || manageable.canManageAnyProject);

  const invitationsQuery = useEnvironmentQuery(
    shouldFetchInvitations ? authEnvironment.listInvitations({ environmentId, input: null }) : null,
    m,
  );

  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const updateMember = useAtomCommand(authEnvironment.updateMember, { reportFailure: false });
  const removeMember = useAtomCommand(authEnvironment.removeMember, { reportFailure: false });
  const revokeInvitation = useAtomCommand(authEnvironment.revokeInvitation, {
    reportFailure: false,
  });
  const issueMemberLoginCode = useAtomCommand(authEnvironment.issueMemberLoginCode, {
    reportFailure: false,
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPrincipalId, setSelectedPrincipalId] = useState<PrincipalId | null>(
    initialPrincipalId,
  );
  const [isUpdatingMultiUser, setIsUpdatingMultiUser] = useState(false);
  const [multiUserError, setMultiUserError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [invitationError, setInvitationError] = useState<string | null>(null);
  const [busyPrincipalId, setBusyPrincipalId] = useState<string | null>(null);
  const [busyProjectKey, setBusyProjectKey] = useState<string | null>(null);
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null);
  const [inviteDialog, setInviteDialog] = useState<InviteDialogState>({ mode: "closed" });
  const [pendingPrincipalRemoval, setPendingPrincipalRemoval] =
    useState<MemberWithMemberships | null>(null);
  const [pendingProjectRemoval, setPendingProjectRemoval] = useState<PendingProjectRemoval | null>(
    null,
  );
  const [loginCodeTarget, setLoginCodeTarget] = useState<Principal | null>(null);
  const [loginCodeResult, setLoginCodeResult] = useState<MemberLoginCodeResult | null>(null);
  const [loginCodeLoading, setLoginCodeLoading] = useState(false);
  const [loginCodeError, setLoginCodeError] = useState<string | null>(null);

  const filteredMembers = filterUsersList(members, searchQuery, projectTitleById, m);
  const effectiveSelectedId = resolveSelectedPrincipalId(filteredMembers, selectedPrincipalId);
  const selectedMember =
    filteredMembers.find((entry) => entry.principal.id === effectiveSelectedId) ?? null;

  const rawInvitations = invitationsQuery.data ?? EMPTY_INVITATIONS;
  const allPendingInviteLinks = pendingInvitationsList(rawInvitations, nowMs);
  const selectedPendingInvitations = selectedMember
    ? pendingInvitationsForPrincipal(rawInvitations, selectedMember.principal, nowMs)
    : EMPTY_INVITATIONS;

  const isLoadingMembers =
    gate.shouldFetchMembers && membersQuery.isPending && membersQuery.data === null;
  const isLoadingInvitations =
    shouldFetchInvitations && invitationsQuery.isPending && invitationsQuery.data === null;
  const activeMemberError = mutationError ?? membersQuery.error;
  const activeInvitationError = invitationError ?? invitationsQuery.error;

  const canInviteHeader =
    canCreateInvitation &&
    (gate.isOwner || (manageable.canManageAnyProject && manageable.grantableRoles.length > 0));

  const refreshMembers = () => {
    appAtomRegistry.refresh(authEnvironment.listMembers({ environmentId, input: null }));
  };

  const refreshInvitations = () => {
    appAtomRegistry.refresh(authEnvironment.listInvitations({ environmentId, input: null }));
  };

  const refreshSession = () => {
    appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
  };

  const openGeneralInvite = () => {
    setInviteDialog((current) => ({
      mode: "general",
      nonce: current.mode === "closed" ? 1 : current.nonce + 1,
    }));
  };

  const openAddToProjectInvite = (
    member: MemberWithMemberships,
    projects: ReadonlyArray<InviteProjectOption>,
  ) => {
    setInviteDialog((current) => ({
      mode: "member",
      nonce: current.mode === "closed" ? 1 : current.nonce + 1,
      member,
      projects,
    }));
  };

  const handleInvited = () => {
    refreshMembers();
    if (shouldFetchInvitations) {
      refreshInvitations();
    }
  };

  const handleToggleMultiUser = async (enabled: boolean) => {
    if (!gate.canToggleMultiUser || isUpdatingMultiUser) return;
    setMultiUserError(null);
    setIsUpdatingMultiUser(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { multiUser: enabled } },
    });
    setIsUpdatingMultiUser(false);
    if (result._tag === "Success") {
      refreshSession();
      refreshMembers();
      if (canListInvitations) {
        refreshInvitations();
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMultiUserError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleCeilingChange = async (member: MemberWithMemberships, nextCeiling: string) => {
    if (!gate.isOwner || !canUpdateMembers || !isCeilingTemplate(nextCeiling)) return;
    setMutationError(null);
    setBusyPrincipalId(member.principal.id);
    const result = await updateMember({
      environmentId,
      input: {
        principalId: member.principal.id,
        patch: { ceiling: nextCeiling },
      },
    });
    setBusyPrincipalId(null);
    if (result._tag === "Success") {
      refreshMembers();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMutationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleTogglePrincipalSuspend = async (member: MemberWithMemberships) => {
    if (!gate.isOwner || !canUpdateMembers) return;
    if (member.principal.status !== "active" && member.principal.status !== "suspended") return;
    const nextState = member.principal.status === "suspended" ? "active" : "suspended";
    setMutationError(null);
    setBusyPrincipalId(member.principal.id);
    const result = await updateMember({
      environmentId,
      input: {
        principalId: member.principal.id,
        patch: { state: nextState },
      },
    });
    setBusyPrincipalId(null);
    if (result._tag === "Success") {
      refreshMembers();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMutationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleConfirmRemovePrincipal = async () => {
    if (!pendingPrincipalRemoval || !gate.isOwner || !canRemoveMembers) return;
    const target = pendingPrincipalRemoval;
    setMutationError(null);
    setBusyPrincipalId(target.principal.id);
    const result = await removeMember({
      environmentId,
      input: { principalId: target.principal.id },
    });
    setBusyPrincipalId(null);
    setPendingPrincipalRemoval(null);
    if (result._tag === "Success") {
      refreshMembers();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMutationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleProjectRoleChange = async (
    principal: Principal,
    membership: ProjectMembership,
    nextRole: string,
  ) => {
    if (!isAssignableProjectRole(nextRole) || nextRole === membership.role) return;
    const key = `${principal.id}:${membership.projectId}`;
    setMutationError(null);
    setBusyProjectKey(key);
    const result = await updateMember({
      environmentId,
      input: {
        principalId: principal.id,
        patch: { projectId: membership.projectId, role: nextRole },
      },
    });
    setBusyProjectKey(null);
    if (result._tag === "Success") {
      refreshMembers();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMutationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleConfirmRemoveFromProject = async () => {
    if (!pendingProjectRemoval) return;
    const target = pendingProjectRemoval;
    const key = `${target.principal.id}:${target.membership.projectId}`;
    setMutationError(null);
    setBusyProjectKey(key);
    const result = await removeMember({
      environmentId,
      input: {
        principalId: target.principal.id,
        projectId: target.membership.projectId,
      },
    });
    setBusyProjectKey(null);
    setPendingProjectRemoval(null);
    if (result._tag === "Success") {
      refreshMembers();
      if (result.value.promotedOwner) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("Owner promoted to project admin"),
            description: gt(
              "The last project admin was removed, so the environment owner now manages this project.",
            ),
          }),
        );
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMutationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleIssueLoginCode = async (principal: Principal) => {
    setLoginCodeTarget(principal);
    setLoginCodeResult(null);
    setLoginCodeError(null);
    setLoginCodeLoading(true);
    const result = await issueMemberLoginCode({
      environmentId,
      input: { principalId: principal.id },
    });
    setLoginCodeLoading(false);
    if (result._tag === "Success") {
      setLoginCodeResult(result.value);
      if (shouldFetchInvitations) {
        refreshInvitations();
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setLoginCodeError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  const handleRevokeInvitation = async (id: InvitationId) => {
    if (!canRevokeInvitation || busyInvitationId !== null) return;
    setInvitationError(null);
    setBusyInvitationId(id);
    const result = await revokeInvitation({
      environmentId,
      input: { id },
    });
    setBusyInvitationId(null);
    if (result._tag === "Success") {
      refreshInvitations();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setInvitationError(formatMembershipErrorMessage(error, resolveMessage));
    }
  };

  if (gate.mode === "loading-session") {
    return (
      <SettingsSection id="users" title={gt("Users")}>
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-muted-foreground">
            <T>Loading users…</T>
          </p>
        </div>
      </SettingsSection>
    );
  }

  if (gate.mode === "session-error") {
    return (
      <SettingsSection id="users" title={gt("Users")}>
        <div className={ITEM_ROW_CLASSNAME}>
          <Alert variant="error">
            <AlertDescription>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <T>Could not load your session for this environment.</T>
                </span>
                <Button size="xs" variant="outline" type="button" onClick={refreshSession}>
                  <T>Try again</T>
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      </SettingsSection>
    );
  }

  if (gate.mode === "unauthenticated") {
    return (
      <SettingsSection id="users" title={gt("Users")}>
        <SettingsRow
          title={gt("Not signed in")}
          description={gt("Sign in to this environment to view users and permissions.")}
          control={
            <Button size="sm" variant="outline" render={<Link to="/login" />}>
              <T>Sign in</T>
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  const renderDetailPanel = () => {
    if (isLoadingMembers) {
      return (
        <div className="flex min-h-56 items-center justify-center p-6">
          <p className="text-xs text-muted-foreground">
            <T>Loading users…</T>
          </p>
        </div>
      );
    }

    if (selectedMember === null) {
      return (
        <div className="flex min-h-56 flex-col items-center justify-center gap-2 p-6 text-center">
          <UsersIcon aria-hidden className="size-6 text-muted-foreground/60" />
          <p className="text-sm font-medium text-foreground">
            {searchQuery.trim().length > 0 ? (
              <T>No matching users</T>
            ) : (
              <T>Select a user to inspect access</T>
            )}
          </p>
          <p className="max-w-xs text-xs text-muted-foreground">
            {searchQuery.trim().length > 0 ? (
              <T>Try a different name, role, or project filter.</T>
            ) : (
              <T>Create an invite link to add your first teammate to this environment.</T>
            )}
          </p>
        </div>
      );
    }

    const principal = selectedMember.principal;
    const isOwnerPrincipal = principal.kind === "owner";
    const isSelf = session.data?.principal?.id === principal.id;
    const isBusyPrincipal = busyPrincipalId === principal.id;
    const ceilingTemplate = inferCeilingTemplate(principal.ceiling);
    const isSuspended = principal.status === "suspended";
    const canToggleSuspend =
      gate.isOwner &&
      canUpdateMembers &&
      !isOwnerPrincipal &&
      (principal.status === "active" || isSuspended);
    const canRemovePrincipal = gate.isOwner && canRemoveMembers && !isOwnerPrincipal;
    const canIssueCode =
      canIssueLoginCodeCommand &&
      principal.status === "active" &&
      (gate.isOwner || isSelf) &&
      (gate.multiUserEnabled || membersSupported);

    const memberships = sortPrincipalMemberships(selectedMember.memberships, projectTitleById);
    const addableProjects = assignableProjectsForMember(
      manageable.manageableProjects,
      selectedMember,
    );
    const canAddToProject =
      !isOwnerPrincipal &&
      canCreateInvitation &&
      manageable.grantableRoles.length > 0 &&
      manageable.manageableProjects.length > 0;

    const rowPermissions = memberships.map((membership) => {
      const perms = deriveProjectMemberPermissions({
        session: session.data,
        canWriteAccess: canUpdateMembers,
        projectId: membership.projectId,
        members: rawMembers,
      });
      const canManageRow = perms.canManageMember({ principal, membership });
      return { membership, perms, canManageRow };
    });
    const showActionsColumn = rowPermissions.some((item) => item.canManageRow && canRemoveMembers);

    return (
      <div className="min-w-0 space-y-5 p-4 sm:p-5">
        <div className="flex flex-col gap-4 border-b border-border/50 pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div
              aria-hidden="true"
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-full text-xs font-semibold tracking-wide",
                isOwnerPrincipal
                  ? "bg-primary/15 text-primary"
                  : "bg-secondary text-secondary-foreground",
              )}
            >
              {principalInitials(principal.displayName)}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="truncate text-base font-semibold text-foreground">
                  {principal.displayName}
                </h3>
                {isOwnerPrincipal ? (
                  <Badge variant="default" size="sm">
                    {m(PROJECT_ROLE_LABELS.owner)}
                  </Badge>
                ) : principal.kind !== "member" ? (
                  <Badge variant="outline" size="sm">
                    {m(PRINCIPAL_KIND_LABELS[principal.kind])}
                  </Badge>
                ) : null}
                {isSelf ? (
                  <Badge variant="outline" size="sm">
                    <T>You</T>
                  </Badge>
                ) : null}
                <Badge variant={statusBadgeVariant(principal.status)} size="sm">
                  {m(PRINCIPAL_STATUS_LABELS[principal.status])}
                </Badge>
              </div>
              {principal.email ? (
                <p className="truncate text-xs text-muted-foreground">{principal.email}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                {isOwnerPrincipal ? (
                  <span>
                    <T>Unrestricted environment owner</T>
                  </span>
                ) : gate.isOwner && canUpdateMembers ? (
                  <div className="flex items-center gap-2">
                    <span>
                      <T>Ceiling</T>
                    </span>
                    <Select
                      value={ceilingTemplate ?? ""}
                      onValueChange={(value) => {
                        if (typeof value === "string") {
                          void handleCeilingChange(selectedMember, value);
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={gt("Ceiling template for {name}", {
                          name: principal.displayName,
                        })}
                        disabled={isBusyPrincipal}
                      >
                        <SelectValue>
                          {ceilingTemplate
                            ? m(CEILING_TEMPLATE_LABELS[ceilingTemplate])
                            : gt("Custom ceiling")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        {CEILING_TEMPLATES.map((template) => (
                          <SelectItem hideIndicator key={template} value={template}>
                            <span>
                              <span className="block font-medium">
                                {m(CEILING_TEMPLATE_LABELS[template])}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {m(CEILING_TEMPLATE_DESCRIPTIONS[template])}
                              </span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : (
                  <span>
                    {gt("Ceiling: {template}", {
                      template: ceilingTemplate
                        ? m(CEILING_TEMPLATE_LABELS[ceilingTemplate])
                        : gt("Custom ceiling"),
                    })}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
            {canIssueCode ? (
              <Button
                size="xs"
                variant="outline"
                type="button"
                disabled={isBusyPrincipal}
                onClick={() => void handleIssueLoginCode(principal)}
              >
                <KeyRoundIcon />
                <T>Login code</T>
              </Button>
            ) : null}
            {canToggleSuspend ? (
              <Button
                size="xs"
                variant="outline"
                type="button"
                disabled={isBusyPrincipal}
                onClick={() => void handleTogglePrincipalSuspend(selectedMember)}
              >
                {isSuspended
                  ? gt("Reactivate")
                  : gt("Suspend", { $context: "verb, suspends a member" })}
              </Button>
            ) : null}
            {canRemovePrincipal ? (
              <Button
                size="xs"
                variant="destructive-outline"
                type="button"
                disabled={isBusyPrincipal}
                aria-label={gt("Remove {name}", { name: principal.displayName })}
                onClick={() => setPendingPrincipalRemoval(selectedMember)}
              >
                <Trash2Icon />
                {gt("Remove", { $context: "verb, removes a member from the environment" })}
              </Button>
            ) : null}
          </div>
        </div>

        {activeMemberError ? (
          <Alert variant="error">
            <AlertDescription>{activeMemberError}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-medium text-foreground">
                <T>Project access</T>
              </h4>
              {!isOwnerPrincipal ? (
                <Badge variant="secondary" size="sm">
                  {memberships.length}
                </Badge>
              ) : null}
            </div>
            {canAddToProject ? (
              addableProjects.length > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  type="button"
                  disabled={isBusyPrincipal}
                  onClick={() => openAddToProjectInvite(selectedMember, addableProjects)}
                >
                  <PlusIcon />
                  <T>Add to project</T>
                </Button>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex">
                        <Button size="xs" variant="outline" type="button" disabled>
                          <PlusIcon />
                          <T>Add to project</T>
                        </Button>
                      </span>
                    }
                  />
                  <TooltipPopup side="top">
                    <T>Already belongs to every available project.</T>
                  </TooltipPopup>
                </Tooltip>
              )
            ) : null}
          </div>

          {isOwnerPrincipal ? (
            <Alert variant="info">
              <ShieldCheckIcon aria-hidden />
              <AlertDescription>
                <T>
                  The environment owner bypasses project membership checks and has full access to
                  all projects and settings.
                </T>
              </AlertDescription>
            </Alert>
          ) : memberships.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
              <T>No project memberships yet.</T>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border/60">
              <Table aria-label={gt("Project access for {name}", { name: principal.displayName })}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      <T>Project</T>
                    </TableHead>
                    <TableHead scope="col">
                      <T>Role</T>
                    </TableHead>
                    <TableHead scope="col">
                      <T>Expires</T>
                    </TableHead>
                    {showActionsColumn ? (
                      <TableHead scope="col" className="text-right">
                        <span className="sr-only">
                          <T>Actions</T>
                        </span>
                      </TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rowPermissions.map(({ membership, perms, canManageRow }) => {
                    const projectTitle =
                      projectTitleById.get(membership.projectId) ?? membership.projectId;
                    const rowBusy =
                      isBusyPrincipal ||
                      busyProjectKey === `${principal.id}:${membership.projectId}`;
                    const roleChoices = perms.grantableRoles.includes(
                      membership.role as (typeof perms.grantableRoles)[number],
                    )
                      ? perms.grantableRoles
                      : ([membership.role, ...perms.grantableRoles] as const);

                    return (
                      <TableRow key={membership.projectId}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{projectTitle}</span>
                            {membership.state !== "active" ? (
                              <Badge variant={statusBadgeVariant(membership.state)} size="sm">
                                {m(MEMBERSHIP_STATE_LABELS[membership.state])}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          {canManageRow ? (
                            <Select
                              value={membership.role}
                              onValueChange={(value) => {
                                if (typeof value === "string") {
                                  void handleProjectRoleChange(principal, membership, value);
                                }
                              }}
                            >
                              <SelectTrigger
                                size="sm"
                                aria-label={gt("Role for {name} in {project}", {
                                  name: principal.displayName,
                                  project: projectTitle,
                                })}
                                disabled={rowBusy}
                              >
                                <SelectValue>{m(PROJECT_ROLE_LABELS[membership.role])}</SelectValue>
                              </SelectTrigger>
                              <SelectPopup align="start" alignItemWithTrigger={false}>
                                {roleChoices.map((role) => (
                                  <SelectItem hideIndicator key={role} value={role}>
                                    {m(PROJECT_ROLE_LABELS[role])}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                          ) : (
                            <Badge variant="secondary" size="sm">
                              {m(PROJECT_ROLE_LABELS[membership.role])}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          {membership.expiresAt ? (
                            <Tooltip>
                              <TooltipTrigger render={<span className="text-muted-foreground" />}>
                                {formatExpiresInLabel(membership.expiresAt, nowMs, m)}
                              </TooltipTrigger>
                              <TooltipPopup side="top">
                                {formatAccessTimestamp(membership.expiresAt)}
                              </TooltipPopup>
                            </Tooltip>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        {showActionsColumn ? (
                          <TableCell className="text-right">
                            {canManageRow && canRemoveMembers ? (
                              <Button
                                size="xs"
                                variant="destructive-outline"
                                type="button"
                                disabled={rowBusy}
                                aria-label={gt("Remove {name} from {project}", {
                                  name: principal.displayName,
                                  project: projectTitle,
                                })}
                                onClick={() =>
                                  setPendingProjectRemoval({
                                    principal,
                                    membership,
                                    projectTitle,
                                  })
                                }
                              >
                                <Trash2Icon />
                                {gt("Remove", { $context: "verb, removes a project member" })}
                              </Button>
                            ) : null}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {shouldFetchInvitations ? (
          <div className="space-y-2.5 border-t border-border/50 pt-4">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-medium text-foreground">
                <T>Pending invitations</T>
              </h4>
              {selectedPendingInvitations.length > 0 ? (
                <Badge variant="secondary" size="sm">
                  {selectedPendingInvitations.length}
                </Badge>
              ) : null}
            </div>
            {selectedPendingInvitations.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No pending invitations or active login codes for this user.</T>
              </p>
            ) : (
              <div className="divide-y divide-border/50 rounded-lg border border-border/60">
                {selectedPendingInvitations.map((invitation) => {
                  const isLoginCode = invitation.principalId === principal.id;
                  const projectLabel =
                    invitation.projectId !== null
                      ? (projectTitleById.get(invitation.projectId) ?? invitation.projectId)
                      : gt("Environment-wide");
                  const isBusy = busyInvitationId === invitation.id;
                  return (
                    <div
                      key={invitation.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isLoginCode ? (
                            <Badge variant="outline" size="sm">
                              <KeyRoundIcon aria-hidden />
                              <T>Login code</T>
                            </Badge>
                          ) : (
                            <>
                              <span className="truncate text-xs font-medium text-foreground">
                                {projectLabel}
                              </span>
                              <Badge variant="secondary" size="sm">
                                {m(PROJECT_ROLE_LABELS[invitation.role])}
                              </Badge>
                            </>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          <Tooltip>
                            <TooltipTrigger render={<span />}>
                              {formatExpiresInLabel(invitation.expiresAt, nowMs, m)}
                            </TooltipTrigger>
                            <TooltipPopup side="top">
                              {formatAccessTimestamp(invitation.expiresAt)}
                            </TooltipPopup>
                          </Tooltip>
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        type="button"
                        disabled={!canRevokeInvitation || isBusy}
                        aria-label={
                          isLoginCode
                            ? gt("Revoke login code for {name}", { name: principal.displayName })
                            : gt("Revoke invitation for {project}", { project: projectLabel })
                        }
                        onClick={() => void handleRevokeInvitation(invitation.id)}
                      >
                        {isBusy ? gt("Revoking…") : gt("Revoke")}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <div id="users" className="flex flex-wrap items-start justify-between gap-4 px-1">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
              <UsersIcon aria-hidden className="size-4.5 text-muted-foreground" />
              {gate.isOwner ? <T>Users</T> : <T>My access</T>}
            </h2>
            {gate.showUsersWorkspace && members.length > 0 ? (
              <Badge variant="secondary" size="sm">
                {members.length}
              </Badge>
            ) : null}
            {gate.isOwner && !gate.multiUserEnabled ? (
              <Badge variant="secondary" size="sm">
                {gt("Disabled", { $context: "multi-user auth mode status" })}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {gate.isOwner ? (
              <T>See every user, manage per-project roles and ceilings, and review invite links.</T>
            ) : (
              <T>Review your project access, capabilities, and team roles.</T>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canInviteHeader ? (
            <Button size="sm" variant="default" type="button" onClick={openGeneralInvite}>
              <Link2Icon />
              <T>Invite by link</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/settings/roles" search={{ machine: environmentId }} />}
          >
            <ShieldCheckIcon />
            <T>Roles &amp; permissions</T>
          </Button>
        </div>
      </div>

      {gate.showMultiUserExplainer ? (
        <section id="multi-user-mode" tabIndex={-1}>
          <SettingsGroup divided={false} className="p-4 sm:p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    <T>Multi-user mode is off</T>
                  </h3>
                  <Badge variant="secondary" size="sm">
                    {gt("Disabled", { $context: "multi-user auth mode status" })}
                  </Badge>
                </div>
                <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
                  <T>
                    Enable multi-user mode to invite teammates with one-time links, assign
                    per-project roles, set permission ceilings, and issue sign-in codes.
                  </T>
                </p>
                <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                  <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
                  <span>
                    <T>
                      Host access (L0): members with terminal or agent access run under this
                      host&apos;s OS user.
                    </T>
                  </span>
                </p>
              </div>
              <Button
                size="sm"
                variant="default"
                type="button"
                disabled={!gate.canToggleMultiUser || isUpdatingMultiUser}
                onClick={() => void handleToggleMultiUser(true)}
              >
                {isUpdatingMultiUser ? gt("Enabling…") : gt("Enable multi-user")}
              </Button>
            </div>
            {multiUserError ? (
              <div className="pt-3">
                <Alert variant="error">
                  <AlertDescription>{multiUserError}</AlertDescription>
                </Alert>
              </div>
            ) : null}
          </SettingsGroup>
        </section>
      ) : null}

      {gate.showMyAccess ? <MyAccessSection environmentId={environmentId} embedded /> : null}

      {gate.showUsersWorkspace ? (
        <section id="environment-members" tabIndex={-1} className="space-y-2.5">
          {!gate.isOwner ? (
            <div className="flex items-center gap-2 px-3 sm:px-4">
              <h3 className="text-base font-semibold text-foreground">
                <T>Users</T>
              </h3>
              <Badge variant="secondary" size="sm">
                {members.length}
              </Badge>
            </div>
          ) : null}
          <SettingsGroup divided={false} className="overflow-hidden">
            <div className="grid grid-cols-1 divide-y divide-border/50 lg:grid-cols-[18rem_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
              <div className="flex min-w-0 flex-col">
                <div className="border-b border-border/50 p-2.5">
                  <InputGroup>
                    <InputGroupAddon align="inline-start">
                      <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    </InputGroupAddon>
                    <InputGroupInput
                      size="sm"
                      type="text"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.currentTarget.value)}
                      placeholder={gt("Search users…")}
                      aria-label={gt("Search users")}
                    />
                    {searchQuery.length > 0 ? (
                      <InputGroupAddon align="inline-end">
                        <Button
                          size="icon-micro"
                          variant="ghost-muted"
                          type="button"
                          aria-label={gt("Clear user search")}
                          onClick={() => setSearchQuery("")}
                        >
                          <XIcon className="size-3" />
                        </Button>
                      </InputGroupAddon>
                    ) : null}
                  </InputGroup>
                </div>

                {isLoadingMembers ? (
                  <div className="p-4">
                    <p className="text-xs text-muted-foreground">
                      <T>Loading users…</T>
                    </p>
                  </div>
                ) : filteredMembers.length === 0 ? (
                  <div className="space-y-2 p-4 text-center">
                    <p className="text-xs text-muted-foreground">
                      {searchQuery.trim().length > 0 ? (
                        <T>No users match your search.</T>
                      ) : (
                        <T>No users yet.</T>
                      )}
                    </p>
                    {searchQuery.trim().length > 0 ? (
                      <Button
                        size="xs"
                        variant="outline"
                        type="button"
                        onClick={() => setSearchQuery("")}
                      >
                        <T>Clear search</T>
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <ul
                    aria-label={gt("Users list")}
                    className="max-h-[34rem] divide-y divide-border/40 overflow-y-auto"
                  >
                    {filteredMembers.map((member) => {
                      const principal = member.principal;
                      const isOwnerPrincipal = principal.kind === "owner";
                      const isSelf = session.data?.principal?.id === principal.id;
                      const isSelected = principal.id === effectiveSelectedId;
                      const ceilingTemplate = inferCeilingTemplate(principal.ceiling);
                      const activeProjectCount = member.memberships.filter(
                        (entry) => entry.state !== "removed",
                      ).length;

                      return (
                        <li key={principal.id}>
                          <button
                            type="button"
                            aria-current={isSelected ? "true" : undefined}
                            onClick={() => {
                              setSelectedPrincipalId(principal.id);
                              setMutationError(null);
                            }}
                            className={cn(
                              "flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                              isSelected ? "bg-accent/70 text-foreground" : "hover:bg-muted/40",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-2xs font-semibold",
                                isOwnerPrincipal
                                  ? "bg-primary/15 text-primary"
                                  : "bg-secondary text-secondary-foreground",
                              )}
                            >
                              {principalInitials(principal.displayName)}
                            </span>
                            <span className="min-w-0 flex-1 space-y-1">
                              <span className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {principal.displayName}
                                </span>
                                {isSelf ? (
                                  <Badge variant="outline" size="sm">
                                    <T>You</T>
                                  </Badge>
                                ) : null}
                              </span>
                              <span className="flex flex-wrap items-center gap-1">
                                {isOwnerPrincipal ? (
                                  <Badge variant="default" size="sm">
                                    {m(PROJECT_ROLE_LABELS.owner)}
                                  </Badge>
                                ) : principal.kind !== "member" ? (
                                  <Badge variant="outline" size="sm">
                                    {m(PRINCIPAL_KIND_LABELS[principal.kind])}
                                  </Badge>
                                ) : null}
                                <Badge variant={statusBadgeVariant(principal.status)} size="sm">
                                  {m(PRINCIPAL_STATUS_LABELS[principal.status])}
                                </Badge>
                              </span>
                              <span className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                                <span className="truncate">
                                  {isOwnerPrincipal
                                    ? gt("Full access")
                                    : ceilingTemplate
                                      ? m(CEILING_TEMPLATE_LABELS[ceilingTemplate])
                                      : gt("Custom ceiling")}
                                </span>
                                <span className="shrink-0 tabular-nums">
                                  {isOwnerPrincipal
                                    ? gt("All projects")
                                    : gt(
                                        "{count, plural, =0 {No projects} one {{count} project} other {{count} projects}}",
                                        { count: activeProjectCount },
                                      )}
                                </span>
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="min-w-0">{renderDetailPanel()}</div>
            </div>
          </SettingsGroup>
        </section>
      ) : null}

      {shouldFetchInvitations ? (
        <SettingsSection
          id="invite-links"
          title={gt("Invite links")}
          icon={<Link2Icon aria-hidden className="size-4 text-muted-foreground" />}
          titleAction={
            allPendingInviteLinks.length > 0 ? (
              <Badge variant="secondary" size="sm">
                {allPendingInviteLinks.length}
              </Badge>
            ) : undefined
          }
          headerAction={
            canInviteHeader ? (
              <Button size="xs" variant="outline" type="button" onClick={openGeneralInvite}>
                <PlusIcon />
                <T>Create invite link</T>
              </Button>
            ) : undefined
          }
        >
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-muted-foreground">
              <T>
                Active one-time invitation links across all projects. Opening a link while signed in
                adds that project to the user&apos;s account.
              </T>
            </p>
          </div>

          {activeInvitationError ? (
            <div className="px-3 py-2 sm:px-4">
              <Alert variant="error">
                <AlertDescription>{activeInvitationError}</AlertDescription>
              </Alert>
            </div>
          ) : null}

          {isLoadingInvitations ? (
            <div className={ITEM_ROW_CLASSNAME}>
              <p className="text-xs text-muted-foreground">
                <T>Loading pending invitations…</T>
              </p>
            </div>
          ) : allPendingInviteLinks.length === 0 ? (
            <div className={ITEM_ROW_CLASSNAME}>
              <p className="text-xs text-muted-foreground">
                <T>No pending invite links.</T>
              </p>
            </div>
          ) : (
            <div className="px-1 py-1 sm:px-2">
              <Table aria-label={gt("Pending invite links")}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      <T>Project</T>
                    </TableHead>
                    <TableHead scope="col">
                      <T>Role</T>
                    </TableHead>
                    <TableHead scope="col">
                      <T>Expires</T>
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      <span className="sr-only">
                        <T>Actions</T>
                      </span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {allPendingInviteLinks.map((invitation) => {
                    const projectLabel =
                      invitation.projectId !== null
                        ? (projectTitleById.get(invitation.projectId) ?? invitation.projectId)
                        : gt("Environment-wide");
                    const isBusy = busyInvitationId === invitation.id;
                    return (
                      <TableRow key={invitation.id}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{projectLabel}</span>
                            {invitation.kind === "client" ? (
                              <Badge variant="outline" size="sm">
                                {m(CEILING_TEMPLATE_LABELS[invitation.kind])}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" size="sm">
                            {m(PROJECT_ROLE_LABELS[invitation.role])}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Tooltip>
                            <TooltipTrigger render={<span className="text-muted-foreground" />}>
                              {formatExpiresInLabel(invitation.expiresAt, nowMs, m)}
                            </TooltipTrigger>
                            <TooltipPopup side="top">
                              {formatAccessTimestamp(invitation.expiresAt)}
                            </TooltipPopup>
                          </Tooltip>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="xs"
                            variant="destructive-outline"
                            type="button"
                            disabled={!canRevokeInvitation || isBusy}
                            aria-label={gt("Revoke invitation for {project}", {
                              project: projectLabel,
                            })}
                            onClick={() => void handleRevokeInvitation(invitation.id)}
                          >
                            {isBusy ? gt("Revoking…") : gt("Revoke")}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </SettingsSection>
      ) : null}

      {gate.isOwner && gate.multiUserEnabled ? (
        <SettingsSection
          id="multi-user-mode"
          title={gt("Multi-user mode")}
          titleAction={
            <Badge variant="warning" size="sm">
              <ShieldAlertIcon aria-hidden />
              <T>Host access</T>
            </Badge>
          }
        >
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <T>Multi-user mode</T>
                <Badge variant="success" size="sm">
                  {gt("Enabled", { $context: "multi-user auth mode status" })}
                </Badge>
              </span>
            }
            description={gt(
              "Let invited members sign in with one-time codes and scoped project roles. Only the environment owner can change this setting.",
            )}
            control={
              <Switch
                checked={gate.multiUserEnabled}
                disabled={!gate.canToggleMultiUser || isUpdatingMultiUser}
                onCheckedChange={(checked) => void handleToggleMultiUser(checked)}
                aria-label={gt("Multi-user mode")}
              />
            }
          />
          {multiUserError ? (
            <div className="px-3 py-2 sm:px-4">
              <Alert variant="error">
                <AlertDescription>{multiUserError}</AlertDescription>
              </Alert>
            </div>
          ) : null}
          <div className="px-3 py-2.5 sm:px-4">
            <Alert variant="warning">
              <ShieldAlertIcon aria-hidden />
              <AlertDescription>
                <T>
                  Host access (L0): projects are filtered logically inside T3 Code, but members with
                  terminal or agent access run under this host&apos;s OS user and share the host
                  boundary.
                </T>
              </AlertDescription>
            </Alert>
          </div>
        </SettingsSection>
      ) : null}

      <MemberInviteDialog
        key={
          inviteDialog.mode === "closed" ? "closed" : `${inviteDialog.mode}:${inviteDialog.nonce}`
        }
        environmentId={environmentId}
        open={inviteDialog.mode !== "closed"}
        onOpenChange={(open) => {
          if (!open) setInviteDialog({ mode: "closed" });
        }}
        isOwner={gate.isOwner}
        grantableRoles={manageable.grantableRoles}
        projects={
          inviteDialog.mode === "member" ? inviteDialog.projects : manageable.manageableProjects
        }
        targetMemberName={
          inviteDialog.mode === "member" ? inviteDialog.member.principal.displayName : null
        }
        onInvited={handleInvited}
      />

      <MemberLoginCodeDialog
        open={loginCodeTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLoginCodeTarget(null);
            setLoginCodeResult(null);
            setLoginCodeError(null);
          }
        }}
        memberName={loginCodeTarget?.displayName ?? ""}
        loginCode={loginCodeResult}
        isLoading={loginCodeLoading}
        errorMessage={loginCodeError}
      />

      <AlertDialog
        open={pendingPrincipalRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingPrincipalRemoval(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingPrincipalRemoval
                ? gt("Remove {name} from this environment?", {
                    name: pendingPrincipalRemoval.principal.displayName,
                  })
                : gt("Remove member?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the member from every project and immediately revokes all of their
                sessions and tokens. Their authored threads remain in history.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              type="button"
              disabled={pendingPrincipalRemoval === null || busyPrincipalId !== null}
              onClick={() => void handleConfirmRemovePrincipal()}
            >
              {gt("Remove", { $context: "verb, confirms removing a member" })}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <AlertDialog
        open={pendingProjectRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingProjectRemoval(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingProjectRemoval
                ? gt("Remove {name} from {project}?", {
                    name: pendingProjectRemoval.principal.displayName,
                    project: pendingProjectRemoval.projectTitle,
                  })
                : gt("Remove member?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This member will immediately lose access to this project and its threads. Their
                authored threads remain in history.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              type="button"
              disabled={pendingProjectRemoval === null || busyProjectKey !== null}
              onClick={() => void handleConfirmRemoveFromProject()}
            >
              {gt("Remove", { $context: "verb, confirms removing a project member" })}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

export function UsersSettingsPage({
  initialPrincipalId = null,
}: {
  readonly initialPrincipalId?: PrincipalId | null;
}) {
  const gt = useGT();
  const linkedEnvironmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : null,
  });
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState(linkedEnvironmentId);
  const { candidates, environment } = useAccessEnvironment(selectedEnvironmentId);
  const environmentId = environment?.environmentId ?? null;

  return (
    <SettingsPageContainer width="expanded">
      {candidates.length > 1 && environmentId !== null ? (
        <div className="flex min-w-0 items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
          <span className="shrink-0">
            <T>Showing users for</T>
          </span>
          <Select
            value={environmentId}
            onValueChange={(next) => {
              if (next !== null) setSelectedEnvironmentId(next);
            }}
          >
            <SelectTrigger size="sm" className="w-auto max-w-72" aria-label={gt("Environment")}>
              <SelectValue>
                {(value: EnvironmentId) => {
                  const candidate = candidates.find((item) => item.environmentId === value);
                  return candidate ? settingsScopeEnvironmentLabel(candidate, candidates) : null;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {candidates.map((candidate) => (
                <SelectItem
                  hideIndicator
                  key={candidate.environmentId}
                  value={candidate.environmentId}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={resolveEnvironmentMachineKind(candidate.serverConfig)}
                      className="size-3.5 shrink-0"
                    />
                    <span className="min-w-0 truncate">
                      {settingsScopeEnvironmentLabel(candidate, candidates)}
                    </span>
                    {candidate.connection.phase !== "connected" ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        <T>Offline</T>
                      </span>
                    ) : null}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}

      {environmentId === null ? (
        <SettingsSection id="users" title={gt("Users")}>
          <SettingsRow
            title={gt("No environment selected")}
            description={gt("Connect an environment to view users and project access.")}
          />
        </SettingsSection>
      ) : (
        <UsersSettingsContent
          key={`${environmentId}:${initialPrincipalId ?? ""}`}
          environmentId={environmentId}
          initialPrincipalId={initialPrincipalId}
        />
      )}
    </SettingsPageContainer>
  );
}
