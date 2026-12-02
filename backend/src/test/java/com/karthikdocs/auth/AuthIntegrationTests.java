package com.karthikdocs.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import com.karthikdocs.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Milestone 2 acceptance (HANDOVER §12, authentication), end to end over HTTP
 * against a real PostgreSQL. Per-IP limits are raised because every test
 * request comes from 127.0.0.1; the per-email limit keeps its real value.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "app.auth.rate-limit.login-per-ip=10000",
    "app.auth.rate-limit.register-per-ip=10000",
    "app.auth.rate-limit.refresh-per-ip=10000",
    "app.auth.jwt-secret=test-secret-0123456789-abcdefghijklmnopqrstuvwxyz"})
class AuthIntegrationTests {

  private static final String PASSWORD = "correct-horse-battery";

  @DynamicPropertySource
  static void database(DynamicPropertyRegistry registry) {
    TestPostgres.register(registry);
  }

  @Autowired Environment env;
  @Autowired JdbcTemplate jdbc;
  @Autowired JwtEncoder jwtEncoder;

  private final HttpClient http = HttpClient.newHttpClient();

  // ── helpers ──────────────────────────────────────────────────────────

  private HttpResponse<String> send(String method, String path, String json, String... headers) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + env.getProperty("local.server.port") + path))
        .header("Accept", "application/json")
        .method(method, json == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json));
    if (json != null) b.header("Content-Type", "application/json");
    for (int i = 0; i + 1 < headers.length; i += 2) b.header(headers[i], headers[i + 1]);
    return http.send(b.build(), HttpResponse.BodyHandlers.ofString());
  }

  private static String uniqueEmail() {
    return "user-" + UUID.randomUUID() + "@example.com";
  }

  private HttpResponse<String> register(String email, String password) throws Exception {
    return send("POST", "/api/v1/auth/register",
        "{\"firstName\":\"Asha\",\"lastName\":\"Rao\",\"email\":\"" + email + "\",\"password\":\"" + password + "\"}");
  }

  private HttpResponse<String> login(String email, String password) throws Exception {
    return send("POST", "/api/v1/auth/login", "{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}");
  }

  private static String json(String body, String field) {
    var m = java.util.regex.Pattern.compile("\"" + field + "\":\"([^\"]*)\"").matcher(body);
    return m.find() ? m.group(1) : null;
  }

  /** The Set-Cookie header for the refresh cookie, whole. */
  private static Optional<String> refreshSetCookie(HttpResponse<?> res) {
    return res.headers().allValues("Set-Cookie").stream().filter(c -> c.startsWith("kd_refresh=")).findFirst();
  }

  /** "kd_refresh=<value>", ready for a Cookie header. */
  private static String refreshCookie(HttpResponse<?> res) {
    return refreshSetCookie(res).map(c -> c.split(";", 2)[0]).orElseThrow();
  }

  private HttpResponse<String> refresh(String cookie) throws Exception {
    return send("POST", "/api/v1/auth/refresh", null, "Cookie", cookie, "X-Requested-With", "KarthikDocs");
  }

  private HttpResponse<String> me(String accessToken) throws Exception {
    return send("GET", "/api/v1/auth/me", null, "Authorization", "Bearer " + accessToken);
  }

  private String token(Instant issuedAt, Instant expiresAt, String issuer, UUID subject) {
    JwtClaimsSet claims = JwtClaimsSet.builder().issuer(issuer).subject(subject.toString())
        .issuedAt(issuedAt).expiresAt(expiresAt).build();
    return jwtEncoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims)).getTokenValue();
  }

  // ── registration ─────────────────────────────────────────────────────

  @Test
  void registerCreatesTheUserAndNeverReturnsOrStoresThePassword() throws Exception {
    String email = uniqueEmail();
    HttpResponse<String> res = register(email.toUpperCase(), PASSWORD);
    assertThat(res.statusCode()).isEqualTo(201);
    assertThat(res.body()).contains("\"email\":\"" + email + "\"").contains("\"firstName\":\"Asha\"")
        .doesNotContain(PASSWORD).doesNotContainIgnoringCase("password");
    String hash = jdbc.queryForObject("select password_hash from users where email = ?", String.class, email);
    assertThat(hash).startsWith("{bcrypt}$2").doesNotContain(PASSWORD);
  }

  @Test
  void duplicateEmailIsRejectedWhateverTheCase() throws Exception {
    String email = uniqueEmail();
    assertThat(register(email, PASSWORD).statusCode()).isEqualTo(201);
    HttpResponse<String> again = register(email.toUpperCase(), PASSWORD);
    assertThat(again.statusCode()).isEqualTo(409);
    assertThat(again.body()).contains("\"code\":\"email_taken\"");
  }

  @Test
  void invalidRegistrationListsTheFieldErrors() throws Exception {
    HttpResponse<String> res = register("not-an-email", "short");
    assertThat(res.statusCode()).isEqualTo(400);
    assertThat(res.headers().firstValue("Content-Type")).hasValueSatisfying(ct -> assertThat(ct).startsWith("application/problem+json"));
    assertThat(res.body()).contains("\"code\":\"validation_failed\"").contains("\"email\":").contains("\"password\":");
  }

  // ── login and access tokens ──────────────────────────────────────────

  @Test
  void wrongPasswordAndUnknownEmailFailTheSameWay() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    HttpResponse<String> wrong = login(email, "wrong-password-123");
    HttpResponse<String> unknown = login(uniqueEmail(), PASSWORD);
    assertThat(wrong.statusCode()).isEqualTo(401);
    assertThat(unknown.statusCode()).isEqualTo(401);
    assertThat(json(wrong.body(), "code")).isEqualTo("invalid_credentials").isEqualTo(json(unknown.body(), "code"));
    assertThat(json(wrong.body(), "detail")).isEqualTo(json(unknown.body(), "detail"));
    assertThat(refreshSetCookie(wrong)).isEmpty();
  }

  @Test
  void loginIssuesAnAccessTokenAndAHardenedRefreshCookie() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    HttpResponse<String> res = login(email, PASSWORD);
    assertThat(res.statusCode()).isEqualTo(200);
    assertThat(json(res.body(), "tokenType")).isEqualTo("Bearer");
    assertThat(res.body()).contains("\"expiresIn\":").doesNotContain("refreshToken");
    assertThat(res.headers().firstValue("Cache-Control")).hasValue("no-store");
    String cookie = refreshSetCookie(res).orElseThrow();
    assertThat(cookie).contains("HttpOnly").contains("Secure").contains("SameSite=Strict")
        .contains("Path=/api/v1/auth").contains("Max-Age=1209600");

    HttpResponse<String> me = me(json(res.body(), "accessToken"));
    assertThat(me.statusCode()).isEqualTo(200);
    assertThat(me.body()).contains("\"email\":\"" + email + "\"");
  }

  @Test
  void meRejectsMissingTamperedExpiredAndForeignTokens() throws Exception {
    String email = uniqueEmail();
    UUID id = UUID.fromString(json(register(email, PASSWORD).body(), "id"));
    String good = json(login(email, PASSWORD).body(), "accessToken");
    Instant now = Instant.now();

    HttpResponse<String> none = send("GET", "/api/v1/auth/me", null);
    assertThat(none.statusCode()).isEqualTo(401);
    assertThat(none.body()).contains("\"code\":\"unauthorized\"");

    String tampered = good.substring(0, good.length() - 2) + (good.endsWith("A") ? "BB" : "AA");
    String expired = token(now.minus(2, ChronoUnit.HOURS), now.minus(1, ChronoUnit.HOURS), "karthik-docs", id);
    String foreign = token(now, now.plus(10, ChronoUnit.MINUTES), "someone-else", id);
    for (String bad : List.of(tampered, expired, foreign)) {
      HttpResponse<String> res = me(bad);
      assertThat(res.statusCode()).isEqualTo(401);
      assertThat(res.body()).contains("\"code\":\"token_invalid\"");
      assertThat(res.headers().firstValue("WWW-Authenticate")).hasValueSatisfying(v -> assertThat(v).contains("invalid_token"));
    }
    assertThat(me(good).statusCode()).isEqualTo(200);
  }

  @Test
  void disabledAccountsCannotSignInOrUseTheirTokens() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    String access = json(login(email, PASSWORD).body(), "accessToken");
    jdbc.update("update users set status = 'DISABLED' where email = ?", email);
    assertThat(login(email, PASSWORD).statusCode()).isEqualTo(401);
    assertThat(me(access).statusCode()).isEqualTo(401);
  }

  // ── refresh rotation, reuse detection, logout ────────────────────────

  @Test
  void refreshRotatesAndReuseRevokesTheWholeSession() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    String first = refreshCookie(login(email, PASSWORD));

    HttpResponse<String> r1 = refresh(first);
    assertThat(r1.statusCode()).isEqualTo(200);
    String second = refreshCookie(r1);
    assertThat(second).isNotEqualTo(first);
    assertThat(me(json(r1.body(), "accessToken")).statusCode()).isEqualTo(200);

    /* The first token again: someone else has it. Everything in the session is revoked. */
    HttpResponse<String> reuse = refresh(first);
    assertThat(reuse.statusCode()).isEqualTo(401);
    assertThat(reuse.body()).contains("\"code\":\"refresh_reused\"");
    assertThat(refresh(second).statusCode()).isEqualTo(401);

    Integer active = jdbc.queryForObject("""
        select count(*) from refresh_tokens t join users u on u.id = t.user_id
        where u.email = ? and t.revoked_at is null""", Integer.class, email);
    assertThat(active).isZero();
  }

  @Test
  void refreshNeedsTheAppHeaderAndACookie() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    String cookie = refreshCookie(login(email, PASSWORD));

    HttpResponse<String> noHeader = send("POST", "/api/v1/auth/refresh", null, "Cookie", cookie);
    assertThat(noHeader.statusCode()).isEqualTo(403);
    assertThat(noHeader.body()).contains("\"code\":\"csrf_header_missing\"");

    HttpResponse<String> noCookie = send("POST", "/api/v1/auth/refresh", null, "X-Requested-With", "KarthikDocs");
    assertThat(noCookie.statusCode()).isEqualTo(401);
    assertThat(noCookie.body()).contains("\"code\":\"refresh_missing\"");

    assertThat(refresh(cookie).statusCode()).isEqualTo(200);   // header-less attempt didn't burn the token
  }

  @Test
  void logoutEndsTheSessionAndClearsTheCookie() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    String cookie = refreshCookie(login(email, PASSWORD));

    HttpResponse<String> out = send("POST", "/api/v1/auth/logout", null, "Cookie", cookie, "X-Requested-With", "KarthikDocs");
    assertThat(out.statusCode()).isEqualTo(204);
    assertThat(refreshSetCookie(out)).hasValueSatisfying(c -> assertThat(c).startsWith("kd_refresh=;").contains("Max-Age=0"));

    HttpResponse<String> after = refresh(cookie);
    assertThat(after.statusCode()).isEqualTo(401);
    assertThat(after.body()).contains("\"code\":\"refresh_invalid\"");
  }

  @Test
  void refreshTokensAreStoredOnlyAsHashes() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    String value = refreshCookie(login(email, PASSWORD)).substring("kd_refresh=".length());
    List<String> hashes = jdbc.queryForList(
        "select t.token_hash from refresh_tokens t join users u on u.id = t.user_id where u.email = ?", String.class, email);
    assertThat(hashes).containsExactly(TokenService.hash(value)).doesNotContain(value);
  }

  // ── rate limiting and CORS ───────────────────────────────────────────

  @Test
  void repeatedFailedLoginsForOneEmailAreThrottled() throws Exception {
    String email = uniqueEmail();
    register(email, PASSWORD);
    List<Integer> codes = new ArrayList<>();
    for (int i = 0; i < 5; i++) codes.add(login(email, "wrong-password-" + i).statusCode());
    assertThat(codes).containsOnly(401);

    HttpResponse<String> sixth = login(email, PASSWORD);   // even the right password waits now
    assertThat(sixth.statusCode()).isEqualTo(429);
    assertThat(sixth.body()).contains("\"code\":\"rate_limited\"");
    assertThat(sixth.headers().firstValue("Retry-After")).hasValueSatisfying(v -> assertThat(Long.parseLong(v)).isPositive());
  }

  @Test
  void corsAllowsTheEditorOriginOnly() throws Exception {
    HttpResponse<String> ok = send("OPTIONS", "/api/v1/auth/refresh", null,
        "Origin", "http://localhost:5173", "Access-Control-Request-Method", "POST",
        "Access-Control-Request-Headers", "x-requested-with");
    assertThat(ok.statusCode()).isEqualTo(200);
    assertThat(ok.headers().firstValue("Access-Control-Allow-Origin")).hasValue("http://localhost:5173");
    assertThat(ok.headers().firstValue("Access-Control-Allow-Credentials")).hasValue("true");

    HttpResponse<String> evil = send("OPTIONS", "/api/v1/auth/refresh", null,
        "Origin", "https://evil.example", "Access-Control-Request-Method", "POST");
    assertThat(evil.statusCode()).isEqualTo(403);
    assertThat(evil.headers().firstValue("Access-Control-Allow-Origin")).isEmpty();
  }
}
