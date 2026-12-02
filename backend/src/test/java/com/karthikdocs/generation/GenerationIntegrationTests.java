package com.karthikdocs.generation;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.GZIPOutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import com.karthikdocs.support.TestPostgres;
import com.sun.net.httpserver.HttpServer;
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
 * Generation jobs: a job is stored and queued; the scheduled worker renders each record's
 * pages into a PDF through the renderer (a fake here, answering "%PDF-" + the HTML it got)
 * into the job's date folder; the person downloads one PDF or a ZIP of all of them, later.
 * Only they can see their jobs; bad input is refused; files expire.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "app.auth.rate-limit.login-per-ip=10000",
    "app.auth.rate-limit.register-per-ip=10000",
    "app.auth.jwt-secret=test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
    "app.generation.max-records=20",
    "app.generation.max-pending-per-user=3",
    "app.generation.max-request-bytes=2000000",
    "app.generation.poll-interval-ms=100"})
class GenerationIntegrationTests {

  private static final String PASSWORD = "correct-horse-battery";
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Path STORAGE = Path.of(System.getProperty("java.io.tmpdir"), "kd-gen-test-" + UUID.randomUUID());

  /** The fake renderer: "FAIL-ME" in the HTML → 500; SLOW-ME → waits a moment. */
  static final HttpServer fakeRenderer;
  static volatile JsonNode lastLayout;
  /** A pretend .docx: base64 of "PK\u0003\u0004 word file". */
  static final String FAKE_DOCX = java.util.Base64.getEncoder()
      .encodeToString("PK\u0003\u0004 word file".getBytes(StandardCharsets.ISO_8859_1));

  static {
    try {
      fakeRenderer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
      fakeRenderer.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(4));
      fakeRenderer.createContext("/pdf", ex -> {
        JsonNode body = JSON.readTree(ex.getRequestBody().readAllBytes());
        String html = body.get("html").asString();
        if (html.contains("SLOW-ME")) {
          try {
            Thread.sleep(1500);
          } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
          }
        }
        boolean fail = html.contains("FAIL-ME");
        byte[] out = fail ? "{\"error\":\"render failed\"}".getBytes(StandardCharsets.UTF_8)
            : ("%PDF-fake " + body.get("width").asDouble() + "x" + body.get("height").asDouble() + " " + html).getBytes(StandardCharsets.UTF_8);
        ex.sendResponseHeaders(fail ? 500 : 200, out.length);
        ex.getResponseBody().write(out);
        ex.close();
      });
      /* The fake layout page: one record per row it was given, its HTML naming what it got. */
      fakeRenderer.createContext("/layout", ex -> {
        JsonNode job = JSON.readTree(ex.getRequestBody().readAllBytes());
        lastLayout = job;
        JsonNode data = job.get("data");
        String text = data.path("text").asString("");
        byte[] out;
        int status = 200;
        if (text.contains("BAD-DATA")) {
          status = 422;
          out = "{\"error\":\"No column in the data for ${Due date}.\"}".getBytes(StandardCharsets.UTF_8);
        } else {
          ObjectNode res = JSON.createObjectNode();
          ObjectNode ok = res.putObject("ok");
          String name = job.path("name").isString() ? job.get("name").asString() : "Invoice (laid out)";
          ok.put("name", name).put("width", 794).put("height", 1123).put("head", "<style></style>");
          ok.putArray("assets");
          ArrayNode recs = ok.putArray("records");
          if (data.get("kind").asString().equals("xlsx")) {
            for (int i = 1; i <= 3; i++) recs.addObject().put("fileName", "Sheet row " + i)
                .put("body", "<p>xlsx " + data.path("sheet").asString("first") + " row " + i + " bytes " + data.get("base64").asString().length() + "</p>");
          } else {
            JsonNode rows = text.startsWith("[") ? JSON.readTree(text) : null;
            int n = rows != null ? rows.size() : (int) text.lines().count() - 1;
            for (int i = 0; i < n; i++) {
              String values = rows != null ? JSON.writeValueAsString(rows.get(i)) : text.lines().skip(i + 1).findFirst().orElse("");
              recs.addObject().put("fileName", "Record " + (i + 1))
                  .put("body", "<p>" + values + " pattern=" + job.path("fileName").asString("-") + " fields=" + job.path("fields")
                      + " template=" + (job.get("content").asString().contains("\"name\"") ? "yes" : "no") + "</p>");
            }
          }
          boolean docx = false;
          for (JsonNode x : job.path("formats")) docx |= x.asString().equals("docx");
          if (docx) {
            ok.putArray("formats").add("pdf").add("docx");
            for (JsonNode rec : recs) ((ObjectNode) rec).put("docx", FAKE_DOCX);
          }
          out = JSON.writeValueAsBytes(res);
        }
        ex.getResponseHeaders().add("Content-Type", "application/json");
        ex.sendResponseHeaders(status, out.length);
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
    registry.add("app.generation.renderer-url", () -> "http://127.0.0.1:" + fakeRenderer.getAddress().getPort());
    registry.add("app.generation.storage-dir", STORAGE::toString);
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;
  @Autowired GenerationWorker worker;

  private final HttpClient http = HttpClient.newHttpClient();

  record Account(String token, UUID userId, UUID orgId, UUID workspaceId) {}

  record Res(int status, JsonNode body, String raw, HttpResponse<byte[]> response) {}

  private Res call(String method, String path, String token, String json) throws Exception {
    return send(method, path, token, json == null ? null : json.getBytes(StandardCharsets.UTF_8), false);
  }

  private Res send(String method, String path, String token, byte[] body, boolean gzip) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path))
        .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(body));
    if (body != null) b.header("Content-Type", "application/json");
    if (gzip) b.header("Content-Encoding", "gzip");
    if (token != null) b.header("Authorization", "Bearer " + token);
    HttpResponse<byte[]> r = http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
    String raw = new String(r.body(), StandardCharsets.UTF_8);
    String type = r.headers().firstValue("Content-Type").orElse("");
    return new Res(r.statusCode(), type.contains("json") && !raw.isBlank() ? JSON.readTree(raw) : null, raw, r);
  }

  private static byte[] gzip(String s) throws Exception {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    try (GZIPOutputStream z = new GZIPOutputStream(bytes)) {
      z.write(s.getBytes(StandardCharsets.UTF_8));
    }
    return bytes.toByteArray();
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

  private static List<String[]> one(String body) {
    List<String[]> l = new ArrayList<>();
    l.add(new String[] {"a", body});
    return l;
  }

  private JsonNode waitFor(Account a, String id) throws Exception {
    for (int i = 0; i < 300; i++) {
      Res r = call("GET", "/api/v1/generations/" + id, a.token(), null);
      assertThat(r.status()).as(r.raw).isEqualTo(200);
      String s = r.body().get("status").asString();
      if (s.equals("DONE") || s.equals("FAILED")) return r.body();
      Thread.sleep(50);
    }
    throw new AssertionError("job didn't finish");
  }

  private static Map<String, String> unzip(byte[] zip) throws Exception {
    Map<String, String> out = new LinkedHashMap<>();
    try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
      for (ZipEntry e; (e = in.getNextEntry()) != null; ) out.put(e.getName(), new String(in.readAllBytes(), StandardCharsets.UTF_8));
    }
    return out;
  }

  // ── a job ─────────────────────────────────────────────────────────

  @Test
  void aJobRunsInTheBackgroundAndItsPdfsAreKeptInADateFolder() throws Exception {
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
    String id = start.body().get("id").asString();
    assertThat(start.body().get("status").asString()).isEqualTo("QUEUED");
    assertThat(start.body().get("documentName").asString()).isEqualTo("Invoice");

    JsonNode done = waitFor(a, id);
    assertThat(done.get("status").asString()).as(done.toString()).isEqualTo("DONE");
    assertThat(done.get("done").asInt()).isEqualTo(20);
    assertThat(done.get("files")).hasSize(20);
    assertThat(done.get("files").get(0).get("name").asString()).isEqualTo("Invoice 1001 - Client 1.pdf");
    assertThat(done.get("files").get(19).get("name").asString()).isEqualTo("Invoice 1020 - Client 20.pdf");
    assertThat(done.get("sizeBytes").asLong()).isPositive();
    assertThat(Instant.parse(done.get("expiresAt").asString())).isAfter(Instant.now().plusSeconds(29L * 24 * 3600));

    /* On disk: <storage>/yyyy/MM/dd/<id>/, PDFs only (the upload is deleted). */
    Path dir = STORAGE.resolve(DateTimeFormatter.ofPattern("yyyy/MM/dd").withZone(ZoneOffset.UTC)
        .format(Instant.parse(done.get("createdAt").asString()))).resolve(id);
    try (var files = Files.list(dir)) {
      assertThat(files.map(p -> p.getFileName().toString()).toList())
          .hasSize(20).allMatch(n -> n.endsWith(".pdf")).contains("Invoice 1007 - Client 7.pdf");
    }

    Res zip = call("GET", "/api/v1/generations/" + id + "/file", a.token(), null);
    assertThat(zip.status()).isEqualTo(200);
    assertThat(zip.response().headers().firstValue("Content-Type")).hasValue("application/zip");
    assertThat(zip.response().headers().firstValue("Content-Disposition").orElse("")).contains("Invoice (20 documents).zip");
    Map<String, String> pdfs = unzip(zip.response().body());
    assertThat(pdfs).hasSize(20);
    assertThat(pdfs.get("Invoice 1007 - Client 7.pdf"))
        .startsWith("%PDF-fake 793.7x1122.5 <!doctype html>")
        .contains("<title>Invoice 1007 - Client 7</title>", "Bill to Client 7", "src=\"" + PICTURE + "\"", "url(" + FONT + ")")
        .doesNotContain("kd-asset:");

    Res one = call("GET", "/api/v1/generations/" + id + "/files/6", a.token(), null);
    assertThat(one.status()).isEqualTo(200);
    assertThat(one.response().headers().firstValue("Content-Type")).hasValue("application/pdf");
    assertThat(one.raw).contains("Bill to Client 7");
    assertThat(call("GET", "/api/v1/generations/" + id + "/files/20", a.token(), null).status()).isEqualTo(404);

    Res list = call("GET", "/api/v1/generations?workspaceId=" + a.workspaceId(), a.token(), null);
    assertThat(list.status()).isEqualTo(200);
    assertThat(list.body().get("items").get(0).get("id").asString()).isEqualTo(id);

    Integer audited = jdbc.queryForObject(
        "select count(*) from audit_logs where action = 'document.generated' and resource_id = ? and (details->>'documents')::int = 20",
        Integer.class, doc);
    assertThat(audited).isEqualTo(1);
  }

  @Test
  void aCompressedUploadIsAccepted_andOneThatInflatesPastTheLimitIsNot() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String path = "/api/v1/documents/" + doc + "/generations";
    Res ok = send("POST", path, a.token(), gzip(request("Zipped", one("<p>compressed</p>"), List.of(FONT))), true);
    assertThat(ok.status()).as(ok.raw).isEqualTo(202);
    assertThat(waitFor(a, ok.body().get("id").asString()).get("status").asString()).isEqualTo("DONE");

    String huge = "x".repeat(3_500_000);                                   // inflates past max-request-bytes (2 MB)
    Res bomb = send("POST", path, a.token(), gzip(request("Bomb", one("<p>" + huge + "</p>"), List.of(FONT))), true);
    assertThat(bomb.status()).as(bomb.raw).isEqualTo(413);
    assertThat(bomb.body().get("code").asString()).isEqualTo("generation_too_large");
  }

  @Test
  void fileNamesAreMadeSafeAndUnique() {
    List<String> names = GenerationService.entryNames(List.of(
        new GenerationDtos.RecordInput("Acme", ""), new GenerationDtos.RecordInput("acme.pdf", ""),
        new GenerationDtos.RecordInput("  ", ""), new GenerationDtos.RecordInput("../../etc/pass:wd \"x\".pdf", ""),
        new GenerationDtos.RecordInput("input.json.gz", "")));
    assertThat(names).containsExactly("Acme.pdf", "acme (2).pdf", "Document 3.pdf", "etc pass wd x.pdf", "input.json.gz.pdf");
  }

  // ── who can see it ────────────────────────────────────────────────

  @Test
  void onlyTheirMakerSeesJobs() throws Exception {
    Account owner = signUp();
    Account stranger = signUp();
    UUID doc = createDoc(owner);
    String body = request("X", one("<p>a</p>"), List.of(FONT));
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", stranger.token(), body).status()).isEqualTo(404);
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", null, body).status()).isEqualTo(401);

    String id = call("POST", "/api/v1/documents/" + doc + "/generations", owner.token(), body).body().get("id").asString();
    waitFor(owner, id);
    assertThat(call("GET", "/api/v1/generations/" + id, stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("GET", "/api/v1/generations/" + id + "/file", stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("GET", "/api/v1/generations/" + id + "/files/0", stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("DELETE", "/api/v1/generations/" + id, stranger.token(), null).status()).isEqualTo(404);
    assertThat(call("GET", "/api/v1/generations?workspaceId=" + owner.workspaceId(), stranger.token(), null).status()).isEqualTo(404);

    /* A viewer of the workspace may generate (it reads the document), and sees only their own jobs. */
    Account viewer = signUp();
    jdbc.update("insert into organization_members (organization_id, user_id, role) values (?, ?, 'ORG_MEMBER')", owner.orgId(), viewer.userId());
    jdbc.update("insert into workspace_members (workspace_id, organization_id, user_id, role) values (?, ?, ?, 'VIEWER')",
        owner.workspaceId(), owner.orgId(), viewer.userId());
    assertThat(call("POST", "/api/v1/documents/" + doc + "/generations", viewer.token(), body).status()).isEqualTo(202);
    JsonNode theirs = call("GET", "/api/v1/generations?workspaceId=" + owner.workspaceId(), viewer.token(), null).body();
    assertThat(theirs.get("total").asInt()).isEqualTo(1);
    assertThat(theirs.get("items").get(0).get("id").asString()).isNotEqualTo(id);
  }

  @Test
  void deletingAJobRemovesItAndItsFolder() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String id = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("X", one("<p>a</p>"), List.of(FONT))).body().get("id").asString();
    waitFor(a, id);
    Path dir = STORAGE.resolve(jdbc.queryForObject("select storage_dir from generation_jobs where id = ?::uuid", String.class, id));
    assertThat(dir).isDirectory();
    assertThat(call("DELETE", "/api/v1/generations/" + id, a.token(), null).status()).isEqualTo(204);
    assertThat(call("GET", "/api/v1/generations/" + id, a.token(), null).status()).isEqualTo(404);
    assertThat(dir).doesNotExist();
  }

  // ── from data (the API) ───────────────────────────────────────────

  private Res multipart(String token, Map<String, String> fields, String fileName, byte[] file) throws Exception {
    String boundary = "kd" + UUID.randomUUID();
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    for (Map.Entry<String, String> e : fields.entrySet()) {
      body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + e.getKey() + "\"\r\n\r\n" + e.getValue() + "\r\n")
          .getBytes(StandardCharsets.UTF_8));
    }
    if (file != null) {
      body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + fileName
          + "\"\r\nContent-Type: application/octet-stream\r\n\r\n").getBytes(StandardCharsets.UTF_8));
      body.write(file);
      body.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }
    body.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
    HttpRequest req = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + "/api/v1/generations"))
        .header("Content-Type", "multipart/form-data; boundary=" + boundary)
        .header("Authorization", "Bearer " + token)
        .POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray())).build();
    HttpResponse<byte[]> r = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
    String raw = new String(r.body(), StandardCharsets.UTF_8);
    return new Res(r.statusCode(), raw.isBlank() ? null : JSON.readTree(raw), raw, r);
  }

  @Test
  void jsonRecordsAndATemplateIdMakeAJob() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    Res r = call("POST", "/api/v1/generations", a.token(), "{\"templateId\":\"" + doc + "\",\"records\":["
        + "{\"Invoice number\":1001,\"Client\":\"Acme\",\"client\":{\"city\":\"Pune\"}},{\"Invoice number\":1002,\"Client\":\"Bharat & Co\"}],"
        + "\"fileName\":\"Invoice ${Invoice number}\",\"fields\":{\"City\":\"client.city\"}}");
    assertThat(r.status()).as(r.raw).isEqualTo(202);
    assertThat(r.response().headers().firstValue("Location")).hasValue("/api/v1/generations/" + r.body().get("id").asString());
    assertThat(r.body().get("status").asString()).isEqualTo("QUEUED");
    assertThat(r.body().get("total").asInt()).isEqualTo(2);
    assertThat(r.body().get("name").asString()).isEqualTo("Invoice (2 documents)");

    JsonNode done = waitFor(a, r.body().get("id").asString());
    assertThat(done.get("status").asString()).as(done.toString()).isEqualTo("DONE");
    assertThat(done.get("total").asInt()).isEqualTo(2);
    assertThat(done.get("files").get(0).get("name").asString()).isEqualTo("Record 1.pdf");
    Res pdf = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/files/0", a.token(), null);
    assertThat(pdf.raw).startsWith("%PDF-fake 794.0x1123.0").contains("Acme").contains("pattern=Invoice ${Invoice number}")
        .contains("\"City\":\"client.city\"").contains("template=yes");
    assertThat(lastLayout.get("maxRecords").asInt()).isEqualTo(20);
    /* The data, the laid-out input: both gone once the job is done. */
    Path dir = STORAGE.resolve(jdbc.queryForObject("select storage_dir from generation_jobs where id = ?::uuid", String.class,
        done.get("id").asString()));
    assertThat(dir.resolve(GenerationService.DATA)).doesNotExist();
    assertThat(dir.resolve(GenerationService.INPUT)).doesNotExist();
  }

  @Test
  void aDataFileAndATemplateIdMakeAJob() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    byte[] xlsx = "PK\u0003\u0004 a pretend workbook".getBytes(StandardCharsets.ISO_8859_1);
    Res r = multipart(a.token(), Map.of("templateId", doc.toString(), "sheet", "March", "name", "March invoices"), "invoices.xlsx", xlsx);
    assertThat(r.status()).as(r.raw).isEqualTo(202);
    assertThat(r.body().get("total").asInt()).isZero();                    // known once laid out
    JsonNode done = waitFor(a, r.body().get("id").asString());
    assertThat(done.get("status").asString()).as(done.toString()).isEqualTo("DONE");
    assertThat(done.get("total").asInt()).isEqualTo(3);
    assertThat(done.get("name").asString()).isEqualTo("March invoices");
    Res pdf = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/files/2", a.token(), null);
    assertThat(pdf.raw).contains("xlsx March row 3");

    Res csv = multipart(a.token(), Map.of("templateId", doc.toString(), "fields", "{\"Client\":\"Customer\"}"), "rows.csv",
        "Invoice number,Customer\n1,A\n2,B\n".getBytes(StandardCharsets.UTF_8));
    assertThat(csv.status()).as(csv.raw).isEqualTo(202);
    JsonNode csvDone = waitFor(a, csv.body().get("id").asString());
    assertThat(csvDone.get("total").asInt()).isEqualTo(2);
    assertThat(lastLayout.get("data").get("kind").asString()).isEqualTo("text");
    assertThat(lastLayout.get("fields").get("Client").asString()).isEqualTo("Customer");
  }

  @Test
  void dataProblemsFailTheJobWithTheReason_andBadDataRequestsAreRefused() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    Res r = multipart(a.token(), Map.of("templateId", doc.toString()), "rows.csv", "Client\nBAD-DATA\n".getBytes(StandardCharsets.UTF_8));
    JsonNode failed = waitFor(a, r.body().get("id").asString());
    assertThat(failed.get("status").asString()).isEqualTo("FAILED");
    assertThat(failed.get("error").asString()).isEqualTo("No column in the data for ${Due date}.");

    String t = "{\"templateId\":\"" + doc + "\",\"records\":";
    assertThat(call("POST", "/api/v1/generations", a.token(), t + "[]}").body().get("code").asString()).isEqualTo("records_invalid");
    assertThat(call("POST", "/api/v1/generations", a.token(), t + "[1,2]}").body().get("code").asString()).isEqualTo("records_invalid");
    assertThat(call("POST", "/api/v1/generations", a.token(), t + "{\"a\":1}}").body().get("code").asString()).isEqualTo("records_invalid");
    StringBuilder many = new StringBuilder("[");
    for (int i = 0; i < 21; i++) many.append(i == 0 ? "" : ",").append("{\"n\":").append(i).append("}");
    assertThat(call("POST", "/api/v1/generations", a.token(), t + many + "]}").body().get("code").asString()).isEqualTo("too_many_records");
    assertThat(call("POST", "/api/v1/generations", a.token(), "{\"records\":[{\"a\":1}]}").status()).isEqualTo(400);
    assertThat(multipart(a.token(), Map.of("templateId", doc.toString()), "old.xls", new byte[] {1, 2, 3}).body().get("code").asString())
        .isEqualTo("data_unsupported");
    assertThat(multipart(a.token(), Map.of("templateId", doc.toString()), "scan.pdf", "%PDF".getBytes(StandardCharsets.UTF_8))
        .body().get("code").asString()).isEqualTo("data_unsupported");
    assertThat(multipart(a.token(), Map.of("templateId", doc.toString(), "fields", "not json"), "a.csv", "a\n1\n".getBytes(StandardCharsets.UTF_8))
        .body().get("code").asString()).isEqualTo("fields_invalid");
    assertThat(multipart(a.token(), Map.of("templateId", doc.toString()), null, null).status()).isEqualTo(400);

    /* Someone else's template: as if it didn't exist. */
    Account b = signUp();
    assertThat(call("POST", "/api/v1/generations", b.token(), t + "[{\"a\":1}]}").status()).isEqualTo(404);
    assertThat(multipart(b.token(), Map.of("templateId", doc.toString()), "a.csv", "a\n1\n".getBytes(StandardCharsets.UTF_8)).status())
        .isEqualTo(404);
    assertThat(jdbc.queryForObject("select count(*) from generation_jobs where created_by = ?", Integer.class, b.userId())).isZero();
  }

  // ── Word files ────────────────────────────────────────────────────

  private static String withFormats(String request, String formats, boolean docx) {
    ObjectNode req = (ObjectNode) JSON.readTree(request);
    ArrayNode fs = req.putArray("formats");
    for (String x : formats.split(",")) fs.add(x);
    if (docx) for (JsonNode r : req.get("records")) ((ObjectNode) r).put("docx", FAKE_DOCX);
    return JSON.writeValueAsString(req);
  }

  @Test
  void wordFilesAreMadeBesideThePdfs_orInsteadOfThem() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String path = "/api/v1/documents/" + doc + "/generations";
    List<String[]> two = List.of(new String[] {"Invoice 1", "<p>one</p>"}, new String[] {"Invoice 2", "<p>two</p>"});

    Res both = call("POST", path, a.token(), withFormats(request("Both", two, List.of(FONT)), "pdf,docx", true));
    assertThat(both.status()).as(both.raw).isEqualTo(202);
    JsonNode done = waitFor(a, both.body().get("id").asString());
    assertThat(done.get("status").asString()).as(done.toString()).isEqualTo("DONE");
    List<String> names = new ArrayList<>();
    done.get("files").forEach(x -> names.add(x.get("name").asString()));
    assertThat(names).containsExactly("Invoice 1.pdf", "Invoice 1.docx", "Invoice 2.pdf", "Invoice 2.docx");
    Res word = call("GET", "/api/v1/generations/" + done.get("id").asString() + "/files/1", a.token(), null);
    assertThat(word.response().headers().firstValue("Content-Type").orElse("")).contains("wordprocessingml.document");
    assertThat(word.raw).startsWith("PK").contains("word file");
    Res zip = send("GET", "/api/v1/generations/" + done.get("id").asString() + "/file", a.token(), null, false);
    assertThat(unzip(zip.response().body()).keySet()).containsExactly("Invoice 1.pdf", "Invoice 1.docx", "Invoice 2.pdf", "Invoice 2.docx");

    Res only = call("POST", path, a.token(), withFormats(request("Only Word", two, List.of(FONT)), "docx", true));
    JsonNode wordOnly = waitFor(a, only.body().get("id").asString());
    List<String> onlyNames = new ArrayList<>();
    wordOnly.get("files").forEach(x -> onlyNames.add(x.get("name").asString()));
    assertThat(onlyNames).containsExactly("Invoice 1.docx", "Invoice 2.docx");

    Res noWord = call("POST", path, a.token(), withFormats(request("X", two, List.of(FONT)), "pdf,docx", false));
    assertThat(noWord.body().get("code").asString()).isEqualTo("invalid_docx");
    Res png = call("POST", path, a.token(), withFormats(request("X", two, List.of(FONT)), "png", false));
    assertThat(png.body().get("code").asString()).isEqualTo("formats_invalid");

    /* Through the API: formats go to the layout page, and its Word files are kept. */
    Res api = call("POST", "/api/v1/generations", a.token(), "{\"templateId\":\"" + doc + "\",\"records\":[{\"a\":1}],\"formats\":[\"pdf\",\"docx\"]}");
    assertThat(api.status()).as(api.raw).isEqualTo(202);
    JsonNode apiDone = waitFor(a, api.body().get("id").asString());
    assertThat(lastLayout.get("formats").toString()).isEqualTo("[\"pdf\",\"docx\"]");
    assertThat(apiDone.get("files").get(1).get("name").asString()).isEqualTo("Record 1.docx");
    Res bad = call("POST", "/api/v1/generations", a.token(), "{\"templateId\":\"" + doc + "\",\"records\":[{\"a\":1}],\"formats\":[\"xlsx\"]}");
    assertThat(bad.body().get("code").asString()).isEqualTo("formats_invalid");
    Res form = multipart(a.token(), Map.of("templateId", doc.toString(), "formats", "pdf, docx"), "a.csv", "a\n1\n".getBytes(StandardCharsets.UTF_8));
    waitFor(a, form.body().get("id").asString());
    assertThat(lastLayout.get("formats").toString()).isEqualTo("[\"pdf\",\"docx\"]");
  }

  // ── limits, failures, restarts, expiry ────────────────────────────

  @Test
  void badRequestsAreRefused() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String path = "/api/v1/documents/" + doc + "/generations";
    assertThat(call("POST", path, a.token(), request("X", List.of(), List.of(FONT))).status()).isEqualTo(400);

    List<String[]> many = new ArrayList<>();
    for (int i = 0; i < 21; i++) many.add(new String[] {"d" + i, "<p></p>"});
    Res tooMany = call("POST", path, a.token(), request("X", many, List.of(FONT)));
    assertThat(tooMany.status()).isEqualTo(400);
    assertThat(tooMany.body().get("code").asString()).isEqualTo("too_many_records");

    for (String asset : List.of("http://169.254.169.254/latest/meta-data", "data:text/html,<script>x</script>",
        "data:image/png;base64,abc\" onerror=\"x", "javascript:alert(1)")) {
      Res r = call("POST", path, a.token(), request("X", one("<p>a</p>"), List.of(asset)));
      assertThat(r.status()).as(asset).isEqualTo(400);
      assertThat(r.body().get("code").asString()).isEqualTo("invalid_asset");
    }
    assertThat(call("POST", path, a.token(), request("X", one("<img src=\"kd-asset:5\">"), List.of(FONT))).status()).isEqualTo(400);
    assertThat(jdbc.queryForObject("select count(*) from generation_jobs where created_by = ?", Integer.class, a.userId())).isZero();
  }

  @Test
  void aFailedPdfFailsTheJobWithAReason() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    List<String[]> records = List.of(new String[] {"ok", "<p>ok</p>"}, new String[] {"bad", "<p>FAIL-ME</p>"});
    String id = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(), request("X", records, List.of(FONT)))
        .body().get("id").asString();
    JsonNode done = waitFor(a, id);
    assertThat(done.get("status").asString()).isEqualTo("FAILED");
    assertThat(done.get("error").asString()).contains("couldn't make a PDF");
    assertThat(call("GET", "/api/v1/generations/" + id + "/file", a.token(), null).status()).isEqualTo(409);
  }

  @Test
  void onePersonCanHaveOnlyAFewJobsWaiting() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String path = "/api/v1/documents/" + doc + "/generations";
    String slow = request("Slow", one("<p>SLOW-ME</p>"), List.of(FONT));
    for (int i = 0; i < 3; i++) assertThat(call("POST", path, a.token(), slow).status()).isEqualTo(202);
    Res fourth = call("POST", path, a.token(), slow);
    assertThat(fourth.status()).isEqualTo(429);
    assertThat(fourth.body().get("code").asString()).isEqualTo("generation_busy");
    assertThat(fourth.response().headers().firstValue("Retry-After")).isPresent();
  }

  @Test
  void jobsARestartInterruptedAreQueuedAgain_andFilesExpire() throws Exception {
    Account a = signUp();
    UUID doc = createDoc(a);
    String id = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("X", one("<p>a</p>"), List.of(FONT))).body().get("id").asString();
    waitFor(a, id);

    /* Interrupted too often → failed. (Interrupted once → back in the queue: the same statement, attempts below the max.) */
    jdbc.update("update generation_jobs set status = 'RUNNING', attempts = 3 where id = ?::uuid", id);
    worker.recover();
    JsonNode failed = call("GET", "/api/v1/generations/" + id, a.token(), null).body();
    assertThat(failed.get("status").asString()).isEqualTo("FAILED");
    assertThat(failed.get("error").asString()).contains("interrupted");

    /* Past its keep time: files deleted, the job stays listed as expired. */
    String id2 = call("POST", "/api/v1/documents/" + doc + "/generations", a.token(),
        request("Y", one("<p>b</p>"), List.of(FONT))).body().get("id").asString();
    waitFor(a, id2);
    Path dir = STORAGE.resolve(jdbc.queryForObject("select storage_dir from generation_jobs where id = ?::uuid", String.class, id2));
    jdbc.update("update generation_jobs set expires_at = ? where id = ?::uuid", Timestamp.from(Instant.now().minusSeconds(60)), id2);
    worker.expire();
    assertThat(call("GET", "/api/v1/generations/" + id2, a.token(), null).body().get("status").asString()).isEqualTo("EXPIRED");
    assertThat(dir).doesNotExist();
    Res gone = call("GET", "/api/v1/generations/" + id2 + "/file", a.token(), null);
    assertThat(gone.status()).isEqualTo(410);
  }

  @Test
  void dataUrlCheck() {
    assertThat(GenerationService.isDataUrl(FONT)).isTrue();
    assertThat(GenerationService.isDataUrl("data:image/svg+xml;charset=utf-8,%3Csvg%3E")).isTrue();
    assertThat(GenerationService.isDataUrl("data:image/png;base64,aaa)url(http://x")).isFalse();
    assertThat(GenerationService.isDataUrl("data:,x")).isFalse();
  }
}
