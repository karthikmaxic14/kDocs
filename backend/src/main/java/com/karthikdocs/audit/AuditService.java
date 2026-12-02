package com.karthikdocs.audit;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonRawValue;
import com.karthikdocs.organization.OrgRole;
import com.karthikdocs.permission.PermissionService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * The audit trail: who did what, scoped to an organization. Records join the
 * caller's transaction, so an action and its audit row commit (or roll back) together.
 */
@Service
public class AuditService {

  /** One audit entry as the API shows it; details is the stored JSON object. */
  public record AuditEntry(UUID id, UUID userId, String userEmail, String action, String resourceType, UUID resourceId,
      @JsonRawValue String details, Instant createdAt) {}

  private final JdbcTemplate jdbc;
  private final JsonMapper json;
  private final PermissionService permissions;
  private final Clock clock;

  public AuditService(JdbcTemplate jdbc, JsonMapper json, PermissionService permissions, Clock clock) {
    this.jdbc = jdbc;
    this.json = json;
    this.permissions = permissions;
    this.clock = clock;
  }

  @Transactional
  public void record(UUID organizationId, UUID userId, String action, String resourceType, UUID resourceId,
      Map<String, ?> details) {
    jdbc.update("""
        insert into audit_logs (organization_id, user_id, action, resource_type, resource_id, details, created_at)
        values (?, ?, ?, ?, ?, ?::jsonb, ?)""",
        organizationId, userId, action, resourceType, resourceId,
        json.writeValueAsString(details == null ? Map.of() : details), Timestamp.from(clock.instant()));
  }

  /** The newest entries of an organization: owners and admins only. */
  @Transactional(readOnly = true)
  public List<AuditEntry> recent(UUID organizationId, UUID userId, int limit) {
    permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_ADMIN);
    return jdbc.query("""
        select a.id, a.user_id, u.email, a.action, a.resource_type, a.resource_id, a.details::text, a.created_at
        from audit_logs a left join users u on u.id = a.user_id
        where a.organization_id = ? order by a.created_at desc, a.id limit ?""",
        (rs, i) -> new AuditEntry(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getString(3),
            rs.getString(4), rs.getString(5), rs.getObject(6, UUID.class), rs.getString(7),
            rs.getTimestamp(8).toInstant()),
        organizationId, Math.max(1, Math.min(limit, 500)));
  }
}
