package com.karthikdocs.auth;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

public interface RefreshTokenRepository extends JpaRepository<RefreshToken, UUID> {

  /** Row-locked: two refreshes with the same token can't both rotate it. */
  @Lock(LockModeType.PESSIMISTIC_WRITE)
  @Query("select t from RefreshToken t where t.tokenHash = :hash")
  Optional<RefreshToken> findByHashForUpdate(String hash);

  /** Revoke every still-active token of one sign-in session. */
  @Modifying
  @Query("""
      update RefreshToken t set t.revokedAt = :now, t.revokedReason = :reason
      where t.familyId = :familyId and t.revokedAt is null""")
  int revokeFamily(UUID familyId, RefreshToken.RevokedReason reason, Instant now);
}
