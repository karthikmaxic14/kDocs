package com.karthikdocs.common.error;

import java.net.URI;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

/**
 * One error format for the whole API: RFC 9457 problem details
 * (application/problem+json) with two extra members the frontend can rely on:
 * {@code code} (stable, machine-readable) and {@code timestamp}.
 * Validation failures add {@code errors}: field → message.
 * Unexpected exceptions are logged with their stack trace and answered without internals.
 */
@RestControllerAdvice
public class ApiExceptionHandler extends ResponseEntityExceptionHandler {

  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  @ExceptionHandler(ApiException.class)
  ResponseEntity<Object> handleApi(ApiException ex, WebRequest request) {
    ProblemDetail body = ProblemDetail.forStatusAndDetail(ex.getStatus(), ex.getMessage());
    body.setProperty("code", ex.getCode());
    ex.getProperties().forEach(body::setProperty);
    HttpHeaders headers = new HttpHeaders();
    if (ex.getRetryAfterSeconds() != null) {
      headers.set(HttpHeaders.RETRY_AFTER, String.valueOf(ex.getRetryAfterSeconds()));
    }
    return handleExceptionInternal(ex, body, headers, ex.getStatus(), request);
  }

  @ExceptionHandler(Exception.class)
  ResponseEntity<Object> handleUnexpected(Exception ex, WebRequest request) {
    log.error("Unhandled error", ex);
    ProblemDetail body = ProblemDetail.forStatusAndDetail(HttpStatus.INTERNAL_SERVER_ERROR,
        "Something went wrong on the server.");
    body.setProperty("code", "internal_error");
    return handleExceptionInternal(ex, body, new HttpHeaders(), HttpStatus.INTERNAL_SERVER_ERROR, request);
  }

  @Override
  protected ResponseEntity<Object> handleMethodArgumentNotValid(MethodArgumentNotValidException ex,
      HttpHeaders headers, HttpStatusCode status, WebRequest request) {
    ProblemDetail body = ex.getBody();
    body.setDetail("Some fields are missing or invalid.");
    body.setProperty("code", "validation_failed");
    Map<String, String> errors = new LinkedHashMap<>();
    ex.getBindingResult().getFieldErrors()
        .forEach(fe -> errors.putIfAbsent(fe.getField(), fe.getDefaultMessage()));
    body.setProperty("errors", errors);
    return handleExceptionInternal(ex, body, headers, status, request);
  }

  /** An unreadable body: 413 when a compressed upload grows past its limit, otherwise the usual 400. */
  @Override
  protected ResponseEntity<Object> handleHttpMessageNotReadable(org.springframework.http.converter.HttpMessageNotReadableException ex,
      HttpHeaders headers, HttpStatusCode status, WebRequest request) {
    for (Throwable t = ex; t != null; t = t.getCause()) {
      if (t instanceof com.karthikdocs.generation.GzipRequestFilter.TooLarge) {
        return handleApi(new ApiException(HttpStatus.CONTENT_TOO_LARGE, "generation_too_large",
            "These documents are too large to generate in one job. Try fewer rows at a time."), request);
      }
    }
    return super.handleHttpMessageNotReadable(ex, headers, status, request);
  }

  /** Every problem response gets a stable code, a timestamp and the request path. */
  @Override
  protected ResponseEntity<Object> createResponseEntity(Object body, HttpHeaders headers,
      HttpStatusCode status, WebRequest request) {
    if (body instanceof ProblemDetail pd) {
      if (pd.getProperties() == null || !pd.getProperties().containsKey("code")) {
        pd.setProperty("code", defaultCode(status));
      }
      pd.setProperty("timestamp", Instant.now().toString());
      String requestId = org.slf4j.MDC.get(com.karthikdocs.common.web.RequestIdFilter.MDC_KEY);
      if (requestId != null) pd.setProperty("requestId", requestId);   // quote it in support requests
      String path = request.getDescription(false).replaceFirst("^uri=", "");
      if (pd.getInstance() == null && !path.isBlank()) {
        pd.setInstance(URI.create(path));
      }
    }
    return super.createResponseEntity(body, headers, status, request);
  }

  private static String defaultCode(HttpStatusCode status) {
    HttpStatus s = HttpStatus.resolve(status.value());
    return s == null ? "error_" + status.value() : s.name().toLowerCase();
  }
}
