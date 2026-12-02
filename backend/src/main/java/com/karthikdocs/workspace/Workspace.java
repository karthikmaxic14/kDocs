package com.karthikdocs.workspace;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** A space inside an organization that holds documents (from Milestone 4). */
@Entity
@Table(name = "workspaces")
public class Workspace {

  @Id
  private UUID id;

  @Column(name = "organization_id", nullable = false)
  private UUID organizationId;

  @Column(nullable = false, length = 120)
  private String name;

  @Column(name = "created_by", nullable = false)
  private UUID createdBy;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;

  @Column(name = "updated_at", nullable = false)
  private Instant updatedAt;

  protected Workspace() {}

  public Workspace(UUID organizationId, String name, UUID createdBy, Instant now) {
    this.id = UUID.randomUUID();
    this.organizationId = organizationId;
    this.name = name;
    this.createdBy = createdBy;
    this.createdAt = now;
    this.updatedAt = now;
  }

  public UUID getId() { return id; }
  public UUID getOrganizationId() { return organizationId; }
  public String getName() { return name; }
  public UUID getCreatedBy() { return createdBy; }
  public Instant getCreatedAt() { return createdAt; }
  public Instant getUpdatedAt() { return updatedAt; }

  public void rename(String newName, Instant now) {
    this.name = newName;
    this.updatedAt = now;
  }
}
