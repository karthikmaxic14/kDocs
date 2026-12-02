package com.karthikdocs.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;

import com.karthikdocs.user.User;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.stereotype.Component;

/**
 * Makes tokens. Access tokens carry only identity (sub = user id, email):
 * organization and workspace roles change, so they are looked up per request,
 * never baked into a token that lives 15 minutes.
 */
@Component
public class TokenService {

  /** An access token and when it expires. */
  public record AccessToken(String value, Instant expiresAt) {}

  private final JwtEncoder encoder;
  private final AuthProperties props;
  private final Clock clock;
  private final SecureRandom random = new SecureRandom();

  public TokenService(JwtEncoder encoder, AuthProperties props, Clock clock) {
    this.encoder = encoder;
    this.props = props;
    this.clock = clock;
  }

  public AccessToken accessTokenFor(User user) {
    Instant now = clock.instant();
    Instant exp = now.plus(props.accessTokenTtl());
    JwtClaimsSet claims = JwtClaimsSet.builder()
        .issuer(props.issuer())
        .subject(user.getId().toString())
        .issuedAt(now)
        .expiresAt(exp)
        .id(UUID.randomUUID().toString())
        .claim("email", user.getEmail())
        .build();
    String value = encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims)).getTokenValue();
    return new AccessToken(value, exp);
  }

  /** A new opaque refresh token: 256 random bits, URL-safe. Only its hash is stored. */
  public String newRefreshTokenValue() {
    byte[] b = new byte[32];
    random.nextBytes(b);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
  }

  public static String hash(String refreshToken) {
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(sha.digest(refreshToken.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("SHA-256 unavailable", e);
    }
  }
}
