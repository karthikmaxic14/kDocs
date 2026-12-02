package com.karthikdocs.auth;

import java.time.Duration;
import java.util.List;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * app.auth.* settings.
 *
 * @param jwtSecret       HMAC key for access tokens (≥ 32 bytes). Set APP_JWT_SECRET; when
 *                        empty a random key is generated at startup (tokens then die on restart).
 * @param requireJwtSecret refuse to start without jwtSecret (the prod profile sets this)
 * @param issuer          "iss" claim written and required on access tokens
 * @param accessTokenTtl  access-token lifetime (default 15 minutes)
 * @param refreshTokenTtl refresh-token lifetime; each rotation starts a new period (default 14 days)
 * @param cookie          the refresh-token cookie
 * @param corsAllowedOrigins browser origins allowed to call the API with credentials
 * @param rateLimit       attempt limits for the unauthenticated auth endpoints
 */
@ConfigurationProperties("app.auth")
public record AuthProperties(
    @DefaultValue("") String jwtSecret,
    @DefaultValue("false") boolean requireJwtSecret,
    @DefaultValue("karthik-docs") String issuer,
    @DefaultValue("15m") Duration accessTokenTtl,
    @DefaultValue("14d") Duration refreshTokenTtl,
    @DefaultValue Cookie cookie,
    @DefaultValue("http://localhost:5173") List<String> corsAllowedOrigins,
    @DefaultValue RateLimit rateLimit) {

  /**
   * @param name     cookie name
   * @param secure   Secure flag (browsers accept Secure cookies on http://localhost)
   * @param sameSite Strict: never sent on cross-site requests
   * @param path     sent only to the auth endpoints
   */
  public record Cookie(
      @DefaultValue("kd_refresh") String name,
      @DefaultValue("true") boolean secure,
      @DefaultValue("Strict") String sameSite,
      @DefaultValue("/api/v1/auth") String path) {}

  /** Attempts allowed per window: login per IP and per email, register and refresh per IP. */
  public record RateLimit(
      @DefaultValue("20") int loginPerIp,
      @DefaultValue("5") int loginPerEmail,
      @DefaultValue("5m") Duration loginWindow,
      @DefaultValue("10") int registerPerIp,
      @DefaultValue("1h") Duration registerWindow,
      @DefaultValue("60") int refreshPerIp,
      @DefaultValue("5m") Duration refreshWindow) {}
}
