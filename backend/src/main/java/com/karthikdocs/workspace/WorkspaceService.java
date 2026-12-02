package com.karthikdocs.workspace;

import java.time.Clock;
import java.util.List;
import java.util.UUID;

import com.karthikdocs.audit.AuditService;
import com.karthikdocs.organization.OrgRole;
import com.karthikdocs.permission.PermissionService;
import com.karthikdocs.permission.PermissionService.WorkspaceAccess;
import com.karthikdocs.user.User;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceMemberResponse;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class WorkspaceService {

  private final WorkspaceRepository workspaces;
  private final WorkspaceMemberRepository members;
  private final PermissionService permissions;
  private final Clock clock;
  private final AuditService audit;

  public WorkspaceService(WorkspaceRepository workspaces, WorkspaceMemberRepository members,
      PermissionService permissions, AuditService audit, Clock clock) {
    this.workspaces = workspaces;
    this.members = members;
    this.permissions = permissions;
    this.clock = clock;
    this.audit = audit;
  }

  /**
   * A new workspace whose creator becomes its admin. Callers have already checked
   * the creator may do this (organization admin, or the registration that just made the org).
   */
  @Transactional
  public Workspace createWithAdmin(UUID organizationId, String name, UUID creatorId) {
    Workspace ws = workspaces.saveAndFlush(new Workspace(organizationId, name.trim(), creatorId, clock.instant()));
    members.saveAndFlush(new WorkspaceMember(ws, creatorId, WorkspaceRole.WORKSPACE_ADMIN, clock.instant()));
    return ws;
  }

  @Transactional
  public WorkspaceResponse create(UUID organizationId, String name, UUID userId) {
    permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_ADMIN);
    Workspace ws = createWithAdmin(organizationId, name, userId);
    audit.record(organizationId, userId, "workspace.created", "workspace", ws.getId(), java.util.Map.of("name", ws.getName()));
    return WorkspaceResponse.of(ws, WorkspaceRole.WORKSPACE_ADMIN);
  }

  /** Workspaces of the organization the user can see: all for owners/admins, else their memberships. */
  @Transactional(readOnly = true)
  public List<WorkspaceResponse> visibleIn(UUID organizationId, UUID userId) {
    OrgRole role = permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_MEMBER);
    if (role.atLeast(OrgRole.ORG_ADMIN)) {
      return workspaces.findAllInOrganization(organizationId).stream()
          .map(w -> WorkspaceResponse.of(w, WorkspaceRole.WORKSPACE_ADMIN)).toList();
    }
    return workspaces.findMemberWorkspaces(organizationId, userId).stream()
        .map(row -> WorkspaceResponse.of((Workspace) row[0], (WorkspaceRole) row[1])).toList();
  }

  @Transactional(readOnly = true)
  public WorkspaceResponse get(UUID workspaceId, UUID userId) {
    WorkspaceAccess a = permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.VIEWER);
    return WorkspaceResponse.of(a.workspace(), a.role());
  }

  @Transactional
  public WorkspaceResponse rename(UUID workspaceId, String name, UUID userId) {
    WorkspaceAccess a = permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.WORKSPACE_ADMIN);
    a.workspace().rename(name.trim(), clock.instant());
    audit.record(a.workspace().getOrganizationId(), userId, "workspace.renamed", "workspace", workspaceId, java.util.Map.of("name", a.workspace().getName()));
    return WorkspaceResponse.of(workspaces.saveAndFlush(a.workspace()), a.role());
  }

  @Transactional(readOnly = true)
  public List<WorkspaceMemberResponse> members(UUID workspaceId, UUID userId) {
    permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.VIEWER);
    return members.findMembersWithUsers(workspaceId).stream()
        .map(row -> WorkspaceMemberResponse.of((WorkspaceMember) row[0], (User) row[1])).toList();
  }
}
