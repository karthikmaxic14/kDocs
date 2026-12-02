package com.karthikdocs.auth;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import com.karthikdocs.organization.OrganizationDtos.OrganizationOverview;
import com.karthikdocs.organization.OrganizationDtos.OrganizationResponse;
import com.karthikdocs.user.User;
import com.karthikdocs.workspace.WorkspaceDtos.WorkspaceResponse;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** Request and response bodies of /api/v1/auth. Entities never leave the API directly. */
public final class AuthDtos {

  private AuthDtos() {}

  public record RegisterRequest(
      @NotBlank(message = "Enter your first name.") @Size(max = 100, message = "Use at most 100 characters.") String firstName,
      @NotBlank(message = "Enter your last name.") @Size(max = 100, message = "Use at most 100 characters.") String lastName,
      @NotBlank(message = "Enter your email address.") @Email(message = "Enter a valid email address.")
      @Size(max = 254, message = "Use at most 254 characters.") String email,
      @NotBlank(message = "Choose a password.")
      @Size(min = 10, max = 64, message = "Use 10 to 64 characters.") String password,
      /* Optional: the organization created with the account (default: "<first name>'s organization"). */
      @Size(max = 120, message = "Use at most 120 characters.") String organizationName) {}

  /** What registration made: the account, its organization (owned) and default workspace (administered). */
  public record RegistrationResponse(UserResponse user, OrganizationResponse organization, WorkspaceResponse workspace) {}

  public record LoginRequest(
      @NotBlank(message = "Enter your email address.") String email,
      @NotBlank(message = "Enter your password.") String password) {}

  /** What the API says about a user. Never includes the password hash. */
  public record UserResponse(UUID id, String email, String firstName, String lastName, boolean emailVerified, Instant createdAt) {
    public static UserResponse of(User u) {
      return new UserResponse(u.getId(), u.getEmail(), u.getFirstName(), u.getLastName(), u.isEmailVerified(), u.getCreatedAt());
    }
  }

  /** Sign-in result. The refresh token is not here: it travels only in the HttpOnly cookie. */
  public record TokenResponse(String accessToken, String tokenType, long expiresIn, Instant expiresAt, UserResponse user) {}

  /** The signed-in user and everything they can reach. */
  public record MeResponse(UserResponse user, List<OrganizationOverview> organizations) {}
}
