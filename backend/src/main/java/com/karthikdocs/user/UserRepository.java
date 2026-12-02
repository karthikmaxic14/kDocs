package com.karthikdocs.user;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface UserRepository extends JpaRepository<User, UUID> {

  /** Case-insensitive, matching the unique index on lower(email). */
  @Query("select u from User u where lower(u.email) = lower(:email)")
  Optional<User> findByEmailIgnoreCase(String email);

  @Query("select count(u) > 0 from User u where lower(u.email) = lower(:email)")
  boolean existsByEmailIgnoreCase(String email);
}
