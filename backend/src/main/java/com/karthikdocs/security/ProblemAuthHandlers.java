package com.karthikdocs.security;

import java.io.IOException;
import java.time.Instant;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.server.resource.InvalidBearerTokenException;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.stereotype.Component;

/**
 * 401 / 403 from Spring Security in the same problem-details format as every
 * other API error (these happen before any controller, so the
 * @RestControllerAdvice can't produce them).
 */
@Component
public class ProblemAuthHandlers implements AuthenticationEntryPoint, AccessDeniedHandler {

  @Override
  public void commence(HttpServletRequest req, HttpServletResponse res, AuthenticationException ex) throws IOException {
    boolean badToken = ex instanceof InvalidBearerTokenException;
    res.setHeader(HttpHeaders.WWW_AUTHENTICATE, badToken ? "Bearer error=\"invalid_token\"" : "Bearer");
    write(req, res, 401, "Unauthorized", badToken ? "token_invalid" : "unauthorized",
        badToken ? "Your sign-in has expired or isn't valid. Please sign in again." : "Please sign in.");
  }

  @Override
  public void handle(HttpServletRequest req, HttpServletResponse res, AccessDeniedException ex) throws IOException {
    write(req, res, 403, "Forbidden", "forbidden", "You don't have access to this.");
  }

  private static void write(HttpServletRequest req, HttpServletResponse res, int status, String title, String code,
      String detail) throws IOException {
    res.setStatus(status);
    res.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
    res.setCharacterEncoding("UTF-8");
    res.getWriter().write("{\"type\":\"about:blank\",\"title\":" + q(title) + ",\"status\":" + status
        + ",\"detail\":" + q(detail) + ",\"instance\":" + q(req.getRequestURI()) + ",\"code\":" + q(code)
        + ",\"timestamp\":" + q(Instant.now().toString())
        + (org.slf4j.MDC.get("requestId") != null ? ",\"requestId\":" + q(org.slf4j.MDC.get("requestId")) : "") + "}");
  }

  /** JSON string literal. */
  private static String q(String s) {
    StringBuilder b = new StringBuilder("\"");
    for (char c : (s == null ? "" : s).toCharArray()) {
      switch (c) {
        case '"' -> b.append("\\\"");
        case '\\' -> b.append("\\\\");
        case '\n' -> b.append("\\n");
        case '\r' -> b.append("\\r");
        case '\t' -> b.append("\\t");
        default -> {
          if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
          else b.append(c);
        }
      }
    }
    return b.append('"').toString();
  }
}
