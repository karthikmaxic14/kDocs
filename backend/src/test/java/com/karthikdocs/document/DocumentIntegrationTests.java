package com.karthikdocs.document;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

import com.karthikdocs.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Milestone 4 acceptance (HANDOVER §7, §12): documents persist the editor's
 * draft unchanged; saves are revision-checked and never overwrite newer
 * content; other tenants can't reach documents even by id; soft delete,
 * duplicate, versions and audit work. Also pins the contract the editor's
 * ApiStorageAdapter relies on (GET → { revision, content }; PUT with If-Match).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "app.auth.rate-limit.login-per-ip=10000",
    "app.auth.rate-limit.register-per-ip=10000",
    "app.auth.jwt-secret=test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
    "app.documents.max-content-bytes=200000"})
class DocumentIntegrationTests {

  private static final String PASSWORD = "correct-horse-battery";
  private static final JsonMapper JSON = JsonMapper.builder().build();
  /** A draft shaped like the editor's, with the awkward bits: unicode, markup, nested objects, numbers, nulls. */
  private static final String DRAFT = """
      {"name":"Offer – Asha “AR” Rao","pageSize":"A4","margin":1,"ml":1.25,"mr":0.75,"iv":11,
       "html":"<p class=\\"kwx-w\\" data-sp=\\"0,160,276,auto\\">Dear ${Customer name}, ₹ 1,200.50 — ünïcödé ✓</p>",
       "hfOn":{"header":true,"footer":false},"firstDiff":false,"headerHtml":"<div class=\\"kwx-hf\\">Logo</div>",
       "pageBorder":null,"variables":["Invoice","Customer name"],"at":1795900000000}""";

  @DynamicPropertySource
  static void database(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;

  private final HttpClient http = HttpClient.newHttpClient();

  record Account(String token, UUID userId, UUID orgId, UUID workspaceId) {}

  record Res(int status, JsonNode body, String raw, HttpResponse<String> response) {
    String etag() { return response.headers().firstValue("ETag").orElse(null); }
  }

  private Res call(String method, String path, String token, String json, String... headers) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path))
        .header("Accept", "application/json")
        .method(method, json == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json));
    if (json != null) b.header("Content-Type", "application/json");
    if (token != null) b.header("Authorization", "Bearer " + token);
    for (int i = 0; i + 1 < headers.length; i += 2) b.header(headers[i], headers[i + 1]);
    HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    JsonNode body = r.body() == null || r.body().isBlank() ? null : JSON.readTree(r.body());
    return new Res(r.statusCode(), body, r.body(), r);
  }

  private Account signUp() throws Exception {
    String email = "d-" + UUID.randomUUID() + "@example.com";
    Res reg = call("POST", "/api/v1/auth/register", null,
        "{\"firstName\":\"Asha\",\"lastName\":\"Rao\",\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"}");
    Res login = call("POST", "/api/v1/auth/login", null, "{\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"}");
    return new Account(login.body().get("accessToken").asString(),
        UUID.fromString(reg.body().get("user").get("id").asString()),
        UUID.fromString(reg.body().get("organization").get("id").asString()),
        UUID.fromString(reg.body().get("workspace").get("id").asString()));
  }

  private UUID createDoc(Account a, String name, String content) throws Exception {
    Res r = call("POST", "/api/v1/workspaces/" + a.workspaceId() + "/documents", a.token(),
        "{\"name\":\"" + name + "\"" + (content == null ? "" : ",\"content\":" + content) + "}");
    assertThat(r.status()).as(r.raw()).isEqualTo(201);
    return UUID.fromString(r.body().get("id").asString());
  }

  private Res save(Account a, UUID doc, String ifMatch, String content) throws Exception {
    return ifMatch == null
        ? call("PUT", "/api/v1/documents/" + doc + "/content", a.token(), "{\"content\":" + content + "}")
        : call("PUT", "/api/v1/documents/" + doc + "/content", a.token(), "{\"content\":" + content + "}", "If-Match", ifMatch);
  }

  /** The sample draft with different body HTML. */
  private static String withHtml(String html) {
    tools.jackson.databind.node.ObjectNode d = (tools.jackson.databind.node.ObjectNode) JSON.readTree(DRAFT);
    d.put("html", html);
    return JSON.writeValueAsString(d);
  }

  // ── create, read, list ───────────────────────────────────────────────

  @Test
  void newDocumentsStartEmptyNotWithTheEditorsSample() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Blank letter", null);
    Res r = call("GET", "/api/v1/documents/" + id, a.token(), null);
    assertThat(r.status()).isEqualTo(200);
    assertThat(r.etag()).isEqualTo("\"1\"");
    assertThat(r.body().get("revision").asLong()).isEqualTo(1);
    assertThat(r.body().get("role").asString()).isEqualTo("WORKSPACE_ADMIN");
    assertThat(r.body().get("content").get("name").asString()).isEqualTo("Blank letter");
    assertThat(r.body().get("content").get("html").asString()).isEqualTo("<p><br></p>");
  }

  @Test
  void theDraftComesBackExactlyAsSaved() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Offer", DRAFT);
    JsonNode back = call("GET", "/api/v1/documents/" + id, a.token(), null).body().get("content");
    assertThat(back).isEqualTo(JSON.readTree(DRAFT));
  }

  @Test
  void listShowsLiveDocumentsNewestFirstWithSearchAndPaging() throws Exception {
    Account a = signUp();
    createDoc(a, "Alpha plan", null);
    createDoc(a, "Beta budget", null);
    UUID third = createDoc(a, "Gamma plan", null);
    Res all = call("GET", "/api/v1/workspaces/" + a.workspaceId() + "/documents", a.token(), null);
    assertThat(all.body().get("total").asLong()).isEqualTo(3);
    assertThat(all.body().get("items").get(0).get("id").asString()).isEqualTo(third.toString());
    assertThat(all.raw()).doesNotContain("\"content\"");

    Res plans = call("GET", "/api/v1/workspaces/" + a.workspaceId() + "/documents?q=PLAN", a.token(), null);
    assertThat(plans.body().get("total").asLong()).isEqualTo(2);

    Res page = call("GET", "/api/v1/workspaces/" + a.workspaceId() + "/documents?size=2&page=1", a.token(), null);
    assertThat(page.body().get("items").size()).isEqualTo(1);
    assertThat(page.body().get("total").asLong()).isEqualTo(3);
  }

  // ── saving with revisions ────────────────────────────────────────────

  @Test
  void savesMoveTheRevisionOnAndKeepTheNameInStep() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Draft", null);
    Res s = save(a, id, "\"1\"", DRAFT);
    assertThat(s.status()).as(s.raw()).isEqualTo(200);
    assertThat(s.body().get("revision").asLong()).isEqualTo(2);
    assertThat(s.etag()).isEqualTo("\"2\"");

    Res r = call("GET", "/api/v1/documents/" + id, a.token(), null);
    assertThat(r.body().get("content")).isEqualTo(JSON.readTree(DRAFT));
    assertThat(r.body().get("name").asString()).isEqualTo("Offer – Asha “AR” Rao");   // the editor's title
  }

  @Test
  void aStaleSaveIsRefusedAndNeverOverwritesNewerContent() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Shared", null);
    assertThat(save(a, id, "\"1\"", withHtml("<p>first</p>")).status()).isEqualTo(200);   // → revision 2

    Res stale = save(a, id, "\"1\"", withHtml("<p>stale</p>"));
    assertThat(stale.status()).isEqualTo(409);
    assertThat(stale.body().get("code").asString()).isEqualTo("revision_conflict");
    assertThat(stale.body().get("currentRevision").asLong()).isEqualTo(2);
    assertThat(call("GET", "/api/v1/documents/" + id, a.token(), null).body().get("content").get("html").asString())
        .isEqualTo("<p>first</p>");
  }

  @Test
  void aSaveWithoutTheRevisionIsRefused() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Doc", null);
    Res r = save(a, id, null, DRAFT);
    assertThat(r.status()).isEqualTo(428);
    assertThat(r.body().get("code").asString()).isEqualTo("revision_required");
  }

  @Test
  void twoSimultaneousSavesFromOneRevisionCantBothWin() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Race", null);
    List<CompletableFuture<Res>> racers = new ArrayList<>();
    for (int i = 0; i < 6; i++) {
      String html = "<p>writer " + i + "</p>";
      racers.add(CompletableFuture.supplyAsync(() -> {
        try { return save(a, id, "\"1\"", withHtml(html)); } catch (Exception e) { throw new RuntimeException(e); }
      }));
    }
    List<Integer> codes = racers.stream().map(CompletableFuture::join).map(Res::status).toList();
    assertThat(codes.stream().filter(c -> c == 200).count()).isEqualTo(1);
    assertThat(codes.stream().filter(c -> c == 409).count()).isEqualTo(5);
    assertThat(call("GET", "/api/v1/documents/" + id, a.token(), null).body().get("revision").asLong()).isEqualTo(2);
  }

  @Test
  void contentMustBeAnObjectAndWithinTheSizeLimit() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Limits", null);
    Res notObject = call("PUT", "/api/v1/documents/" + id + "/content", a.token(), "{\"content\":[1,2]}", "If-Match", "\"1\"");
    assertThat(notObject.status()).isEqualTo(400);
    assertThat(notObject.body().get("code").asString()).isEqualTo("content_invalid");

    Res tooBig = save(a, id, "\"1\"", withHtml("x".repeat(250_000)));
    assertThat(tooBig.status()).isEqualTo(413);
    assertThat(tooBig.body().get("code").asString()).isEqualTo("content_too_large");
    assertThat(tooBig.body().get("maxBytes").asLong()).isEqualTo(200_000);
  }

  // ── tenants and roles ────────────────────────────────────────────────

  @Test
  void otherTenantsCantReachADocumentEvenWithItsId() throws Exception {
    Account alice = signUp();
    Account mallory = signUp();
    UUID id = createDoc(alice, "Private", DRAFT);
    for (Res r : List.of(
        call("GET", "/api/v1/documents/" + id, mallory.token(), null),
        save(mallory, id, "\"1\"", withHtml("<p>pwned</p>")),
        call("PATCH", "/api/v1/documents/" + id, mallory.token(), "{\"name\":\"pwned\"}"),
        call("POST", "/api/v1/documents/" + id + "/duplicate", mallory.token(), null),
        call("DELETE", "/api/v1/documents/" + id, mallory.token(), null),
        call("GET", "/api/v1/documents/" + id + "/versions", mallory.token(), null),
        call("POST", "/api/v1/documents/" + id + "/versions", mallory.token(), "{}"))) {
      assertThat(r.status()).as(r.raw()).isEqualTo(404);
      assertThat(r.body().get("code").asString()).isEqualTo("document_not_found");
    }
    assertThat(call("GET", "/api/v1/workspaces/" + alice.workspaceId() + "/documents", mallory.token(), null).status()).isEqualTo(404);
    assertThat(call("POST", "/api/v1/workspaces/" + alice.workspaceId() + "/documents", mallory.token(), "{\"name\":\"x\"}").status()).isEqualTo(404);
    Res mine = call("GET", "/api/v1/documents/" + id, alice.token(), null);
    assertThat(mine.body().get("revision").asLong()).isEqualTo(1);
    assertThat(mine.body().get("content")).isEqualTo(JSON.readTree(DRAFT));
  }

  @Test
  void viewersCanReadButNotChange() throws Exception {
    Account owner = signUp();
    Account viewer = signUp();
    jdbc.update("insert into organization_members (organization_id, user_id, role) values (?, ?, 'ORG_MEMBER')", owner.orgId(), viewer.userId());
    jdbc.update("insert into workspace_members (workspace_id, organization_id, user_id, role) values (?, ?, ?, 'VIEWER')",
        owner.workspaceId(), owner.orgId(), viewer.userId());
    UUID id = createDoc(owner, "Read only", null);

    Res read = call("GET", "/api/v1/documents/" + id, viewer.token(), null);
    assertThat(read.status()).isEqualTo(200);
    assertThat(read.body().get("role").asString()).isEqualTo("VIEWER");
    Res write = save(viewer, id, "\"1\"", DRAFT);
    assertThat(write.status()).isEqualTo(403);
    assertThat(write.body().get("code").asString()).isEqualTo("forbidden");
    assertThat(call("DELETE", "/api/v1/documents/" + id, viewer.token(), null).status()).isEqualTo(403);
    assertThat(call("POST", "/api/v1/workspaces/" + owner.workspaceId() + "/documents", viewer.token(), "{\"name\":\"x\"}").status()).isEqualTo(403);
  }

  // ── rename, duplicate, delete ────────────────────────────────────────

  @Test
  void renameAlsoRenamesTheDraftAndIsANewRevision() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Old name", null);
    Res r = call("PATCH", "/api/v1/documents/" + id, a.token(), "{\"name\":\"New name\"}");
    assertThat(r.body().get("name").asString()).isEqualTo("New name");
    assertThat(r.body().get("content").get("name").asString()).isEqualTo("New name");
    assertThat(r.body().get("revision").asLong()).isEqualTo(2);
    assertThat(save(a, id, "\"1\"", DRAFT).status()).isEqualTo(409);   // an editor still on revision 1 can't put the old name back
  }

  @Test
  void duplicateCopiesTheContentUnderANewName() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Template", DRAFT);
    Res copy = call("POST", "/api/v1/documents/" + id + "/duplicate", a.token(), null);
    assertThat(copy.status()).isEqualTo(201);
    assertThat(copy.body().get("id").asString()).isNotEqualTo(id.toString());
    assertThat(copy.body().get("name").asString()).isEqualTo("Copy of Template");
    assertThat(copy.body().get("revision").asLong()).isEqualTo(1);
    assertThat(copy.body().get("content").get("html")).isEqualTo(JSON.readTree(DRAFT).get("html"));
    assertThat(copy.body().get("content").get("name").asString()).isEqualTo("Copy of Template");
  }

  @Test
  void deleteIsSoftAndHidesTheDocument() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Old", null);
    assertThat(call("DELETE", "/api/v1/documents/" + id, a.token(), null).status()).isEqualTo(204);
    assertThat(call("GET", "/api/v1/documents/" + id, a.token(), null).status()).isEqualTo(404);
    assertThat(save(a, id, "\"1\"", DRAFT).status()).isEqualTo(404);
    assertThat(call("GET", "/api/v1/workspaces/" + a.workspaceId() + "/documents", a.token(), null).body().get("total").asLong()).isZero();
    assertThat(jdbc.queryForObject("select status from documents where id = ? and deleted_at is not null", String.class, id)).isEqualTo("DELETED");
  }

  // ── versions and audit ───────────────────────────────────────────────

  @Test
  void savesCheckpointAutomaticallyAndNamedVersionsOnRequest() throws Exception {
    Account a = signUp();
    UUID id = createDoc(a, "Versioned", null);
    save(a, id, "\"1\"", withHtml("<p>v2</p>"));        // first save: a checkpoint (none yet)
    save(a, id, "\"2\"", withHtml("<p>v3</p>"));        // within 10 minutes: none
    Res named = call("POST", "/api/v1/documents/" + id + "/versions", a.token(), "{\"summary\":\"Sent to client\"}");
    assertThat(named.status()).isEqualTo(201);

    JsonNode list = call("GET", "/api/v1/documents/" + id + "/versions", a.token(), null).body();
    assertThat(list.size()).isEqualTo(2);
    assertThat(list.get(0).get("kind").asString()).isEqualTo("NAMED");
    assertThat(list.get(0).get("revision").asLong()).isEqualTo(3);
    assertThat(list.get(0).get("changeSummary").asString()).isEqualTo("Sent to client");
    assertThat(list.get(1).get("kind").asString()).isEqualTo("AUTO");
    assertThat(list.get(1).get("revision").asLong()).isEqualTo(2);

    String autoId = list.get(1).get("id").asString();
    Res v = call("GET", "/api/v1/documents/" + id + "/versions/" + autoId, a.token(), null);
    assertThat(v.body().get("content").get("html").asString()).isEqualTo("<p>v2</p>");
  }

  @Test
  void importantActionsAreAuditedForAdminsOnly() throws Exception {
    Account owner = signUp();
    UUID id = createDoc(owner, "Audited", null);
    call("PATCH", "/api/v1/documents/" + id, owner.token(), "{\"name\":\"Audited 2\"}");
    call("DELETE", "/api/v1/documents/" + id, owner.token(), null);

    Res log = call("GET", "/api/v1/organizations/" + owner.orgId() + "/audit-log", owner.token(), null);
    assertThat(log.status()).isEqualTo(200);
    List<String> actions = new ArrayList<>();
    log.body().forEach(e -> actions.add(e.get("action").asString()));
    assertThat(actions).containsSubsequence("document.deleted", "document.renamed", "document.created", "organization.created");
    assertThat(log.body().get(0).get("resourceId").asString()).isEqualTo(id.toString());

    Account member = signUp();
    jdbc.update("insert into organization_members (organization_id, user_id, role) values (?, ?, 'ORG_MEMBER')", owner.orgId(), member.userId());
    assertThat(call("GET", "/api/v1/organizations/" + owner.orgId() + "/audit-log", member.token(), null).status()).isEqualTo(403);
  }
}
