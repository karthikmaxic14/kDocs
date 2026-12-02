package com.karthikdocs.auth;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

import com.karthikdocs.auth.AuthDtos.RegisterRequest;
import com.karthikdocs.auth.RefreshToken.RevokedReason;
import com.karthikdocs.auth.TokenService.AccessToken;
import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.common.ratelimit.RateLimiter;
import com.karthikdocs.organization.OrganizationService;
import com.karthikdocs.user.User;
import com.karthikdocs.user.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Accounts and sign-in sessions.
 *
 * A session is a refresh-token family. Every refresh rotates the token: the
 * presented one is revoked (ROTATED) and a successor issued in the same family.
 * Presenting a token that was already rotated means two parties hold it, so the
 * whole family is revoked (REUSE_DETECTED) and everyone must sign in again.
 * Those revocations must stick even though the call then fails, hence
 * noRollbackFor = ApiException.
 */
@Service
public class AuthService {

  private static final Logger log = LoggerFactory.getLogger(AuthService.class);

  /** A session just started or continued: who, the access token, and the new refresh token. */
  public record Session(User user, AccessToken accessToken, String refreshToken) {}

  private final UserRepository users;
  private final OrganizationService organizations;
  private final RefreshTokenRepository refreshTokens;
  private final PasswordEncoder passwordEncoder;
  private final TokenService tokens;
  private final RateLimiter rateLimiter;
  private final AuthProperties props;
  private final Clock clock;
  /** Compared against when the email is unknown, so both cases take as long. */
  private final String dummyHash;

  public AuthService(UserRepository users, OrganizationService organizations, RefreshTokenRepository refreshTokens,
      PasswordEncoder passwordEncoder, TokenService tokens, RateLimiter rateLimiter, AuthProperties props, Clock clock) {
    this.users = users;
    this.organizations = organizations;
    this.refreshTokens = refreshTokens;
    this.passwordEncoder = passwordEncoder;
    this.tokens = tokens;
    this.rateLimiter = rateLimiter;
    this.props = props;
    this.clock = clock;
    this.dummyHash = passwordEncoder.encode("not-a-real-password-" + UUID.randomUUID());
  }

  static String normalizeEmail(String email) {
    return email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
  }

  /** What registration made. */
  public record Registration(User user, OrganizationService.Created created) {}

  /**
   * One transaction: the user, a new organization they own, its default
   * workspace, and both memberships. Any failure leaves none of it behind.
   */
  @Transactional
  public Registration register(RegisterRequest req, String clientIp) {
    limit("register:" + clientIp, props.rateLimit().registerPerIp(), props.rateLimit().registerWindow());
    String email = normalizeEmail(req.email());
    /* BCrypt reads at most 72 bytes; longer (multi-byte) passwords would be silently cut. */
    if (req.password().getBytes(StandardCharsets.UTF_8).length > 72) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "password_too_long", "That password is too long. Use a shorter one.");
    }
    if (users.existsByEmailIgnoreCase(email)) {
      throw emailTaken();
    }
    User user = new User(email, passwordEncoder.encode(req.password()), req.firstName().trim(), req.lastName().trim(), clock.instant());
    try {
      user = users.saveAndFlush(user);
    } catch (DataIntegrityViolationException e) {
      throw emailTaken();    // registered by a concurrent request a moment ago
    }
    String orgName = req.organizationName() == null || req.organizationName().isBlank()
        ? user.getFirstName() + "'s organization"
        : req.organizationName();
    return new Registration(user, organizations.createWithOwner(user, orgName));
  }

  @Transactional
  public Session login(String rawEmail, String password, String clientIp) {
    String email = normalizeEmail(rawEmail);
    limit("login-ip:" + clientIp, props.rateLimit().loginPerIp(), props.rateLimit().loginWindow());
    limit("login-email:" + email, props.rateLimit().loginPerEmail(), props.rateLimit().loginWindow());
    User user = users.findByEmailIgnoreCase(email).orElse(null);
    boolean ok = passwordEncoder.matches(password, user != null ? user.getPasswordHash() : dummyHash);
    if (user == null || !ok || !user.canSignIn()) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, "invalid_credentials", "The email or password is incorrect.");
    }
    rateLimiter.reset("login-email:" + email);
    return issue(user, UUID.randomUUID()).session();
  }

  @Transactional(noRollbackFor = ApiException.class)
  public Session refresh(String presented, String clientIp) {
    limit("refresh:" + clientIp, props.rateLimit().refreshPerIp(), props.rateLimit().refreshWindow());
    if (presented == null || presented.isBlank()) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, "refresh_missing", "You're signed out. Please sign in.");
    }
    Instant now = clock.instant();
    RefreshToken current = refreshTokens.findByHashForUpdate(TokenService.hash(presented))
        .orElseThrow(AuthService::refreshInvalid);
    if (current.isRevoked()) {
      if (current.getRevokedReason() != RevokedReason.LOGOUT) {
        int n = refreshTokens.revokeFamily(current.getFamilyId(), RevokedReason.REUSE_DETECTED, now);
        log.warn("Refresh token reuse detected for user {} (family {}); revoked {} active token(s)",
            current.getUserId(), current.getFamilyId(), n);
        throw new ApiException(HttpStatus.UNAUTHORIZED, "refresh_reused",
            "For your security you've been signed out. Please sign in again.");
      }
      throw refreshInvalid();
    }
    if (current.isExpired(now)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, "refresh_expired", "Your session has expired. Please sign in again.");
    }
    User user = users.findById(current.getUserId()).filter(User::canSignIn).orElse(null);
    if (user == null) {
      refreshTokens.revokeFamily(current.getFamilyId(), RevokedReason.LOGOUT, now);
      throw refreshInvalid();
    }
    Issued next = issue(user, current.getFamilyId());
    current.rotateTo(next.tokenId(), now);
    return next.session();
  }

  /** Ends the session the token belongs to. Unknown or missing tokens: nothing to do. */
  @Transactional
  public void logout(String presented) {
    if (presented == null || presented.isBlank()) return;
    refreshTokens.findByHashForUpdate(TokenService.hash(presented))
        .ifPresent(t -> refreshTokens.revokeFamily(t.getFamilyId(), RevokedReason.LOGOUT, clock.instant()));
  }

  private record Issued(Session session, UUID tokenId) {}

  /** A new refresh token in the given family (a new family = a new sign-in), plus an access token. */
  private Issued issue(User user, UUID familyId) {
    Instant now = clock.instant();
    String value = tokens.newRefreshTokenValue();
    RefreshToken row = refreshTokens.saveAndFlush(
        new RefreshToken(user.getId(), familyId, TokenService.hash(value), now, now.plus(props.refreshTokenTtl())));
    return new Issued(new Session(user, tokens.accessTokenFor(user), value), row.getId());
  }

  private void limit(String key, int max, java.time.Duration window) {
    long wait = rateLimiter.tryAcquire(key, max, window);
    if (wait > 0) throw ApiException.tooManyAttempts(wait);
  }

  private static ApiException emailTaken() {
    return new ApiException(HttpStatus.CONFLICT, "email_taken", "An account with this email already exists. Try signing in.");
  }

  private static ApiException refreshInvalid() {
    return new ApiException(HttpStatus.UNAUTHORIZED, "refresh_invalid", "You're signed out. Please sign in.");
  }
}
