import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  InvitationId,
  PrincipalId,
  ProjectId,
  ceilingScopes,
  type AuthSessionState,
  type Invitation,
  type MemberWithMemberships,
  type Principal,
  type ProjectMembership,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  assignableProjectsForMember,
  deriveActorManageableProjects,
  deriveUsersPageGate,
  filterUsersList,
  pendingInvitationsForPrincipal,
  principalInitials,
  resolveSelectedPrincipalId,
  sortPrincipalMemberships,
} from "./UsersSettings.logic";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const projectC = ProjectId.make("project-c");

const makePrincipal = (overrides: Partial<Principal> = {}): Principal => ({
  id: PrincipalId.make("member-1"),
  kind: "member",
  displayName: "Alex Dev",
  email: "alex@example.com",
  status: "active",
  ceiling: [...ceilingScopes("staff")],
  accessRevision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  removedAt: null,
  ...overrides,
});

const makeMembership = (overrides: Partial<ProjectMembership> = {}): ProjectMembership => ({
  projectId: projectA,
  principalId: PrincipalId.make("member-1"),
  role: "developer",
  state: "active",
  invitedBy: PrincipalId.make("owner"),
  expiresAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const baseAuth = {
  policy: "remote-reachable" as const,
  bootstrapMethods: ["one-time-token" as const],
  sessionMethods: ["bearer-access-token" as const],
  sessionCookieName: "t3_session",
};

const ownerPrincipal = makePrincipal({
  id: PrincipalId.make("owner"),
  kind: "owner",
  displayName: "Hub Owner",
  email: null,
});

const adminPrincipal = makePrincipal({
  id: PrincipalId.make("admin-1"),
  displayName: "Sam Admin",
  email: "sam@example.com",
});

const devPrincipal = makePrincipal({
  id: PrincipalId.make("dev-1"),
  displayName: "Alex Dev",
  email: "alex@example.com",
  ceiling: [...ceilingScopes("restricted")],
});

const ownerSession: AuthSessionState = {
  authenticated: true,
  auth: { ...baseAuth, authMode: "multi-user" },
  scopes: [AuthAccessReadScope, AuthAccessWriteScope, AuthEnvironmentMaintainScope],
  permissions: [AuthAccessReadScope, AuthAccessWriteScope, AuthEnvironmentMaintainScope],
  principal: ownerPrincipal,
  binding_kind: "environment",
  binding: { _tag: "environment" },
  role: "owner",
};

const devSession: AuthSessionState = {
  authenticated: true,
  auth: { ...baseAuth, authMode: "multi-user" },
  scopes: [AuthAccessReadScope],
  permissions: [AuthAccessReadScope],
  principal: devPrincipal,
  binding_kind: "principal",
  binding: { _tag: "principal" },
  role: "developer",
};

const adminSession: AuthSessionState = {
  authenticated: true,
  auth: { ...baseAuth, authMode: "multi-user" },
  scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  permissions: [AuthAccessReadScope, AuthAccessWriteScope],
  principal: adminPrincipal,
  binding_kind: "principal",
  binding: { _tag: "principal" },
  role: "admin",
};

describe("principalInitials", () => {
  it("extracts uppercase initials across Latin, Cyrillic, single-word, and blank names", () => {
    expect(principalInitials("Alex Dev")).toBe("AD");
    expect(principalInitials("Иван Петров")).toBe("ИП");
    expect(principalInitials("Alice")).toBe("AL");
    expect(principalInitials("sam-admin")).toBe("SA");
    expect(principalInitials("   ")).toBe("?");
  });
});

describe("deriveUsersPageGate", () => {
  it("shows multi-user explainer and enables toggling for owner even when capabilities.members is off", () => {
    expect(
      deriveUsersPageGate({
        session: ownerSession,
        sessionPending: false,
        sessionHasError: false,
        canUpdateMultiUserSetting: true,
        canReadMembers: true,
        membersSupported: false,
        settingsMultiUser: false,
      }),
    ).toEqual({
      mode: "owner",
      isOwner: true,
      multiUserEnabled: false,
      showMultiUserExplainer: true,
      canToggleMultiUser: true,
      shouldFetchMembers: false,
      showUsersWorkspace: false,
      showMyAccess: false,
    });
  });

  it("enables full users workspace for owner when multiUser is on", () => {
    expect(
      deriveUsersPageGate({
        session: ownerSession,
        sessionPending: false,
        sessionHasError: false,
        canUpdateMultiUserSetting: false,
        canReadMembers: true,
        membersSupported: true,
        settingsMultiUser: true,
      }),
    ).toEqual({
      mode: "owner",
      isOwner: true,
      multiUserEnabled: true,
      showMultiUserExplainer: false,
      canToggleMultiUser: false,
      shouldFetchMembers: true,
      showUsersWorkspace: true,
      showMyAccess: false,
    });
  });

  it("gates member view by access:read and never exposes owner-only multi-user controls", () => {
    expect(
      deriveUsersPageGate({
        session: devSession,
        sessionPending: false,
        sessionHasError: false,
        canUpdateMultiUserSetting: false,
        canReadMembers: false,
        membersSupported: true,
        settingsMultiUser: true,
      }),
    ).toEqual({
      mode: "member",
      isOwner: false,
      multiUserEnabled: true,
      showMultiUserExplainer: false,
      canToggleMultiUser: false,
      shouldFetchMembers: false,
      showUsersWorkspace: false,
      showMyAccess: true,
    });

    expect(
      deriveUsersPageGate({
        session: devSession,
        sessionPending: false,
        sessionHasError: false,
        canUpdateMultiUserSetting: false,
        canReadMembers: true,
        membersSupported: true,
        settingsMultiUser: true,
      }),
    ).toMatchObject({
      mode: "member",
      showMyAccess: true,
      showUsersWorkspace: true,
      showMultiUserExplainer: false,
    });
  });

  it("handles loading, error, and unauthenticated sessions", () => {
    expect(
      deriveUsersPageGate({
        session: null,
        sessionPending: true,
        sessionHasError: false,
        canUpdateMultiUserSetting: false,
        canReadMembers: false,
        membersSupported: false,
      }).mode,
    ).toBe("loading-session");

    expect(
      deriveUsersPageGate({
        session: null,
        sessionPending: false,
        sessionHasError: true,
        canUpdateMultiUserSetting: false,
        canReadMembers: false,
        membersSupported: false,
      }).mode,
    ).toBe("session-error");

    expect(
      deriveUsersPageGate({
        session: { authenticated: false, auth: baseAuth },
        sessionPending: false,
        sessionHasError: false,
        canUpdateMultiUserSetting: false,
        canReadMembers: false,
        membersSupported: false,
      }).mode,
    ).toBe("unauthenticated");
  });
});

describe("filterUsersList & resolveSelectedPrincipalId", () => {
  const members: ReadonlyArray<MemberWithMemberships> = [
    { principal: ownerPrincipal, memberships: [] },
    {
      principal: adminPrincipal,
      memberships: [
        makeMembership({ principalId: adminPrincipal.id, projectId: projectA, role: "admin" }),
      ],
    },
    {
      principal: devPrincipal,
      memberships: [
        makeMembership({ principalId: devPrincipal.id, projectId: projectB, role: "viewer" }),
      ],
    },
  ];
  const projectTitles = new Map<ProjectId, string>([
    [projectA, "kotcrm"],
    [projectB, "billing"],
  ]);

  it("filters by display name, email, ceiling, role, and project title", () => {
    expect(filterUsersList(members, "", projectTitles)).toHaveLength(3);
    expect(filterUsersList(members, "alex", projectTitles).map((m) => m.principal.id)).toEqual([
      devPrincipal.id,
    ]);
    expect(
      filterUsersList(members, "restricted", projectTitles).map((m) => m.principal.id),
    ).toEqual([devPrincipal.id]);
    expect(filterUsersList(members, "kotcrm", projectTitles).map((m) => m.principal.id)).toEqual([
      adminPrincipal.id,
    ]);
    expect(
      filterUsersList(members, "billing viewer", projectTitles).map((m) => m.principal.id),
    ).toEqual([devPrincipal.id]);
    expect(filterUsersList(members, "nobody", projectTitles)).toEqual([]);
  });

  it("keeps the preferred selection when present and falls back to the first visible user", () => {
    expect(resolveSelectedPrincipalId(members, devPrincipal.id)).toBe(devPrincipal.id);
    expect(resolveSelectedPrincipalId(members, PrincipalId.make("missing"))).toBe(
      ownerPrincipal.id,
    );
    expect(resolveSelectedPrincipalId([], devPrincipal.id)).toBeNull();
  });
});

describe("sortPrincipalMemberships & assignableProjectsForMember", () => {
  const projectTitles = new Map<ProjectId, string>([
    [projectA, "kotcrm"],
    [projectB, "billing"],
    [projectC, "zebra"],
  ]);

  it("filters removed memberships and orders active before invited before suspended, then by title", () => {
    const sorted = sortPrincipalMemberships(
      [
        makeMembership({ projectId: projectC, state: "suspended" }),
        makeMembership({ projectId: projectA, state: "active" }),
        makeMembership({ projectId: projectB, state: "active" }),
        makeMembership({ projectId: ProjectId.make("gone"), state: "removed" }),
      ],
      projectTitles,
    );
    expect(sorted.map((entry) => entry.projectId)).toEqual([projectB, projectA, projectC]);
  });

  it("returns only projects where the user does not hold an existing non-removed membership", () => {
    const member: MemberWithMemberships = {
      principal: devPrincipal,
      memberships: [
        makeMembership({ principalId: devPrincipal.id, projectId: projectA, state: "active" }),
        makeMembership({ principalId: devPrincipal.id, projectId: projectB, state: "removed" }),
      ],
    };
    const assignable = assignableProjectsForMember(
      [
        { id: projectA, label: "kotcrm" },
        { id: projectB, label: "billing" },
        { id: projectC, label: "zebra" },
      ],
      member,
    );
    expect(assignable.map((project) => project.id)).toEqual([projectB, projectC]);
  });
});

describe("pendingInvitationsForPrincipal", () => {
  const nowMs = Date.parse("2026-11-28T12:00:00.000Z");
  const baseInvite: Invitation = {
    id: InvitationId.make("inv-1"),
    email: null,
    kind: "staff",
    role: "developer",
    projectId: projectA,
    principalId: null,
    ceiling: [...ceilingScopes("staff")],
    createdBy: ownerPrincipal.id,
    createdAt: "2026-11-28T10:00:00.000Z",
    expiresAt: "2026-12-05T10:00:00.000Z",
    acceptedAt: null,
    revokedAt: null,
  };

  it("matches active login codes and case-insensitive email invites while excluding spent/revoked/expired rows", () => {
    const invitations: ReadonlyArray<Invitation> = [
      { ...baseInvite, id: InvitationId.make("open-link") },
      {
        ...baseInvite,
        id: InvitationId.make("login-code"),
        projectId: null,
        principalId: devPrincipal.id,
        createdAt: "2026-11-28T11:30:00.000Z",
      },
      {
        ...baseInvite,
        id: InvitationId.make("email-match"),
        email: "ALEX@EXAMPLE.COM",
        createdAt: "2026-11-28T11:00:00.000Z",
      },
      {
        ...baseInvite,
        id: InvitationId.make("expired-login"),
        principalId: devPrincipal.id,
        expiresAt: "2026-11-28T11:00:00.000Z",
      },
      {
        ...baseInvite,
        id: InvitationId.make("revoked-login"),
        principalId: devPrincipal.id,
        revokedAt: "2026-11-28T11:15:00.000Z",
      },
      {
        ...baseInvite,
        id: InvitationId.make("other-principal"),
        principalId: adminPrincipal.id,
      },
    ];

    expect(
      pendingInvitationsForPrincipal(invitations, devPrincipal, nowMs).map((i) => i.id),
    ).toEqual([InvitationId.make("login-code"), InvitationId.make("email-match")]);
  });
});

describe("deriveActorManageableProjects", () => {
  const allProjects = [
    { id: projectA, label: "kotcrm" },
    { id: projectB, label: "billing" },
  ];
  const members: ReadonlyArray<MemberWithMemberships> = [
    { principal: ownerPrincipal, memberships: [] },
    {
      principal: adminPrincipal,
      memberships: [
        makeMembership({ principalId: adminPrincipal.id, projectId: projectA, role: "admin" }),
        makeMembership({ principalId: adminPrincipal.id, projectId: projectB, role: "developer" }),
      ],
    },
    {
      principal: devPrincipal,
      memberships: [
        makeMembership({ principalId: devPrincipal.id, projectId: projectA, role: "developer" }),
      ],
    },
  ];

  it("gives owner all projects, project admin only administered projects, and developer none", () => {
    const ownerRes = deriveActorManageableProjects({
      session: ownerSession,
      canWriteAccess: true,
      members,
      projects: allProjects,
    });
    expect(ownerRes.canManageAnyProject).toBe(true);
    expect(ownerRes.manageableProjects.map((p) => p.id)).toEqual([projectA, projectB]);

    const adminRes = deriveActorManageableProjects({
      session: adminSession,
      canWriteAccess: true,
      members,
      projects: allProjects,
    });
    expect(adminRes.canManageAnyProject).toBe(true);
    expect(adminRes.manageableProjects.map((p) => p.id)).toEqual([projectA]);

    const devRes = deriveActorManageableProjects({
      session: devSession,
      canWriteAccess: false,
      members,
      projects: allProjects,
    });
    expect(devRes.canManageAnyProject).toBe(false);
    expect(devRes.manageableProjects).toEqual([]);
  });
});
