package com.karthikdocs.auth;

import java.time.Duration;
import java.time.Instant;

import com.karthikdocs.auth.AuthDtos.LoginRequest;
import com.karthikdocs.auth.AuthDtos.MeResponse;
import com.karthikdocs.auth.AuthDtos.RegisterRequest;
import com.karthikdocs.auth.AuthDtos.RegistrationResponse;
import com.karthikdocs.auth.AuthDtos.TokenResponse;
import com.karthikdocs.auth.AuthDtos.UserResponse;
import com.karthikdocs.auth.AuthService.Session;
import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.organization.OrgRole;
import com.karthikdocs.organization.OrganizationDtos.OrganizationResponse;
import com.karthikdocs.organization.OrganizationService;
import com.karthikdocs.security.CurrentUser;
import com.karthikdocs.user.User;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import com.karthikdocs.workspace.WorkspaceRole;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * /api/v1/auth
 *
 * Trust boundary: the access token is sent by the app in the Authorization
 * header (never automatic, so no CSRF exposure). The refresh token lives in an
 * HttpOnly, SameSite=Strict cookie scoped to /api/v1/auth, so browsers attach it
 * automatically: the two endpoints that read it (refresh, logout) also require
 * the X-Requested-With header, which a cross-site form or image can't send and a
 * cross-origin script can't send without passing CORS.
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

  public static final String CSRF_HEADER = "X-Requested-With";

  private final AuthService auth;
  private final AuthProperties props;
  private final CurrentUser currentUser;
  private final OrganizationService organizations;

  public AuthController(AuthService auth, AuthProperties props, CurrentUser currentUser, OrganizationService organizations) {
    this.auth = auth;
    this.props = props;
    this.currentUser = currentUser;
    this.organizations = organizations;
  }

  /** Creates the account, its own organization and a default workspace. Sign in afterwards with /login. */
  @PostMapping("/register")
  public ResponseEntity<RegistrationResponse> register(@Valid @RequestBody RegisterRequest req, HttpServletRequest http) {
    AuthService.Registration r = auth.register(req, clientIp(http));
    return ResponseEntity.status(HttpStatus.CREATED).body(new RegistrationResponse(
        UserResponse.of(r.user()),
        OrganizationResponse.of(r.created().organization(), OrgRole.OWNER),
        WorkspaceResponse.of(r.created().workspace(), WorkspaceRole.WORKSPACE_ADMIN)));
  }

  @PostMapping("/login")
  public ResponseEntity<TokenResponse> login(@Valid @RequestBody LoginRequest req, HttpServletRequest http) {
    return signedIn(auth.login(req.email(), req.password(), clientIp(http)));
  }

  @PostMapping("/refresh")
  public ResponseEntity<TokenResponse> refresh(
      @CookieValue(name = "${app.auth.cookie.name:kd_refresh}", required = false) String refreshCookie,
      @RequestHeader(name = CSRF_HEADER, required = false) String csrf, HttpServletRequest http) {
    requireCsrfHeader(csrf);
    return signedIn(auth.refresh(refreshCookie, clientIp(http)));
  }

  @PostMapping("/logout")
  public ResponseEntity<Void> logout(
      @CookieValue(name = "${app.auth.cookie.name:kd_refresh}", required = false) String refreshCookie,
      @RequestHeader(name = CSRF_HEADER, required = false) String csrf) {
    requireCsrfHeader(csrf);
    auth.logout(refreshCookie);
    return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE, cookie("", Duration.ZERO).toString()).build();
  }

  /** The signed-in user, their organizations and the workspaces they can see in each. */
  @GetMapping("/me")
  public MeResponse me(@AuthenticationPrincipal Jwt jwt) {
    User user = currentUser.require(jwt);
    return new MeResponse(UserResponse.of(user), organizations.overviewFor(user.getId()));
  }

  private ResponseEntity<TokenResponse> signedIn(Session s) {
    long expiresIn = Math.max(0, Duration.between(Instant.now(), s.accessToken().expiresAt()).toSeconds());
    TokenResponse body = new TokenResponse(s.accessToken().value(), "Bearer", expiresIn, s.accessToken().expiresAt(),
        UserResponse.of(s.user()));
    return ResponseEntity.ok()
        .header(HttpHeaders.SET_COOKIE, cookie(s.refreshToken(), props.refreshTokenTtl()).toString())
        .header(HttpHeaders.CACHE_CONTROL, "no-store")
        .body(body);
  }

  private ResponseCookie cookie(String value, Duration maxAge) {
    AuthProperties.Cookie c = props.cookie();
    return ResponseCookie.from(c.name(), value)
        .httpOnly(true).secure(c.secure()).sameSite(c.sameSite()).path(c.path()).maxAge(maxAge).build();
  }

  private static void requireCsrfHeader(String value) {
    if (value == null || value.isBlank()) {
      throw new ApiException(HttpStatus.FORBIDDEN, "csrf_header_missing",
          "This request must come from the Karthik Docs app (missing " + CSRF_HEADER + " header).");
    }
  }

  /** The caller's address. Behind a proxy, enable forwarded headers (server.forward-headers-strategy). */
  private static String clientIp(HttpServletRequest http) {
    return http.getRemoteAddr();
  }
}
