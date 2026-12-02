package com.karthikdocs.security;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;

import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

import com.karthikdocs.auth.AuthProperties;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;

/**
 * Access tokens: HS256 JWTs signed with app.auth.jwt-secret (APP_JWT_SECRET).
 * The decoder checks signature, expiry and issuer. No secret configured → a
 * random one per start, with a warning: fine for local development, never for
 * production (every restart would sign everyone out).
 */
@Configuration
public class JwtConfig {

  private static final Logger log = LoggerFactory.getLogger(JwtConfig.class);

  @Bean
  public SecretKey jwtSigningKey(AuthProperties props) {
    byte[] key;
    if (props.jwtSecret() == null || props.jwtSecret().isBlank()) {
      if (props.requireJwtSecret()) {
        throw new IllegalStateException("APP_JWT_SECRET is required in this environment (32+ random bytes, "
            + "e.g. `openssl rand -base64 48`). Refusing to start with a throwaway signing key.");
      }
      key = new byte[32];
      new SecureRandom().nextBytes(key);
      log.warn("APP_JWT_SECRET is not set: using a random signing key for this run. "
          + "Access tokens stop working on restart. Set APP_JWT_SECRET (32+ bytes) outside local development.");
    } else {
      key = props.jwtSecret().getBytes(StandardCharsets.UTF_8);
      if (key.length < 32) {
        /* Base64 secrets are accepted too. */
        try { key = Base64.getDecoder().decode(props.jwtSecret()); } catch (IllegalArgumentException ignored) { /* not base64 */ }
      }
      if (key.length < 32) {
        throw new IllegalStateException("APP_JWT_SECRET must be at least 32 bytes (256 bits) for HS256.");
      }
    }
    return new SecretKeySpec(key, "HmacSHA256");
  }

  @Bean
  JwtEncoder jwtEncoder(SecretKey jwtSigningKey) {
    return new NimbusJwtEncoder(new ImmutableSecret<>(jwtSigningKey));
  }

  @Bean
  JwtDecoder jwtDecoder(SecretKey jwtSigningKey, AuthProperties props) {
    NimbusJwtDecoder decoder = NimbusJwtDecoder.withSecretKey(jwtSigningKey).macAlgorithm(MacAlgorithm.HS256).build();
    decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(JwtValidators.createDefaultWithIssuer(props.issuer())));
    return decoder;
  }
}
