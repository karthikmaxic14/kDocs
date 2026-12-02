package com.karthikdocs.workspace;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface WorkspaceMemberRepository extends JpaRepository<WorkspaceMember, UUID> {

  Optional<WorkspaceMember> findByWorkspaceIdAndUserId(UUID workspaceId, UUID userId);

  @Query("""
      select m, u from WorkspaceMember m join com.karthikdocs.user.User u on u.id = m.userId
      where m.workspaceId = :workspaceId order by m.createdAt""")
  List<Object[]> findMembersWithUsers(UUID workspaceId);
}
