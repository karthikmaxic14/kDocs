package com.karthikdocs.organization;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface OrganizationRepository extends JpaRepository<Organization, UUID> {

  boolean existsBySlug(String slug);

  /** Organizations the user is an active member of, with their role, by name. */
  @Query("""
      select o, m.role from Organization o join OrganizationMember m on m.organizationId = o.id
      where m.userId = :userId and m.status = 'ACTIVE' and o.status = 'ACTIVE'
      order by lower(o.name), o.createdAt""")
  List<Object[]> findForUser(UUID userId);
}
