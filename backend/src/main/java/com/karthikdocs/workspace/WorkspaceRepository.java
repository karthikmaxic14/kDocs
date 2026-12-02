package com.karthikdocs.workspace;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface WorkspaceRepository extends JpaRepository<Workspace, UUID> {

  @Query("select w from Workspace w where w.organizationId = :organizationId order by lower(w.name), w.createdAt")
  List<Workspace> findAllInOrganization(UUID organizationId);

  /** Workspaces of one organization that the user is a direct member of, with their role. */
  @Query("""
      select w, m.role from Workspace w join WorkspaceMember m on m.workspaceId = w.id
      where w.organizationId = :organizationId and m.userId = :userId
      order by lower(w.name), w.createdAt""")
  List<Object[]> findMemberWorkspaces(UUID organizationId, UUID userId);
}
