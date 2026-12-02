package com.karthikdocs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import com.karthikdocs.auth.AuthProperties;
import com.karthikdocs.security.JwtConfig;
import com.karthikdocs.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Milestone 6: what a production deployment relies on: security headers and
 * request ids on every response, the built editor served from the same origin
 * with the right caching, and no start without a real signing key.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ProductionReadinessTests {

  /** A stand-in for Vite's dist/: index.html plus one hashed asset. */
  static final Path DIST;
  static {
    try {
      DIST = Files.createTempDirectory("kd-dist");
      Files.writeString(DIST.resolve("index.html"), "<!doctype html><title>Karthik Docs</title><script type=module src=/assets/app-1a2b3c.js></script>");
      Files.createDirectories(DIST.resolve("assets"));
      Files.writeString(DIST.resolve("assets/app-1a2b3c.js"), "console.log('app')");
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
    registry.add("spring.web.resources.static-locations", () -> DIST.toUri().toString());
  }

  @Autowired Environment env;
  private final HttpClient http = HttpClient.newHttpClient();

  private HttpResponse<String> get(String path, String... headers) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path)).GET();
    for (int i = 0; i + 1 < headers.length; i += 2) b.header(headers[i], headers[i + 1]);
    return http.send(b.build(), HttpResponse.BodyHandlers.ofString());
  }

  @Test
  void everyResponseCarriesSecurityHeaders() throws Exception {
    HttpResponse<String> r = get("/api/v1/info");
    assertThat(r.headers().firstValue("Content-Security-Policy")).hasValueSatisfying(csp -> assertThat(csp)
        .contains("default-src 'self'").contains("script-src 'self'").contains("frame-ancestors 'none'").contains("object-src 'none'"));
    assertThat(r.headers().firstValue("X-Content-Type-Options")).hasValue("nosniff");
    assertThat(r.headers().firstValue("X-Frame-Options")).hasValue("DENY");
    assertThat(r.headers().firstValue("Referrer-Policy")).hasValue("strict-origin-when-cross-origin");
    assertThat(r.headers().firstValue("Permissions-Policy")).hasValueSatisfying(v -> assertThat(v).contains("camera=()"));
  }

  @Test
  void requestIdsAreIssuedEchoedAndPutInErrors() throws Exception {
    HttpResponse<String> fresh = get("/api/v1/info");
    assertThat(fresh.headers().firstValue("X-Request-Id")).hasValueSatisfying(v -> assertThat(v).hasSizeGreaterThanOrEqualTo(8));

    HttpResponse<String> echoed = get("/api/v1/info", "X-Request-Id", "edge-proxy-12345");
    assertThat(echoed.headers().firstValue("X-Request-Id")).hasValue("edge-proxy-12345");

    HttpResponse<String> junk = get("/api/v1/info", "X-Request-Id", "<script>alert(1)</script>");
    assertThat(junk.headers().firstValue("X-Request-Id")).hasValueSatisfying(v -> assertThat(v).doesNotContain("<"));

    HttpResponse<String> err = get("/api/v1/organizations", "X-Request-Id", "trace-me-0001");
    assertThat(err.statusCode()).isEqualTo(401);
    assertThat(err.body()).contains("\"requestId\":\"trace-me-0001\"");
  }

  @Test
  void theBuiltEditorIsServedWithTheRightCaching() throws Exception {
    HttpResponse<String> root = get("/");
    assertThat(root.statusCode()).isEqualTo(200);
    assertThat(root.body()).contains("<title>Karthik Docs</title>");
    assertThat(root.headers().firstValue("Cache-Control")).hasValueSatisfying(v -> assertThat(v).contains("no-cache"));

    HttpResponse<String> asset = get("/assets/app-1a2b3c.js");
    assertThat(asset.statusCode()).isEqualTo(200);
    assertThat(asset.headers().firstValue("Cache-Control")).hasValueSatisfying(v ->
        assertThat(v).contains("max-age=31536000").contains("immutable"));

    assertThat(get("/assets/missing.js").statusCode()).isEqualTo(404);
    assertThat(get("/api/v1/organizations").statusCode()).isEqualTo(401);   // the API stays protected
  }

  @Test
  void productionNamesEveryMissingSetting() {
    var check = new com.karthikdocs.config.ProductionSettingsCheck();
    check.setEnvironment(new org.springframework.mock.env.MockEnvironment().withProperty("DB_URL", "jdbc:postgresql://db/x"));
    assertThatThrownBy(() -> check.postProcessBeanFactory(null))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("DB_USERNAME, DB_PASSWORD, APP_JWT_SECRET").hasMessageNotContaining("DB_URL,");
    var ok = new com.karthikdocs.config.ProductionSettingsCheck();
    ok.setEnvironment(new org.springframework.mock.env.MockEnvironment().withProperty("DB_URL", "u")
        .withProperty("DB_USERNAME", "u").withProperty("DB_PASSWORD", "p").withProperty("APP_JWT_SECRET", "s"));
    ok.postProcessBeanFactory(null);   // all there: no complaint
  }

  @Test
  void productionRefusesToStartWithoutASigningKey() {
    AuthProperties prod = new AuthProperties("", true, "karthik-docs", Duration.ofMinutes(15), Duration.ofDays(14),
        new AuthProperties.Cookie("kd_refresh", true, "Strict", "/api/v1/auth"), List.of(),
        new AuthProperties.RateLimit(20, 5, Duration.ofMinutes(5), 10, Duration.ofHours(1), 60, Duration.ofMinutes(5)));
    assertThatThrownBy(() -> new JwtConfig().jwtSigningKey(prod))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("APP_JWT_SECRET is required");

    AuthProperties shortKey = new AuthProperties("too-short", true, "karthik-docs", Duration.ofMinutes(15), Duration.ofDays(14),
        prod.cookie(), List.of(), prod.rateLimit());
    assertThatThrownBy(() -> new JwtConfig().jwtSigningKey(shortKey))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("at least 32 bytes");
  }
}
