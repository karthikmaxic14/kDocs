package com.karthikdocs.auth;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * One issued refresh token, stored only as a SHA-256 hash. Tokens from one
 * sign-in share a family; each use revokes the token (ROTATED) and issues
 * its successor in the same family.
 */
@Entity
@Table(name = "refresh_tokens")
public class RefreshToken {

  public enum RevokedReason { ROTATED, LOGOUT, REUSE_DETECTED }

  @Id
  private UUID id;

  @Column(name = "user_id", nullable = false)
  private UUID userId;

  @Column(name = "family_id", nullable = false)
  private UUID familyId;

  @Column(name = "token_hash", nullable = false, length = 64, unique = true)
  private String tokenHash;

  @Column(name = "expires_at", nullable = false)
  private Instant expiresAt;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;

  @Column(name = "revoked_at")
  private Instant revokedAt;

  @Enumerated(EnumType.STRING)
  @Column(name = "revoked_reason", length = 20)
  private RevokedReason revokedReason;

  @Column(name = "replaced_by")
  private UUID replacedBy;

  protected RefreshToken() {}

  public RefreshToken(UUID userId, UUID familyId, String tokenHash, Instant createdAt, Instant expiresAt) {
    this.id = UUID.randomUUID();
    this.userId = userId;
    this.familyId = familyId;
    this.tokenHash = tokenHash;
    this.createdAt = createdAt;
    this.expiresAt = expiresAt;
  }

  public UUID getId() { return id; }
  public UUID getUserId() { return userId; }
  public UUID getFamilyId() { return familyId; }
  public Instant getExpiresAt() { return expiresAt; }
  public Instant getRevokedAt() { return revokedAt; }
  public RevokedReason getRevokedReason() { return revokedReason; }
  public UUID getReplacedBy() { return replacedBy; }

  public boolean isRevoked() { return revokedAt != null; }
  public boolean isExpired(Instant now) { return !now.isBefore(expiresAt); }

  void revoke(RevokedReason reason, Instant now) {
    if (revokedAt == null) {
      revokedAt = now;
      revokedReason = reason;
    }
  }

  void rotateTo(UUID successor, Instant now) {
    revoke(RevokedReason.ROTATED, now);
    replacedBy = successor;
  }
}
