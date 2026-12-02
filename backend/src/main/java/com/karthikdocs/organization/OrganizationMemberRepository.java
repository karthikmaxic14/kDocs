package com.karthikdocs.organization;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface OrganizationMemberRepository extends JpaRepository<OrganizationMember, UUID> {

  @Query("""
      select m from OrganizationMember m join Organization o on o.id = m.organizationId
      where m.organizationId = :organizationId and m.userId = :userId
        and m.status = 'ACTIVE' and o.status = 'ACTIVE'""")
  Optional<OrganizationMember> findActive(UUID organizationId, UUID userId);

  /** Members with their user details, for the members list. */
  @Query("""
      select m, u from OrganizationMember m join com.karthikdocs.user.User u on u.id = m.userId
      where m.organizationId = :organizationId and m.status = 'ACTIVE'
      order by m.joinedAt""")
  List<Object[]> findMembersWithUsers(UUID organizationId);
}
