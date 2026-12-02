package com.karthikdocs.organization;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** A user's membership of an organization, with their role there. */
@Entity
@Table(name = "organization_members")
public class OrganizationMember {

  @Id
  private UUID id;

  @Column(name = "organization_id", nullable = false)
  private UUID organizationId;

  @Column(name = "user_id", nullable = false)
  private UUID userId;

  @Enumerated(EnumType.STRING)
  @Column(nullable = false, length = 20)
  private OrgRole role;

  @Column(nullable = false, length = 20)
  private String status;

  @Column(name = "joined_at", nullable = false)
  private Instant joinedAt;

  protected OrganizationMember() {}

  public OrganizationMember(UUID organizationId, UUID userId, OrgRole role, Instant now) {
    this.id = UUID.randomUUID();
    this.organizationId = organizationId;
    this.userId = userId;
    this.role = role;
    this.status = "ACTIVE";
    this.joinedAt = now;
  }

  public UUID getId() { return id; }
  public UUID getOrganizationId() { return organizationId; }
  public UUID getUserId() { return userId; }
  public OrgRole getRole() { return role; }
  public boolean isActive() { return "ACTIVE".equals(status); }
  public Instant getJoinedAt() { return joinedAt; }
}
