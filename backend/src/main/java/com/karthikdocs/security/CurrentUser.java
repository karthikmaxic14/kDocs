package com.karthikdocs.security;

import java.util.UUID;

import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.user.User;
import com.karthikdocs.user.UserRepository;
import org.springframework.http.HttpStatus;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;

/**
 * The signed-in user behind a verified access token. Also checks the account is
 * still active: otherwise a token would outlive a disabled account by up to 15 minutes.
 */
@Component
public class CurrentUser {

  private final UserRepository users;

  public CurrentUser(UserRepository users) {
    this.users = users;
  }

  public User require(Jwt jwt) {
    UUID id = jwt == null ? null : parse(jwt.getSubject());
    if (id == null) throw unauthorized();
    return users.findById(id).filter(User::canSignIn).orElseThrow(CurrentUser::unauthorized);
  }

  public UUID id(Jwt jwt) {
    return require(jwt).getId();
  }

  private static UUID parse(String s) {
    try {
      return UUID.fromString(s);
    } catch (RuntimeException e) {
      return null;
    }
  }

  private static ApiException unauthorized() {
    return new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Please sign in.");
  }
}
