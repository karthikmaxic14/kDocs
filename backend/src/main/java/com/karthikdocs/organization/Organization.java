package com.karthikdocs.organization;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** A tenant. Everything a customer owns hangs off one organization. */
@Entity
@Table(name = "organizations")
public class Organization {

  @Id
  private UUID id;

  @Column(nullable = false, length = 120)
  private String name;

  @Column(nullable = false, length = 60, unique = true)
  private String slug;

  @Column(nullable = false, length = 20)
  private String status;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;

  @Column(name = "updated_at", nullable = false)
  private Instant updatedAt;

  protected Organization() {}

  public Organization(String name, String slug, Instant now) {
    this.id = UUID.randomUUID();
    this.name = name;
    this.slug = slug;
    this.status = "ACTIVE";
    this.createdAt = now;
    this.updatedAt = now;
  }

  public UUID getId() { return id; }
  public String getName() { return name; }
  public String getSlug() { return slug; }
  public boolean isActive() { return "ACTIVE".equals(status); }
  public Instant getCreatedAt() { return createdAt; }
  public Instant getUpdatedAt() { return updatedAt; }

  public void rename(String newName, Instant now) {
    this.name = newName;
    this.updatedAt = now;
  }
}
