package com.karthikdocs.permission;

import java.util.Optional;
import java.util.UUID;

import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.organization.OrgRole;
import com.karthikdocs.organization.OrganizationMember;
import com.karthikdocs.organization.OrganizationMemberRepository;
import com.karthikdocs.workspace.Workspace;
import com.karthikdocs.workspace.WorkspaceMember;
import com.karthikdocs.workspace.WorkspaceMemberRepository;
import com.karthikdocs.workspace.WorkspaceRepository;
import com.karthikdocs.workspace.WorkspaceRole;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The one place that decides who may do what. Every tenant-scoped service asks
 * here first, with the user id from the verified access token — never with ids
 * the browser claims about itself.
 *
 * Rules:
 * - Organization: the user's active membership role (OWNER ⊇ ORG_ADMIN ⊇ ORG_MEMBER).
 * - Workspace: organization OWNER / ORG_ADMIN act as WORKSPACE_ADMIN in every
 *   workspace of their organization; an ORG_MEMBER has the role of their workspace
 *   membership, or no access.
 * - No access at all → 404 (existence isn't revealed); access but too low a role → 403.
 */
@Service
public class PermissionService {

  /** A workspace the user may use, and their effective role in it. */
  public record WorkspaceAccess(Workspace workspace, WorkspaceRole role) {}

  private final OrganizationMemberRepository orgMembers;
  private final WorkspaceRepository workspaces;
  private final WorkspaceMemberRepository workspaceMembers;

  public PermissionService(OrganizationMemberRepository orgMembers, WorkspaceRepository workspaces,
      WorkspaceMemberRepository workspaceMembers) {
    this.orgMembers = orgMembers;
    this.workspaces = workspaces;
    this.workspaceMembers = workspaceMembers;
  }

  @Transactional(readOnly = true)
  public Optional<OrgRole> orgRole(UUID userId, UUID organizationId) {
    return orgMembers.findActive(organizationId, userId).map(OrganizationMember::getRole);
  }

  /** The user's role in the organization, at least {@code min}; else 404 / 403. */
  @Transactional(readOnly = true)
  public OrgRole requireOrgRole(UUID userId, UUID organizationId, OrgRole min) {
    OrgRole role = orgRole(userId, organizationId).orElseThrow(PermissionService::organizationNotFound);
    if (!role.atLeast(min)) {
      throw new ApiException(HttpStatus.FORBIDDEN, "forbidden",
          min == OrgRole.ORG_MEMBER ? "You don't have access to this." : "Only organization owners and admins can do this.");
    }
    return role;
  }

  /** The user's effective role in a workspace, from their org role or their workspace membership. */
  @Transactional(readOnly = true)
  public Optional<WorkspaceRole> workspaceRole(UUID userId, Workspace ws) {
    Optional<OrgRole> org = orgRole(userId, ws.getOrganizationId());
    if (org.isEmpty()) return Optional.empty();
    if (org.get().atLeast(OrgRole.ORG_ADMIN)) return Optional.of(WorkspaceRole.WORKSPACE_ADMIN);
    return workspaceMembers.findByWorkspaceIdAndUserId(ws.getId(), userId).map(WorkspaceMember::getRole);
  }

  /** The workspace and the user's role in it, at least {@code min}; else 404 / 403. */
  @Transactional(readOnly = true)
  public WorkspaceAccess requireWorkspaceRole(UUID userId, UUID workspaceId, WorkspaceRole min) {
    Workspace ws = workspaces.findById(workspaceId).orElseThrow(PermissionService::workspaceNotFound);
    WorkspaceRole role = workspaceRole(userId, ws).orElseThrow(PermissionService::workspaceNotFound);
    if (!role.atLeast(min)) {
      throw new ApiException(HttpStatus.FORBIDDEN, "forbidden",
          min == WorkspaceRole.WORKSPACE_ADMIN ? "Only workspace admins can do this." : "You don't have permission to do this here.");
    }
    return new WorkspaceAccess(ws, role);
  }

  private static ApiException organizationNotFound() {
    return new ApiException(HttpStatus.NOT_FOUND, "organization_not_found", "That organization doesn't exist or you don't have access to it.");
  }

  private static ApiException workspaceNotFound() {
    return new ApiException(HttpStatus.NOT_FOUND, "workspace_not_found", "That workspace doesn't exist or you don't have access to it.");
  }
}
