import { RegistryContext } from "@effect/atom-react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  InvitationId,
  PrincipalId,
  ProjectId,
  ceilingScopes,
  type AuthAccessStreamEvent,
  type AuthSessionState,
  type Invitation,
  type InvitationCreateInput,
  type InvitationCreateResult,
  type InvitationRevokeResult,
  type MemberLoginCodeResult,
  type MemberRemoveResult,
  type MemberWithMemberships,
  type Principal,
  type ProjectMembership,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "~/index.css";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type MembersResult = AsyncResult.AsyncResult<ReadonlyArray<MemberWithMemberships>, Error>;
type InvitationsResult = AsyncResult.AsyncResult<ReadonlyArray<Invitation>, Error>;
type AccessChangesResult = AsyncResult.AsyncResult<AuthAccessStreamEvent, Error>;

const envId = EnvironmentId.make("env-1");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const projectC = ProjectId.make("project-c");

const state = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  sessionAtom: null as Atom.Writable<SessionResult> | null,
  membersAtom: null as Atom.Writable<MembersResult> | null,
  invitationsAtom: null as Atom.Writable<InvitationsResult> | null,
  accessChangesAtom: null as Atom.Writable<AccessChangesResult> | null,
  canReadMembersAtom: null as Atom.Writable<boolean> | null,
  canWriteMembersAtom: null as Atom.Writable<boolean> | null,
  canUpdateSettingsAtom: null as Atom.Writable<boolean> | null,
  canIssueLoginCodeAtom: null as Atom.Writable<boolean> | null,
  multiUserSetting: true,
  membersCapability: true,
  projects: [] as Array<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly title: string;
  }>,
  updateMember:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { principalId: PrincipalId; patch: Record<string, unknown> };
      }) => Promise<AsyncResult.Success<MemberWithMemberships> | AsyncResult.Failure<never, Error>>
    >(),
  removeMember:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { principalId: PrincipalId; projectId?: ProjectId };
      }) => Promise<AsyncResult.Success<MemberRemoveResult> | AsyncResult.Failure<never, Error>>
    >(),
  createInvitation:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: InvitationCreateInput;
      }) => Promise<AsyncResult.Success<InvitationCreateResult> | AsyncResult.Failure<never, Error>>
    >(),
  revokeInvitation:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { id: InvitationId };
      }) => Promise<AsyncResult.Success<InvitationRevokeResult> | AsyncResult.Failure<never, Error>>
    >(),
  issueMemberLoginCode:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { principalId: PrincipalId };
      }) => Promise<AsyncResult.Success<MemberLoginCodeResult> | AsyncResult.Failure<never, Error>>
    >(),
  updateSettings:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { patch: { multiUser?: boolean } };
      }) => Promise<AsyncResult.Success<unknown> | AsyncResult.Failure<never, Error>>
    >(),
  toast: vi.fn(),
}));

vi.mock(import("../../state/session"), async (original) => {
  const actual = await original();
  const { useAtomValue: readAtomValue } = await import("@effect/atom-react");
  const OptionModule = await import("effect/Option");
  const { AsyncResult: AsyncResultModule } = await import("effect/reactivity");
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => state.sessionAtom!) as never,
    },
    useEnvironmentSessionState: (() => {
      const result = readAtomValue(state.sessionAtom!);
      return {
        data: AsyncResultModule.getOrElse(result, () => null),
        hasError: result._tag === "Failure",
        isPending: result.waiting,
      };
    }) as never,
    usePreparedConnection: (() =>
      OptionModule.some({
        environmentId: state.environmentId!,
        httpBaseUrl: "https://hub.example.com",
        label: "Work Hub",
      })) as never,
  };
});

vi.mock(import("../../state/auth"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    authEnvironment: {
      ...actual.authEnvironment,
      accessChanges: () => state.accessChangesAtom!,
      listMembers: Object.assign(() => state.membersAtom!, {
        permissionAtom: () => state.canReadMembersAtom!,
      }),
      listInvitations: Object.assign(() => state.invitationsAtom!, {
        permissionAtom: () => state.canWriteMembersAtom!,
      }),
      updateMember: {
        ...actual.authEnvironment.updateMember,
        label: "updateMember",
        permissionAtom: () => state.canWriteMembersAtom!,
      },
      removeMember: {
        ...actual.authEnvironment.removeMember,
        label: "removeMember",
        permissionAtom: () => state.canWriteMembersAtom!,
      },
      createInvitation: {
        ...actual.authEnvironment.createInvitation,
        label: "createInvitation",
        permissionAtom: () => state.canWriteMembersAtom!,
      },
      revokeInvitation: {
        ...actual.authEnvironment.revokeInvitation,
        label: "revokeInvitation",
        permissionAtom: () => state.canWriteMembersAtom!,
      },
      issueMemberLoginCode: {
        ...actual.authEnvironment.issueMemberLoginCode,
        label: "issueMemberLoginCode",
        permissionAtom: () => state.canIssueLoginCodeAtom!,
      },
      signOutCurrentSession: {
        ...actual.authEnvironment.signOutCurrentSession,
        label: "signOutCurrentSession",
      },
    } as never,
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      updateSettings: {
        ...actual.serverEnvironment.updateSettings,
        label: "updateSettings",
        permissionAtom: () => state.canUpdateSettingsAtom!,
      },
    } as never,
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) => {
    switch (command?.label) {
      case "updateMember":
        return state.updateMember;
      case "removeMember":
        return state.removeMember;
      case "createInvitation":
        return state.createInvitation;
      case "revokeInvitation":
        return state.revokeInvitation;
      case "issueMemberLoginCode":
        return state.issueMemberLoginCode;
      case "updateSettings":
        return state.updateSettings;
      default:
        return vi.fn();
    }
  }) as never,
}));

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  const { DEFAULT_SERVER_SETTINGS: defaultServerSettings } = await import("@t3tools/contracts");
  const { DEFAULT_RESOLVED_KEYBINDINGS: defaultResolvedKeybindings } =
    await import("@t3tools/shared/keybindings");
  const buildEnv = () => ({
    environmentId: state.environmentId!,
    label: "Work Hub",
    connection: { phase: "connected" as const },
    entry: { enabled: true },
    serverConfig: {
      keybindings: defaultResolvedKeybindings,
      settings: { ...defaultServerSettings, multiUser: state.multiUserSetting },
      directEndpoints: [],
      environment: {
        platform: { machine: "server" as const },
        capabilities: state.membersCapability ? { members: true } : {},
      },
    },
  });
  return {
    ...actual,
    useEnvironment: (() => (state.environmentId ? buildEnv() : null)) as never,
    useEnvironments: (() => ({
      environments: state.environmentId ? [buildEnv()] : [],
    })) as never,
    usePrimaryEnvironment: (() => ({
      environmentId: state.environmentId!,
      label: "Work Hub",
    })) as never,
    usePrimaryEnvironmentId: () => state.environmentId!,
  };
});

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useServerConfigs: (() => new Map()) as never,
}));

vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
});

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsersSettingsPage } from "./UsersSettings";

const ownerPrincipal: Principal = {
  id: PrincipalId.make("owner"),
  kind: "owner",
  displayName: "Hub Owner",
  email: null,
  status: "active",
  ceiling: [...ceilingScopes("staff")],
  accessRevision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  removedAt: null,
};

const devPrincipal: Principal = {
  id: PrincipalId.make("dev-1"),
  kind: "member",
  displayName: "Alex Dev",
  email: "alex@example.com",
  status: "active",
  ceiling: [...ceilingScopes("restricted")],
  accessRevision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  removedAt: null,
};

const adminPrincipal: Principal = {
  id: PrincipalId.make("admin-1"),
  kind: "member",
  displayName: "Sam Admin",
  email: null,
  status: "suspended",
  ceiling: [...ceilingScopes("staff")],
  accessRevision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  removedAt: null,
};

const makeMembership = (
  principalId: PrincipalId,
  projectId: ProjectId,
  role: ProjectMembership["role"],
  membershipState: ProjectMembership["state"] = "active",
): ProjectMembership => ({
  projectId,
  principalId,
  role,
  state: membershipState,
  invitedBy: ownerPrincipal.id,
  expiresAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const baseAuth = {
  policy: "remote-reachable" as const,
  bootstrapMethods: ["one-time-token" as const],
  sessionMethods: ["bearer-access-token" as const],
  sessionCookieName: "t3_session",
};

const ownerSession = (
  authMode: "single-owner" | "multi-user" = "multi-user",
): AuthSessionState => ({
  authenticated: true,
  auth: { ...baseAuth, authMode },
  scopes: [AuthAccessReadScope, AuthAccessWriteScope, AuthEnvironmentMaintainScope],
  permissions: [AuthAccessReadScope, AuthAccessWriteScope, AuthEnvironmentMaintainScope],
  principal: ownerPrincipal,
  binding_kind: "environment",
  binding: { _tag: "environment" },
  role: "owner",
});

const developerSession = (): AuthSessionState => ({
  authenticated: true,
  auth: { ...baseAuth, authMode: "multi-user" },
  scopes: [AuthAccessReadScope],
  permissions: [AuthAccessReadScope],
  principal: devPrincipal,
  binding_kind: "principal",
  binding: { _tag: "principal" },
  role: "developer",
});

const sampleMembers = (): ReadonlyArray<MemberWithMemberships> => [
  { principal: ownerPrincipal, memberships: [] },
  {
    principal: devPrincipal,
    memberships: [
      makeMembership(devPrincipal.id, projectA, "operator"),
      makeMembership(devPrincipal.id, projectB, "viewer"),
    ],
  },
  {
    principal: adminPrincipal,
    memberships: [makeMembership(adminPrincipal.id, projectA, "admin", "suspended")],
  },
];

function setup(
  options: {
    session?: AuthSessionState;
    members?: ReadonlyArray<MemberWithMemberships>;
    invitations?: ReadonlyArray<Invitation>;
    canReadMembers?: boolean;
    canWriteMembers?: boolean;
    canUpdateSettings?: boolean;
    canIssueLoginCode?: boolean;
    multiUserSetting?: boolean;
    membersCapability?: boolean;
  } = {},
) {
  vi.clearAllMocks();
  state.environmentId = envId;
  state.sessionAtom = Atom.make<SessionResult>(
    AsyncResult.success(options.session ?? ownerSession()),
  ).pipe(Atom.keepAlive);
  state.membersAtom = Atom.make<MembersResult>(
    AsyncResult.success(options.members ?? sampleMembers()),
  ).pipe(Atom.keepAlive);
  state.invitationsAtom = Atom.make<InvitationsResult>(
    AsyncResult.success(options.invitations ?? []),
  ).pipe(Atom.keepAlive);
  state.accessChangesAtom = Atom.make<AccessChangesResult>(
    AsyncResult.success<AuthAccessStreamEvent>({
      version: 1,
      revision: 1,
      type: "snapshot",
      payload: { pairingLinks: [], clientSessions: [], revision: 1 },
    }),
  ).pipe(Atom.keepAlive);
  state.canReadMembersAtom = Atom.make(options.canReadMembers ?? true).pipe(Atom.keepAlive);
  state.canWriteMembersAtom = Atom.make(options.canWriteMembers ?? true).pipe(Atom.keepAlive);
  state.canUpdateSettingsAtom = Atom.make(options.canUpdateSettings ?? true).pipe(Atom.keepAlive);
  state.canIssueLoginCodeAtom = Atom.make(options.canIssueLoginCode ?? true).pipe(Atom.keepAlive);
  state.multiUserSetting = options.multiUserSetting ?? true;
  state.membersCapability = options.membersCapability ?? true;
  state.projects = [
    { id: projectA, environmentId: envId, title: "kotcrm" },
    { id: projectB, environmentId: envId, title: "billing" },
    { id: projectC, environmentId: envId, title: "docs" },
  ];
  state.updateMember.mockResolvedValue(
    AsyncResult.success({ principal: devPrincipal, memberships: [] }),
  );
  state.removeMember.mockResolvedValue(AsyncResult.success({ removed: true }));
  state.createInvitation.mockResolvedValue(
    AsyncResult.success({
      code: "INV1-USER-9999",
      invitation: {
        id: InvitationId.make("inv-new"),
        email: null,
        kind: "staff",
        role: "developer",
        projectId: projectC,
        principalId: null,
        ceiling: [...ceilingScopes("staff")],
        createdBy: ownerPrincipal.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2099-01-08T00:00:00.000Z",
        acceptedAt: null,
        revokedAt: null,
      },
    }),
  );
  state.revokeInvitation.mockResolvedValue(AsyncResult.success({ revoked: true }));
  state.issueMemberLoginCode.mockResolvedValue(
    AsyncResult.success({
      code: "LOG1-CODE-4455",
      expiresAt: "2099-01-01T00:15:00.000Z",
    }),
  );
  state.updateSettings.mockResolvedValue(
    AsyncResult.success({ ...DEFAULT_SERVER_SETTINGS, multiUser: true }),
  );
}

describe("UsersSettingsPage", () => {
  it("renders master list, selects a user to show project roles, changes a project role, and removes from project with confirm", async () => {
    setup();
    state.removeMember.mockResolvedValueOnce(
      AsyncResult.success({ removed: true, promotedOwner: true }),
    );

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsersSettingsPage />
      </RegistryContext.Provider>,
      { router: "/settings/users" },
    );

    // Owner is selected initially and is read-only for destructive actions.
    await expect.element(page.getByRole("heading", { name: "Hub Owner", level: 3 })).toBeVisible();
    expect(page.getByRole("button", { name: "Remove Hub Owner" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Suspend" }).query()).toBeNull();

    // Click Alex Dev in the master list.
    await userEvent.click(page.getByRole("button", { name: /Alex Dev/ }));
    await expect.element(page.getByRole("heading", { name: "Alex Dev", level: 3 })).toBeVisible();
    await expect.element(page.getByText("alex@example.com")).toBeVisible();

    const accessTable = page.getByRole("table", { name: "Project access for Alex Dev" });
    await expect.element(accessTable).toBeVisible();
    await expect.element(accessTable.getByText("kotcrm")).toBeVisible();
    await expect.element(accessTable.getByText("billing")).toBeVisible();

    // Change role in kotcrm.
    await userEvent.click(page.getByRole("combobox", { name: "Role for Alex Dev in kotcrm" }));
    await userEvent.click(page.getByRole("option", { name: "Developer" }));
    await vi.waitFor(() =>
      expect(state.updateMember).toHaveBeenCalledWith({
        environmentId: envId,
        input: {
          principalId: devPrincipal.id,
          patch: { projectId: projectA, role: "developer" },
        },
      }),
    );

    // Remove Alex Dev from kotcrm with confirmation dialog.
    await userEvent.click(page.getByRole("button", { name: "Remove Alex Dev from kotcrm" }));
    await expect.element(page.getByText("Remove Alex Dev from kotcrm?")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Remove", exact: true }));
    await vi.waitFor(() =>
      expect(state.removeMember).toHaveBeenCalledWith({
        environmentId: envId,
        input: { principalId: devPrincipal.id, projectId: projectA },
      }),
    );
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Owner promoted to project admin" }),
    );
  });

  it("filters the master list via the search box and supports ceiling, suspend, login code, and environment removal", async () => {
    setup();

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsersSettingsPage />
      </RegistryContext.Provider>,
      { router: "/settings/users" },
    );

    const usersList = page.getByRole("list", { name: "Users list" });
    const searchInput = page.getByRole("textbox", { name: "Search users" });
    await searchInput.fill("billing");
    await expect.element(usersList.getByRole("button", { name: /Alex Dev/ })).toBeVisible();
    expect(usersList.getByRole("button", { name: /Sam Admin/ }).query()).toBeNull();

    // Ceiling template change.
    await userEvent.click(page.getByRole("combobox", { name: "Ceiling template for Alex Dev" }));
    await userEvent.click(page.getByRole("option", { name: /Staff/ }));
    await vi.waitFor(() =>
      expect(state.updateMember).toHaveBeenCalledWith({
        environmentId: envId,
        input: { principalId: devPrincipal.id, patch: { ceiling: "staff" } },
      }),
    );

    // Login code dialog.
    await userEvent.click(page.getByRole("button", { name: "Login code" }));
    await expect.element(page.getByText("LOG1-CODE-4455")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Done" }));

    // Suspend principal.
    state.updateMember.mockClear();
    await userEvent.click(page.getByRole("button", { name: "Suspend" }));
    await vi.waitFor(() =>
      expect(state.updateMember).toHaveBeenCalledWith({
        environmentId: envId,
        input: { principalId: devPrincipal.id, patch: { state: "suspended" } },
      }),
    );

    // Remove principal from environment with confirm.
    await userEvent.click(page.getByRole("button", { name: "Remove Alex Dev" }));
    await expect.element(page.getByText("Remove Alex Dev from this environment?")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Remove", exact: true }));
    await vi.waitFor(() =>
      expect(state.removeMember).toHaveBeenCalledWith({
        environmentId: envId,
        input: { principalId: devPrincipal.id },
      }),
    );
  });

  it("opens Invite dialog from the header and Add to project for a specific user", async () => {
    setup();

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsersSettingsPage initialPrincipalId={devPrincipal.id} />
      </RegistryContext.Provider>,
      { router: "/settings/users" },
    );

    // Header "Invite by link" opens standard MemberInviteDialog.
    await userEvent.click(page.getByRole("button", { name: "Invite by link" }));
    await expect.element(page.getByText("Invite member")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));

    // "Add to project" opens MemberInviteDialog scoped to unassigned projects for Alex Dev (only "docs").
    await userEvent.click(page.getByRole("button", { name: "Add to project" }));
    await expect.element(page.getByText("Add Alex Dev to project")).toBeVisible();
    const projectCombobox = page.getByRole("combobox", { name: "Invitation project" });
    await expect.element(projectCombobox).toHaveTextContent("docs");

    await userEvent.click(page.getByRole("button", { name: "Create invitation" }));
    await vi.waitFor(() =>
      expect(state.createInvitation).toHaveBeenCalledWith({
        environmentId: envId,
        input: { kind: "staff", role: "developer", projectId: projectC, expiresInHours: 168 },
      }),
    );
    await expect.element(page.getByText("Project invite link ready")).toBeVisible();
    await expect.element(page.getByText("INV1-USER-9999")).toBeVisible();
  });

  it("shows pending invite links across projects and principal login codes, and revokes them", async () => {
    const inviteId = InvitationId.make("inv-all-1");
    const loginInviteId = InvitationId.make("inv-login-1");
    setup({
      invitations: [
        {
          id: inviteId,
          email: null,
          kind: "staff",
          role: "developer",
          projectId: projectB,
          principalId: null,
          ceiling: [...ceilingScopes("staff")],
          createdBy: ownerPrincipal.id,
          createdAt: "2026-01-01T00:00:00.000Z",
          expiresAt: "2099-01-08T00:00:00.000Z",
          acceptedAt: null,
          revokedAt: null,
        },
        {
          id: loginInviteId,
          email: "alex@example.com",
          kind: "staff",
          role: "operator",
          projectId: null,
          principalId: devPrincipal.id,
          ceiling: [...ceilingScopes("restricted")],
          createdBy: ownerPrincipal.id,
          createdAt: "2026-01-02T00:00:00.000Z",
          expiresAt: "2099-01-08T00:00:00.000Z",
          acceptedAt: null,
          revokedAt: null,
        },
      ],
    });

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsersSettingsPage initialPrincipalId={devPrincipal.id} />
      </RegistryContext.Provider>,
      { router: "/settings/users" },
    );

    // Selected user's active login code appears in detail panel and can be revoked.
    await userEvent.click(page.getByRole("button", { name: "Revoke login code for Alex Dev" }));
    await vi.waitFor(() =>
      expect(state.revokeInvitation).toHaveBeenCalledWith({
        environmentId: envId,
        input: { id: loginInviteId },
      }),
    );

    // Cross-project pending invite link appears in Invite links table and can be revoked.
    const invitesTable = page.getByRole("table", { name: "Pending invite links" });
    await expect.element(invitesTable).toBeVisible();
    await expect.element(invitesTable.getByText("billing")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Revoke invitation for billing" }));
    await vi.waitFor(() =>
      expect(state.revokeInvitation).toHaveBeenCalledWith({
        environmentId: envId,
        input: { id: inviteId },
      }),
    );
  });

  it("shows multi-user OFF explainer with one-click enable button when settings.multiUser is false", async () => {
    const refreshSpy = vi.spyOn(appAtomRegistry, "refresh");
    try {
      setup({
        session: ownerSession("single-owner"),
        multiUserSetting: false,
        membersCapability: false,
        canUpdateSettings: true,
      });

      await using _screen = await render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <UsersSettingsPage />
        </RegistryContext.Provider>,
        { router: "/settings/users" },
      );

      await expect.element(page.getByText("Multi-user mode is off")).toBeVisible();
      const enableButton = page.getByRole("button", { name: "Enable multi-user" });
      await expect.element(enableButton).toBeEnabled();
      await userEvent.click(enableButton);

      await vi.waitFor(() =>
        expect(state.updateSettings).toHaveBeenCalledWith({
          environmentId: envId,
          input: { patch: { multiUser: true } },
        }),
      );
      expect(refreshSpy).toHaveBeenCalledWith(state.sessionAtom);
      expect(refreshSpy).toHaveBeenCalledWith(state.membersAtom);
    } finally {
      refreshSpy.mockRestore();
    }
  });

  it("renders read-only non-owner experience with My access and hides all management actions", async () => {
    setup({
      session: developerSession(),
      canReadMembers: true,
      canWriteMembers: false,
      canUpdateSettings: false,
    });

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsersSettingsPage />
      </RegistryContext.Provider>,
      { router: "/settings/users" },
    );

    // Shows My access content and the users list (because access:read is granted), with zero management controls.
    await expect
      .element(page.getByRole("heading", { name: "My access", level: 2 }).first())
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: /Alex Dev/ })).toBeVisible();
    expect(page.getByRole("button", { name: "Invite by link" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Add to project" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Suspend" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Remove Alex Dev" }).query()).toBeNull();
    expect(page.getByRole("table", { name: "Pending invite links" }).query()).toBeNull();

    // Selecting Alex Dev shows their project roles read-only (no role Select).
    await userEvent.click(page.getByRole("button", { name: /Alex Dev/ }));
    expect(page.getByRole("combobox", { name: "Role for Alex Dev in kotcrm" }).query()).toBeNull();

    // Revoking access:read hides the users list completely while keeping My access visible.
    await act(() => {
      appAtomRegistry.set(state.canReadMembersAtom!, false);
    });
    expect(page.getByRole("list", { name: "Users list" }).query()).toBeNull();
  });
});
