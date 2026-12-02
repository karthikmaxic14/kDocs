package com.karthikdocs.organization;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import com.karthikdocs.user.User;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public final class OrganizationDtos {

  private OrganizationDtos() {}

  public record OrganizationRequest(
      @NotBlank(message = "Enter a name.") @Size(max = 120, message = "Use at most 120 characters.") String name) {}

  /** An organization, with the caller's role in it. */
  public record OrganizationResponse(UUID id, String name, String slug, OrgRole role, Instant createdAt) {
    public static OrganizationResponse of(Organization o, OrgRole role) {
      return new OrganizationResponse(o.getId(), o.getName(), o.getSlug(), role, o.getCreatedAt());
    }
  }

  /** An organization plus the workspaces the caller can see in it (for /auth/me). */
  public record OrganizationOverview(UUID id, String name, String slug, OrgRole role, List<WorkspaceResponse> workspaces) {}

  public record OrganizationMemberResponse(UUID userId, String email, String firstName, String lastName, OrgRole role, Instant joinedAt) {
    public static OrganizationMemberResponse of(OrganizationMember m, User u) {
      return new OrganizationMemberResponse(u.getId(), u.getEmail(), u.getFirstName(), u.getLastName(), m.getRole(), m.getJoinedAt());
    }
  }
}
