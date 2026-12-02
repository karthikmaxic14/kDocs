package com.karthikdocs.audit;

import java.util.List;
import java.util.UUID;

import com.karthikdocs.audit.AuditService.AuditEntry;
import com.karthikdocs.security.CurrentUser;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** GET /api/v1/organizations/{id}/audit-log — newest first; organization owners and admins. */
@RestController
public class AuditController {

  private final AuditService audit;
  private final CurrentUser currentUser;

  public AuditController(AuditService audit, CurrentUser currentUser) {
    this.audit = audit;
    this.currentUser = currentUser;
  }

  @GetMapping("/api/v1/organizations/{organizationId}/audit-log")
  public List<AuditEntry> recent(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID organizationId,
      @RequestParam(defaultValue = "100") int limit) {
    return audit.recent(organizationId, currentUser.id(jwt), limit);
  }
}
