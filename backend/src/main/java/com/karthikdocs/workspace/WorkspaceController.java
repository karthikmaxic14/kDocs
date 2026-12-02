package com.karthikdocs.workspace;

import java.util.List;
import java.util.UUID;

import com.karthikdocs.security.CurrentUser;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceMemberResponse;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceRequest;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import jakarta.validation.Valid;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** /api/v1/workspaces/{id} — access comes from PermissionService, never from the request. */
@RestController
@RequestMapping("/api/v1/workspaces")
public class WorkspaceController {

  private final WorkspaceService workspaces;
  private final CurrentUser currentUser;

  public WorkspaceController(WorkspaceService workspaces, CurrentUser currentUser) {
    this.workspaces = workspaces;
    this.currentUser = currentUser;
  }

  @GetMapping("/{workspaceId}")
  public WorkspaceResponse get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID workspaceId) {
    return workspaces.get(workspaceId, currentUser.id(jwt));
  }

  @PatchMapping("/{workspaceId}")
  public WorkspaceResponse rename(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID workspaceId,
      @Valid @RequestBody WorkspaceRequest req) {
    return workspaces.rename(workspaceId, req.name(), currentUser.id(jwt));
  }

  @GetMapping("/{workspaceId}/members")
  public List<WorkspaceMemberResponse> members(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID workspaceId) {
    return workspaces.members(workspaceId, currentUser.id(jwt));
  }
}
