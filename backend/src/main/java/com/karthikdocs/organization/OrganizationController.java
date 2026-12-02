package com.karthikdocs.organization;

import java.util.List;
import java.util.UUID;

import com.karthikdocs.organization.OrganizationDtos.OrganizationMemberResponse;
import com.karthikdocs.organization.OrganizationDtos.OrganizationRequest;
import com.karthikdocs.organization.OrganizationDtos.OrganizationResponse;
import com.karthikdocs.security.CurrentUser;
import com.karthikdocs.user.User;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceRequest;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import com.karthikdocs.workspace.WorkspaceService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** /api/v1/organizations — every call is checked against the caller's membership. */
@RestController
@RequestMapping("/api/v1/organizations")
public class OrganizationController {

  private final OrganizationService organizations;
  private final WorkspaceService workspaces;
  private final CurrentUser currentUser;

  public OrganizationController(OrganizationService organizations, WorkspaceService workspaces, CurrentUser currentUser) {
    this.organizations = organizations;
    this.workspaces = workspaces;
    this.currentUser = currentUser;
  }

  @GetMapping
  public List<OrganizationResponse> list(@AuthenticationPrincipal Jwt jwt) {
    return organizations.listFor(currentUser.id(jwt));
  }

  /** A new organization; the caller owns it and gets a default workspace. */
  @PostMapping
  public ResponseEntity<OrganizationResponse> create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody OrganizationRequest req) {
    User me = currentUser.require(jwt);
    OrganizationService.Created c = organizations.createWithOwner(me, req.name());
    return ResponseEntity.status(HttpStatus.CREATED).body(OrganizationResponse.of(c.organization(), OrgRole.OWNER));
  }

  @GetMapping("/{organizationId}")
  public OrganizationResponse get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId) {
    return organizations.get(organizationId, currentUser.id(jwt));
  }

  @PatchMapping("/{organizationId}")
  public OrganizationResponse rename(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId,
      @Valid @RequestBody OrganizationRequest req) {
    return organizations.rename(organizationId, req.name(), currentUser.id(jwt));
  }

  @GetMapping("/{organizationId}/members")
  public List<OrganizationMemberResponse> members(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId) {
    return organizations.members(organizationId, currentUser.id(jwt));
  }

  @GetMapping("/{organizationId}/workspaces")
  public List<WorkspaceResponse> workspaces(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId) {
    return workspaces.visibleIn(organizationId, currentUser.id(jwt));
  }

  @PostMapping("/{organizationId}/workspaces")
  public ResponseEntity<WorkspaceResponse> createWorkspace(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId,
      @Valid @RequestBody WorkspaceRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED).body(workspaces.create(organizationId, req.name(), currentUser.id(jwt)));
  }
}
