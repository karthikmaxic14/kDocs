package com.karthikdocs.workspace;

import java.time.Instant;
import java.util.UUID;

import com.karthikdocs.user.User;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public final class WorkspaceDtos {

  private WorkspaceDtos() {}

  public record WorkspaceRequest(
      @NotBlank(message = "Enter a name.") @Size(max = 120, message = "Use at most 120 characters.") String name) {}

  /** A workspace, with the caller's role in it. */
  public record WorkspaceResponse(UUID id, UUID organizationId, String name, WorkspaceRole role, Instant createdAt) {
    public static WorkspaceResponse of(Workspace w, WorkspaceRole role) {
      return new WorkspaceResponse(w.getId(), w.getOrganizationId(), w.getName(), role, w.getCreatedAt());
    }
  }

  public record WorkspaceMemberResponse(UUID userId, String email, String firstName, String lastName, WorkspaceRole role, Instant since) {
    public static WorkspaceMemberResponse of(WorkspaceMember m, User u) {
      return new WorkspaceMemberResponse(u.getId(), u.getEmail(), u.getFirstName(), u.getLastName(), m.getRole(), m.getCreatedAt());
    }
  }
}
