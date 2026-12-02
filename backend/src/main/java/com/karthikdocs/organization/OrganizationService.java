package com.karthikdocs.organization;

import java.text.Normalizer;
import java.time.Clock;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

import com.karthikdocs.organization.OrganizationDtos.OrganizationMemberResponse;
import com.karthikdocs.organization.OrganizationDtos.OrganizationOverview;
import com.karthikdocs.organization.OrganizationDtos.OrganizationResponse;
import com.karthikdocs.audit.AuditService;
import com.karthikdocs.permission.PermissionService;
import com.karthikdocs.user.User;
import com.karthikdocs.workspace.Workspace;
import com.karthikdocs.workspace.WorkspaceService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class OrganizationService {

  /** Every new organization starts with one workspace, so there's somewhere to put documents. */
  public static final String DEFAULT_WORKSPACE_NAME = "General";

  /** What creating an organization made. */
  public record Created(Organization organization, Workspace workspace) {}

  private final OrganizationRepository organizations;
  private final OrganizationMemberRepository members;
  private final WorkspaceService workspaces;
  private final PermissionService permissions;
  private final Clock clock;
  private final AuditService audit;

  public OrganizationService(OrganizationRepository organizations, OrganizationMemberRepository members,
      WorkspaceService workspaces, PermissionService permissions, AuditService audit, Clock clock) {
    this.organizations = organizations;
    this.members = members;
    this.workspaces = workspaces;
    this.permissions = permissions;
    this.clock = clock;
    this.audit = audit;
  }

  /** A new organization owned by {@code owner}, with a default workspace they administer. One transaction. */
  @Transactional
  public Created createWithOwner(User owner, String name) {
    String clean = name.trim();
    Organization org = organizations.saveAndFlush(new Organization(clean, uniqueSlug(clean), clock.instant()));
    members.saveAndFlush(new OrganizationMember(org.getId(), owner.getId(), OrgRole.OWNER, clock.instant()));
    Workspace ws = workspaces.createWithAdmin(org.getId(), DEFAULT_WORKSPACE_NAME, owner.getId());
    audit.record(org.getId(), owner.getId(), "organization.created", "organization", org.getId(), java.util.Map.of("name", org.getName()));
    return new Created(org, ws);
  }

  @Transactional(readOnly = true)
  public List<OrganizationResponse> listFor(UUID userId) {
    return organizations.findForUser(userId).stream()
        .map(row -> OrganizationResponse.of((Organization) row[0], (OrgRole) row[1])).toList();
  }

  /** Everything the signed-in user can reach: organizations and their visible workspaces. */
  @Transactional(readOnly = true)
  public List<OrganizationOverview> overviewFor(UUID userId) {
    return listFor(userId).stream()
        .map(o -> new OrganizationOverview(o.id(), o.name(), o.slug(), o.role(), workspaces.visibleIn(o.id(), userId)))
        .toList();
  }

  @Transactional(readOnly = true)
  public OrganizationResponse get(UUID organizationId, UUID userId) {
    OrgRole role = permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_MEMBER);
    return OrganizationResponse.of(organizations.findById(organizationId).orElseThrow(), role);
  }

  @Transactional
  public OrganizationResponse rename(UUID organizationId, String name, UUID userId) {
    OrgRole role = permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_ADMIN);
    Organization org = organizations.findById(organizationId).orElseThrow();
    org.rename(name.trim(), clock.instant());   // the slug stays: links keep working
    audit.record(organizationId, userId, "organization.renamed", "organization", organizationId, java.util.Map.of("name", org.getName()));
    return OrganizationResponse.of(organizations.saveAndFlush(org), role);
  }

  @Transactional(readOnly = true)
  public List<OrganizationMemberResponse> members(UUID organizationId, UUID userId) {
    permissions.requireOrgRole(userId, organizationId, OrgRole.ORG_MEMBER);
    return members.findMembersWithUsers(organizationId).stream()
        .map(row -> OrganizationMemberResponse.of((OrganizationMember) row[0], (User) row[1])).toList();
  }

  /** "Acme Ltd." → "acme-ltd", then "acme-ltd-2", … if taken. */
  String uniqueSlug(String name) {
    String base = Normalizer.normalize(name, Normalizer.Form.NFKD).replaceAll("\\p{M}", "")
        .toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("(^-+|-+$)", "");
    if (base.isEmpty()) base = "org";
    if (base.length() > 50) base = base.substring(0, 50).replaceAll("-+$", "");
    String slug = base;
    for (int n = 2; organizations.existsBySlug(slug); n++) slug = base + "-" + n;
    return slug;
  }
}
