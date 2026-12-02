package com.karthikdocs;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;

import com.karthikdocs.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Milestone 1 exit criteria, against a real PostgreSQL: the app starts,
 * Flyway applies the migrations, health reports UP, and errors use the
 * API's problem-details format.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ApplicationIntegrationTests {

  @DynamicPropertySource
  static void database(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;

  private final HttpClient http = HttpClient.newHttpClient();

  private HttpResponse<String> get(String path) throws Exception {
    URI uri = URI.create("http://localhost:" + env.getProperty("local.server.port") + path);
    return http.send(HttpRequest.newBuilder(uri).header("Accept", "application/json").GET().build(),
        HttpResponse.BodyHandlers.ofString());
  }

  @Test
  void flywayAppliedTheBaselineToPostgres() {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "select version, success from flyway_schema_history where version is not null order by installed_rank");
    assertThat(rows).isNotEmpty();
    assertThat(rows.get(0)).containsEntry("version", "1").containsEntry("success", true);
    String server = jdbc.queryForObject("show server_version", String.class);
    assertThat(server).startsWith("18");
  }

  @Test
  void healthIsUp() throws Exception {
    HttpResponse<String> health = get("/actuator/health");
    assertThat(health.statusCode()).isEqualTo(200);
    assertThat(health.body()).contains("\"status\":\"UP\"");

    HttpResponse<String> readiness = get("/actuator/health/readiness");
    assertThat(readiness.statusCode()).isEqualTo(200);
    assertThat(readiness.body()).contains("\"status\":\"UP\"");
  }

  @Test
  void apiInfoAnswers() throws Exception {
    HttpResponse<String> info = get("/api/v1/info");
    assertThat(info.statusCode()).isEqualTo(200);
    assertThat(info.body()).containsPattern("\"name\":\"[^\"]+\"").contains("\"apiVersion\":\"v1\"");
  }

  /** Signed out, an unknown route is a 401 (routes aren't revealed), in the problem-details format. */
  @Test
  void unauthenticatedRequestsGetTheProblemDetailsFormat() throws Exception {
    HttpResponse<String> res = get("/api/v1/no-such-thing");
    assertThat(res.statusCode()).isEqualTo(401);
    assertThat(res.headers().firstValue("Content-Type")).hasValueSatisfying(
        ct -> assertThat(ct).startsWith("application/problem+json"));
    assertThat(res.headers().firstValue("WWW-Authenticate")).hasValue("Bearer");
    assertThat(res.body())
        .contains("\"status\":401")
        .contains("\"code\":\"unauthorized\"")
        .contains("\"timestamp\":")
        .contains("\"instance\":\"/api/v1/no-such-thing\"");
  }

  @Test
  void openApiDescriptionIsServed() throws Exception {
    HttpResponse<String> docs = get("/v3/api-docs");
    assertThat(docs.statusCode()).isEqualTo(200);
    assertThat(docs.body()).contains("Karthik Docs API").contains("/api/v1/info");
  }
}
