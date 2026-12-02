package com.karthikdocs.organization;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import com.karthikdocs.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Milestone 3 acceptance (HANDOVER §5, §12): registration builds a tenant in
 * one transaction; users only ever reach organizations and workspaces they
 * belong to; roles are enforced; the database itself refuses cross-tenant
 * memberships.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "app.auth.rate-limit.login-per-ip=10000",
    "app.auth.rate-limit.register-per-ip=10000",
    "app.auth.jwt-secret=test-secret-0123456789-abcdefghijklmnopqrstuvwxyz"})
class TenantIntegrationTests {

  private static final String PASSWORD = "correct-horse-battery";
  private static final JsonMapper JSON = JsonMapper.builder().build();

  @DynamicPropertySource
  static void database(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;

  private final HttpClient http = HttpClient.newHttpClient();

  /** A signed-up, signed-in user and the tenant registration made for them. */
  record Account(String token, UUID userId, UUID orgId, UUID workspaceId, String email) {}

  private record Res(int status, JsonNode body, String raw) {}

  private Res call(String method, String path, String token, String json) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path))
        .header("Accept", "application/json")
        .method(method, json == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json));
    if (json != null) b.header("Content-Type", "application/json");
    if (token != null) b.header("Authorization", "Bearer " + token);
    HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    JsonNode body = r.body() == null || r.body().isBlank() ? null : JSON.readTree(r.body());
    return new Res(r.statusCode(), body, r.body());
  }

  private Account signUp(String organizationName) throws Exception {
    String email = "u-" + UUID.randomUUID() + "@example.com";
    String org = organizationName == null ? "" : ",\"organizationName\":\"" + organizationName + "\"";
    Res reg = call("POST", "/api/v1/auth/register", null,
        "{\"firstName\":\"Asha\",\"lastName\":\"Rao\",\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"" + org + "}");
    assertThat(reg.status()).as(reg.raw()).isEqualTo(201);
    Res login = call("POST", "/api/v1/auth/login", null, "{\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"}");
    assertThat(login.status()).isEqualTo(200);
    return new Account(login.body().get("accessToken").asString(),
        UUID.fromString(reg.body().get("user").get("id").asString()),
        UUID.fromString(reg.body().get("organization").get("id").asString()),
        UUID.fromString(reg.body().get("workspace").get("id").asString()), email);
  }

  /** Make {@code who} a plain member of {@code orgId} (invitations come in a later milestone). */
  private void addOrgMember(UUID orgId, UUID who, String role) {
    jdbc.update("insert into organization_members (organization_id, user_id, role) values (?, ?, ?)", orgId, who, role);
  }

  private void addWorkspaceMember(UUID workspaceId, UUID orgId, UUID who, String role) {
    jdbc.update("insert into workspace_members (workspace_id, organization_id, user_id, role) values (?, ?, ?, ?)",
        workspaceId, orgId, who, role);
  }

  private static List<String> names(JsonNode array) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.get("name").asString()));
    return out;
  }

  // ── registration ─────────────────────────────────────────────────────

  @Test
  void registrationCreatesTheUsersOrganizationAndDefaultWorkspace() throws Exception {
    Account a = signUp("Acme Consulting");
    assertThat(jdbc.queryForObject("select role from organization_members where organization_id = ? and user_id = ?",
        String.class, a.orgId(), a.userId())).isEqualTo("OWNER");
    assertThat(jdbc.queryForObject("select name from workspaces where id = ? and organization_id = ?",
        String.class, a.workspaceId(), a.orgId())).isEqualTo("General");
    assertThat(jdbc.queryForObject("select role from workspace_members where workspace_id = ? and user_id = ?",
        String.class, a.workspaceId(), a.userId())).isEqualTo("WORKSPACE_ADMIN");

    Res me = call("GET", "/api/v1/auth/me", a.token(), null);
    assertThat(me.status()).isEqualTo(200);
    JsonNode org = me.body().get("organizations").get(0);
    assertThat(org.get("name").asString()).isEqualTo("Acme Consulting");
    assertThat(org.get("slug").asString()).startsWith("acme-consulting");
    assertThat(org.get("role").asString()).isEqualTo("OWNER");
    assertThat(names(org.get("workspaces"))).containsExactly("General");
  }

  @Test
  void organizationNameIsOptional() throws Exception {
    Account a = signUp(null);
    Res org = call("GET", "/api/v1/organizations/" + a.orgId(), a.token(), null);
    assertThat(org.body().get("name").asString()).isEqualTo("Asha's organization");
  }

  @Test
  void failedRegistrationLeavesNothingBehind() throws Exception {
    Account a = signUp("Original Org");
    String marker = "Should Not Exist " + UUID.randomUUID();
    Res dup = call("POST", "/api/v1/auth/register", null, "{\"firstName\":\"X\",\"lastName\":\"Y\",\"email\":\"" + a.email()
        + "\",\"password\":\"" + PASSWORD + "\",\"organizationName\":\"" + marker + "\"}");
    assertThat(dup.status()).isEqualTo(409);
    assertThat(jdbc.queryForObject("select count(*) from organizations where name = ?", Integer.class, marker)).isZero();
  }

  // ── tenant isolation ─────────────────────────────────────────────────

  @Test
  void otherTenantsOrganizationsAndWorkspacesLookLikeTheyDontExist() throws Exception {
    Account alice = signUp("Alice Org");
    Account mallory = signUp("Mallory Org");
    for (String path : List.of(
        "/api/v1/organizations/" + alice.orgId(),
        "/api/v1/organizations/" + alice.orgId() + "/members",
        "/api/v1/organizations/" + alice.orgId() + "/workspaces",
        "/api/v1/workspaces/" + alice.workspaceId(),
        "/api/v1/workspaces/" + alice.workspaceId() + "/members")) {
      Res r = call("GET", path, mallory.token(), null);
      assertThat(r.status()).as(path).isEqualTo(404);
      assertThat(r.body().get("code").asString()).endsWith("_not_found");
    }
    /* Same answer as for an id that doesn't exist at all: existence isn't revealed. */
    Res random = call("GET", "/api/v1/organizations/" + UUID.randomUUID(), mallory.token(), null);
    Res foreign = call("GET", "/api/v1/organizations/" + alice.orgId(), mallory.token(), null);
    assertThat(random.body().get("detail")).isEqualTo(foreign.body().get("detail"));

    assertThat(call("PATCH", "/api/v1/organizations/" + alice.orgId(), mallory.token(), "{\"name\":\"Pwned\"}").status()).isEqualTo(404);
    assertThat(call("POST", "/api/v1/organizations/" + alice.orgId() + "/workspaces", mallory.token(), "{\"name\":\"Pwned\"}").status()).isEqualTo(404);
    assertThat(call("PATCH", "/api/v1/workspaces/" + alice.workspaceId(), mallory.token(), "{\"name\":\"Pwned\"}").status()).isEqualTo(404);
    assertThat(jdbc.queryForObject("select name from organizations where id = ?", String.class, alice.orgId())).isEqualTo("Alice Org");

    /* Mallory's own lists never include Alice's things. */
    assertThat(names(call("GET", "/api/v1/organizations", mallory.token(), null).body())).containsExactly("Mallory Org");
  }

  @Test
  void signedOutCallsAreRejected() throws Exception {
    Account a = signUp("Any Org");
    assertThat(call("GET", "/api/v1/organizations", null, null).status()).isEqualTo(401);
    assertThat(call("GET", "/api/v1/workspaces/" + a.workspaceId(), null, null).status()).isEqualTo(401);
  }

  @Test
  void theDatabaseRefusesWorkspaceMembershipsAcrossOrganizations() throws Exception {
    Account alice = signUp("Alice Two");
    Account bob = signUp("Bob Two");
    /* Bob isn't in Alice's organization … */
    assertThatThrownBy(() -> addWorkspaceMember(alice.workspaceId(), alice.orgId(), bob.userId(), "EDITOR"))
        .isInstanceOf(DataIntegrityViolationException.class);
    /* … and Alice's workspace can't be filed under Bob's organization. */
    addOrgMember(bob.orgId(), alice.userId(), "ORG_MEMBER");
    assertThatThrownBy(() -> addWorkspaceMember(alice.workspaceId(), bob.orgId(), alice.userId(), "EDITOR"))
        .isInstanceOf(DataIntegrityViolationException.class);
  }

  // ── roles ────────────────────────────────────────────────────────────

  @Test
  void ownersManageTheirOrganizationAndWorkspaces() throws Exception {
    Account owner = signUp("Studio Nine");
    Res created = call("POST", "/api/v1/organizations/" + owner.orgId() + "/workspaces", owner.token(), "{\"name\":\"Contracts\"}");
    assertThat(created.status()).isEqualTo(201);
    assertThat(created.body().get("role").asString()).isEqualTo("WORKSPACE_ADMIN");

    assertThat(names(call("GET", "/api/v1/organizations/" + owner.orgId() + "/workspaces", owner.token(), null).body()))
        .containsExactly("Contracts", "General");

    Res renamedOrg = call("PATCH", "/api/v1/organizations/" + owner.orgId(), owner.token(), "{\"name\":\"Studio Ten\"}");
    assertThat(renamedOrg.body().get("name").asString()).isEqualTo("Studio Ten");
    assertThat(renamedOrg.body().get("slug").asString()).startsWith("studio-nine");   // slugs don't change

    UUID wsId = UUID.fromString(created.body().get("id").asString());
    Res renamedWs = call("PATCH", "/api/v1/workspaces/" + wsId, owner.token(), "{\"name\":\"Legal\"}");
    assertThat(renamedWs.status()).isEqualTo(200);
    assertThat(renamedWs.body().get("name").asString()).isEqualTo("Legal");

    Res members = call("GET", "/api/v1/organizations/" + owner.orgId() + "/members", owner.token(), null);
    assertThat(members.body().get(0).get("email").asString()).isEqualTo(owner.email());
    assertThat(members.raw()).doesNotContainIgnoringCase("password");
  }

  @Test
  void plainMembersSeeOnlyTheirWorkspacesAndCantAdminister() throws Exception {
    Account owner = signUp("Northwind");
    Account member = signUp("Member Home");
    addOrgMember(owner.orgId(), member.userId(), "ORG_MEMBER");

    assertThat(call("GET", "/api/v1/organizations/" + owner.orgId(), member.token(), null).body().get("role").asString())
        .isEqualTo("ORG_MEMBER");
    assertThat(call("GET", "/api/v1/organizations/" + owner.orgId() + "/workspaces", member.token(), null).body()).isEmpty();
    assertThat(call("GET", "/api/v1/workspaces/" + owner.workspaceId(), member.token(), null).status()).isEqualTo(404);

    Res noCreate = call("POST", "/api/v1/organizations/" + owner.orgId() + "/workspaces", member.token(), "{\"name\":\"Mine\"}");
    assertThat(noCreate.status()).isEqualTo(403);
    assertThat(noCreate.body().get("code").asString()).isEqualTo("forbidden");
    assertThat(call("PATCH", "/api/v1/organizations/" + owner.orgId(), member.token(), "{\"name\":\"X\"}").status()).isEqualTo(403);

    addWorkspaceMember(owner.workspaceId(), owner.orgId(), member.userId(), "VIEWER");
    Res visible = call("GET", "/api/v1/organizations/" + owner.orgId() + "/workspaces", member.token(), null);
    assertThat(names(visible.body())).containsExactly("General");
    assertThat(visible.body().get(0).get("role").asString()).isEqualTo("VIEWER");
    assertThat(call("GET", "/api/v1/workspaces/" + owner.workspaceId(), member.token(), null).status()).isEqualTo(200);
    assertThat(call("PATCH", "/api/v1/workspaces/" + owner.workspaceId(), member.token(), "{\"name\":\"X\"}").status()).isEqualTo(403);

    /* /me now lists both organizations, each with only what this user can see. */
    JsonNode orgs = call("GET", "/api/v1/auth/me", member.token(), null).body().get("organizations");
    assertThat(names(orgs)).containsExactlyInAnyOrder("Member Home", "Northwind");
  }

  @Test
  void slugsStayUniqueAndNamesAreValidated() throws Exception {
    Account a = signUp("Slug Test Co");
    Res first = call("POST", "/api/v1/organizations", a.token(), "{\"name\":\"Ünïcode & Co!\"}");
    Res second = call("POST", "/api/v1/organizations", a.token(), "{\"name\":\"Ünïcode & Co!\"}");
    assertThat(first.status()).isEqualTo(201);
    String s1 = first.body().get("slug").asString();
    String s2 = second.body().get("slug").asString();
    assertThat(s1).matches("[a-z0-9-]+").startsWith("unicode-co");
    assertThat(s2).isNotEqualTo(s1).startsWith(s1.replaceAll("-\\d+$", ""));

    Res blank = call("POST", "/api/v1/organizations", a.token(), "{\"name\":\"  \"}");
    assertThat(blank.status()).isEqualTo(400);
    assertThat(blank.body().get("code").asString()).isEqualTo("validation_failed");
  }
}
