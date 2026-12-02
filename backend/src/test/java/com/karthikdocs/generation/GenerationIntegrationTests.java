package com.karthikdocs.generation;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import com.karthikdocs.support.TestPostgres;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Generating PDFs from data: a run turns each record's pages into a PDF through
 * the renderer (a fake here, that answers "%PDF-" + the HTML it was given) and
 * returns them as one ZIP; only the person who started it can see it; the
 * documents' fonts and pictures are put back inline; bad input is refused.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "app.auth.rate-limit.login-per-ip=10000",
    "app.auth.rate-limit.register-per-ip=10000",
    "app.auth.jwt-secret=test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
    "app.generation.max-records=20",
    "app.generation.max-active-jobs-per-user=5"})
class GenerationIntegrationTests {

  private static final String PASSWORD = "correct-horse-battery";
  private static final JsonMapper JSON = JsonMapper.builder().build();

  /** The fake renderer: records every HTML it gets; "fail" in the HTML → 500. */
  static final List<String> rendered = Collections.synchronizedList(new ArrayList<>());
  static final AtomicInteger renderCalls = new AtomicInteger();
  static volatile boolean rendererDown;
  static final HttpServer fakeRenderer;

  static {
    try {
      fakeRenderer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
      fakeRenderer.createContext("/pdf", ex -> {
        renderCalls.incrementAndGet();
        JsonNode body = JSON.readTree(ex.getRequestBody().readAllBytes());
        String html = body.get("html").asString();
        rendered.add(html);
        byte[] out = html.contains("FAIL-ME") ? "{\"error\":\"render failed\"}".getBytes(StandardCharsets.UTF_8)
            : ("%PDF-fake " + body.get("width").asDouble() + "x" + body.get("height").asDouble() + " " + html).getBytes(StandardCharsets.UTF_8);
        ex.sendResponseHeaders(html.contains("FAIL-ME") ? 500 : 200, out.length);
        ex.getResponseBody().write(out);
        ex.close();
      });
      fakeRenderer.start();
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
    registry.add("app.generation.renderer-url", () -> rendererDown
        ? "http://127.0.0.1:1" : "http://127.0.0.1:" + fakeRenderer.getAddress().getPort());
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;

  private final HttpClient http = HttpClient.newHttpClient();

  record Account(String token, UUID userId, UUID orgId, UUID workspaceId) {}

  record Res(int status, JsonNode body, String raw, HttpResponse<byte[]> response) {}

  @BeforeEach
  void reset() {
    rendered.clear();
  }

  private Res call(String method, String path, String token, String json) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path))
        .method(method, json == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json));
    if (json != null) b.header("Content-Type", "application/json");
    if (token != null) b.header("Authorization", "Bearer " + token);
    HttpResponse<byte[]> r = http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
    String raw = new String(r.body(), StandardCharsets.UTF_8);
    String type = r.headers().firstValue("Content-Type").orElse("");
    JsonNode body = type.contains("json") && !raw.isBlank() ? JSON.readTree(raw) : null;
    return new Res(r.statusCode(), body, raw, r);
  }

  private Account signUp() throws Exception {
    String email = "g-" + UUID.randomUUID() + "@example.com";
    Res reg = call("POST", "/api/v1/auth/register", null,
        "{\"firstName\":\"Asha\",\"lastName\":\"Rao\",\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"}");
    Res login = call("POST", "/api/v1/auth/login", null, "{\"email\":\"" + email + "\",\"password\":\"" + PASSWORD + "\"}");
    return new Account(login.body().get("accessToken").asString(),
        UUID.fromString(reg.body().get("user").get("id").asString()),
        UUID.fromString(reg.body().get("organization").get("id").asString()),
        UUID.fromString(reg.body().get("workspace").get("id").asString()));
  }

  private UUID createDoc(Account a) throws Exception {
    Res r = call("POST", "/api/v1/workspaces/" + a.workspaceId() + "/documents", a.token(), "{\"name\":\"Invoice\"}");
    assertThat(r.status()).as(r.raw).isEqualTo(201);
    return UUID.fromString(r.body().get("id").asString());
  }

  private static final String FONT = "data:font/woff2;base64,d09GMgABAAAAAA==";
  private static final String PICTURE = "data:image/png;base64,iVBORw0KGgo=";

  /** A run request: one record per (fileName, body) pair. */
  private static String request(String name, List<String[]> records, List<String> assets) {
    ObjectNode req = JSON.createObjectNode();
    req.put("name", name);
    req.put("width", 793.7);
    req.put("height", 1122.5);
    req.put("head", "<style>@font-face{font-family:Carlito;src:url(kd-asset:0)}</style>");
    ArrayNode as = req.putArray("assets");
    assets.forEach(as::add);
    ArrayNode rs = req.putArray("records");
    for (String[] r : records) rs.addObject().put("fileName", r[0]).put("body", r[1]);
    return JSON.writeValueAsString(req);
  }

  private JsonNode waitFor(Account a, String id) throws Exception {
    for (int i = 0; i < 200; i++) {
      Res r = call("GET", "/api/v1/generations/" + id, a.token(), null);
      assertThat(r.status()).as(r.raw).isEqualTo(200);
      String s = r.body().get("status").asString();
      if (s.equals("DONE") || s.equals("FAILED")) return r.body();
      Thread.sleep(50);
    }
    throw new AssertionError("run didn't finish");
  }

  private static Map<String, String> unzip(byte[] zip) throws Exception {
    Map<String, String> out = new LinkedHashMap<>();
    try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
      for (ZipEntry e; (e = in.getNextEntry()) != null; ) out.put(e.getName(), new String(in.readAllBytes(), StandardCharsets.UTF_8));
    }
    return out;
  }

  // ── a run ─────────────────────────────────────────────────────────

  @Test
  void thirtyRecordsBecomeThirtyPdfsInOneZip() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    List<String[]> records = new ArrayList<>();
    for (int i = 1; i <= 20; i++) {
      records.add(new String[] {"Invoice " + (1000 + i) + " - Client " + i,
          "<div class=\"kwx\"><p>Bill to Client " + i + "</p><img src=\"kd-asset:1\"></div>"});
    }
    Res start = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("Invoice (20 documents)", records, List.of(FONT, PICTURE)));
    assertThat(start.status()).as(start.raw).isEqualTo(202);
    assertThat(start.response().headers().firstValue("Location")).hasValue("/api/v1/generations/" + start.body().get("id").asString());
    assertThat(start.body().get("total").asInt()).isEqualTo(20);

    JsonNode done = waitFor(a, start.body().get("id").asString());
    assertThat(done.get("status").asString()).isEqualTo("DONE");
    assertThat(done.get("done").asInt()).isEqualTo(20);
    assertThat(done.get("fileName").asString()).isEqualTo("Invoice (20 documents).zip");

    Res file = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/file", a.token(), null);
    assertThat(file.status()).isEqualTo(200);
    assertThat(file.response().headers().firstValue("Content-Type")).hasValue("application/zip");
    assertThat(file.response().headers().firstValue("Content-Disposition").orElse(""))
        .contains("attachment").contains("Invoice (20 documents).zip");
    Map<String, String> pdfs = unzip(file.response().body());
    assertThat(pdfs).hasSize(20).containsKey("Invoice 1001 - Client 1.pdf").containsKey("Invoice 1020 - Client 20.pdf");
    String one = pdfs.get("Invoice 1007 - Client 7.pdf");
    assertThat(one).startsWith("%PDF-fake 793.7x1122.5 <!doctype html>")
        .contains("<title>Invoice 1007 - Client 7</title>")
        .contains("Bill to Client 7")
        .contains("src=\"" + PICTURE + "\"")                 // pictures and fonts put back inline
        .contains("url(" + FONT + ")")
        .doesNotContain("kd-asset:");

    Integer audited = jdbc.queryForObject(
        "select count(*) from audit_logs where action = 'document.generated' and resource_id = ? and (details->>'documents')::int = 20",
        Integer.class, doc);
    assertThat(audited).isEqualTo(1);
  }

  @Test
  void oneRecordGivesOnePdfAndUnsafeNamesAreCleaned() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    Res start = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("Invoice", List.<String[]>of(new String[] {"../../etc/pass:wd \"x\".pdf", "<p>Hi</p>"}), List.of(FONT)));
    JsonNode done = waitFor(a, start.body().get("id").asString());
    assertThat(done.get("fileName").asString()).isEqualTo("etc pass wd x.pdf");
    Res file = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/file", a.token(), null);
    assertThat(file.response().headers().firstValue("Content-Type")).hasValue("application/pdf");
    assertThat(file.raw).startsWith("%PDF-fake").contains("<p>Hi</p>");
  }

  @Test
  void duplicateFileNamesAreNumbered() {
    List<String> names = GenerationService.entryNames(List.of(
        new GenerationDtos.RecordInput("Acme", ""), new GenerationDtos.RecordInput("acme.pdf", ""),
        new GenerationDtos.RecordInput("  ", ""), new GenerationDtos.RecordInput("Acme", "")));
    assertThat(names).containsExactly("Acme.pdf", "acme (2).pdf", "Document 3.pdf", "Acme (3).pdf");
  }

  // ── who can see it ────────────────────────────────────────────────

  @Test
  void otherPeopleCanNeitherStartRunsOnTheDocumentNorSeeRuns() throws Exception {
    Account owner = signUp();
    Account stranger = signUp();
    UUID doc = createDoc(owner);
    String body = request("X", List.<String[]>of(new String[] {"a", "<p>a</p>"}), List.of(FONT));
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", stranger.token(), body).status()).isEqualTo(404);
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", null, body).status()).isEqualTo(401);

    Res start = call("POST", "/api/v1/documents/" + doc + "/generations", owner.token(), body);
    String id = start.body().get("id").asString();
    waitFor(owner, id);
    assertThat(call("GET", "/api/v1/generations/" + id, stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("GET", "/api/v1/generations/" + id + "/file", stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("DELETE", "/api/v1/generations/" + id, stranger.token(), null).status()).isEqualTo(404);

    /* A workspace viewer may generate: it reads the document, it doesn't change it. */
    Account viewer = signUp();
    jdbc.update("insert into organization_members (organization_id, user_id, role) values (?, ?, 'ORG_MEMBER')", owner.orgId(), viewer.userId());
    jdbc.update("insert into workspace_members (workspace_id, organization_id, user_id, role) values (?, ?, ?, 'VIEWER')",
        owner.workspaceId(), owner.orgId(), viewer.userId());
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", viewer.token(), body).status()).isEqualTo(202);

    /* Deleting a run removes it. */
    assertThat(call("DELETE", "/api/v1/generations/" + id, owner.token(), null).status()).isEqualTo(204);
    assertThat(call("GET", "/api/v1/generations/" + id, owner.token(), null).status()).isEqualTo(404);
  }

  // ── bad input, failures ───────────────────────────────────────────

  @Test
  void badRequestsAreRefused() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String path = "/api/v1/documents/" + doc + "/generations";
    Res none = call("POST", path, a.token(), request("X", List.of(), List.of(FONT)));
    assertThat(none.status()).isEqualTo(400);

    List<String[]> many = new ArrayList<>();
    for (int i = 0; i < 21; i++) many.add(new String[] {"d" + i, "<p></p>"});
    Res tooMany = call("POST", path, a.token(), request("X", many, List.of(FONT)));
    assertThat(tooMany.status()).isEqualTo(400);
    assertThat(tooMany.body().get("code").asString()).isEqualTo("too_many_records");

    /* Assets must be inline data: nothing for the renderer to fetch. */
    for (String asset : List.of("http://169.254.169.254/latest/meta-data", "data:text/html,<script>x</script>",
        "data:image/png;base64,abc\" onerror=\"x", "javascript:alert(1)")) {
      Res r = call("POST", path, a.token(), request("X", List.<String[]>of(new String[] {"a", "<p>a</p>"}), List.of(asset)));
      assertThat(r.status()).as(asset).isEqualTo(400);
      assertThat(r.body().get("code").asString()).isEqualTo("invalid_asset");
    }
    Res missing = call("POST", path, a.token(), request("X", List.<String[]>of(new String[] {"a", "<img src=\"kd-asset:5\">"}), List.of(FONT)));
    assertThat(missing.status()).isEqualTo(400);

    Res notReady = call("GET", "/api/v1/generations/" + UUID.randomUUID() + "/file", a.token(), null);
    assertThat(notReady.status()).isEqualTo(404);
  }

  @Test
  void aFailedPdfFailsTheRunWithAReason() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    Res start = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("X", List.of(new String[] {"ok", "<p>ok</p>"}, new String[] {"bad", "<p>FAIL-ME</p>"}), List.of(FONT)));
    JsonNode done = waitFor(a, start.body().get("id").asString());
    assertThat(done.get("status").asString()).isEqualTo("FAILED");
    assertThat(done.get("error").asString()).contains("couldn't make a PDF");
    Res file = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/file", a.token(), null);
    assertThat(file.status()).isEqualTo(409);
  }

  @Test
  void dataUrlCheck() {
    assertThat(GenerationService.isDataUrl(FONT)).isTrue();
    assertThat(GenerationService.isDataUrl("data:image/svg+xml;charset=utf-8,%3Csvg%3E")).isTrue();
    assertThat(GenerationService.isDataUrl("data:image/png;base64,aaa)url(http://x")).isFalse();
    assertThat(GenerationService.isDataUrl("data:,x")).isFalse();
  }
}
