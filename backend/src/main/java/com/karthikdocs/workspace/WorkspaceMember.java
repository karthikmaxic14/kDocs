package com.karthikdocs.workspace;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * A user's membership of a workspace. Carries the organization id too: the
 * database checks the workspace and the user's org membership share it.
 */
@Entity
@Table(name = "workspace_members")
public class WorkspaceMember {

  @Id
  private UUID id;

  @Column(name = "workspace_id", nullable = false)
  private UUID workspaceId;

  @Column(name = "organization_id", nullable = false)
  private UUID organizationId;

  @Column(name = "user_id", nullable = false)
  private UUID userId;

  @Enumerated(EnumType.STRING)
  @Column(nullable = false, length = 20)
  private WorkspaceRole role;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;

  protected WorkspaceMember() {}

  public WorkspaceMember(Workspace ws, UUID userId, WorkspaceRole role, Instant now) {
    this.id = UUID.randomUUID();
    this.workspaceId = ws.getId();
    this.organizationId = ws.getOrganizationId();
    this.userId = userId;
    this.role = role;
    this.createdAt = now;
  }

  public UUID getId() { return id; }
  public UUID getWorkspaceId() { return workspaceId; }
  public UUID getOrganizationId() { return organizationId; }
  public UUID getUserId() { return userId; }
  public WorkspaceRole getRole() { return role; }
  public Instant getCreatedAt() { return createdAt; }
}
