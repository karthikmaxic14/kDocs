package com.karthikdocs.common.error;

import org.springframework.http.HttpStatus;

/**
 * An error the API reports on purpose: an HTTP status, a stable machine-readable
 * {@code code} (e.g. "document_not_found", "revision_conflict") and a message
 * that is safe to show to the user. {@code retryAfterSeconds} becomes a
 * Retry-After header (rate limits).
 */
public class ApiException extends RuntimeException {

  private final HttpStatus status;
  private final String code;
  private final Long retryAfterSeconds;

  public ApiException(HttpStatus status, String code, String message) {
    this(status, code, message, null);
  }

  public ApiException(HttpStatus status, String code, String message, Long retryAfterSeconds) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  public static ApiException tooManyAttempts(long retryAfterSeconds) {
    return new ApiException(HttpStatus.TOO_MANY_REQUESTS, "rate_limited",
        "Too many attempts. Please wait a few minutes and try again.", retryAfterSeconds);
  }

  public HttpStatus getStatus() {
    return status;
  }

  public String getCode() {
    return code;
  }

  public Long getRetryAfterSeconds() {
    return retryAfterSeconds;
  }
}
