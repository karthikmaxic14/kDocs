package com.karthikdocs.generation;

import java.io.IOException;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.Map;

import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * The client of the internal PDF renderer (renderer/server.mjs): one finished
 * HTML document in, PDF bytes out. Retries while the renderer is busy (503).
 */
@Component
public class PdfRenderer {

  /** A PDF couldn't be made; the message is safe to show. */
  public static class RenderException extends RuntimeException {
    public RenderException(String message, Throwable cause) {
      super(message, cause);
    }
  }

  private final GenerationProperties props;
  private final JsonMapper json;
  private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

  public PdfRenderer(GenerationProperties props, JsonMapper json) {
    this.props = props;
    this.json = json;
  }

  public byte[] render(String html, double width, double height) {
    byte[] body = json.writeValueAsBytes(Map.of("html", html, "width", width, "height", height));
    HttpRequest req = HttpRequest.newBuilder(URI.create(props.rendererUrl().replaceAll("/+$", "") + "/pdf"))
        .timeout(props.renderTimeout())
        .header("Content-Type", "application/json")
        .POST(HttpRequest.BodyPublishers.ofByteArray(body))
        .build();
    for (int attempt = 1; ; attempt++) {
      HttpResponse<byte[]> res;
      try {
        res = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
      } catch (ConnectException e) {
        throw new RenderException("The PDF service isn't running. Please try again shortly.", e);
      } catch (HttpTimeoutException e) {
        throw new RenderException("Making a PDF took too long.", e);
      } catch (IOException e) {
        throw new RenderException("Couldn't reach the PDF service.", e);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new RenderException("Stopped.", e);
      }
      if (res.statusCode() == 200) return res.body();
      if (res.statusCode() == 503 && attempt < 5) {
        sleep(attempt * 1000L);
        continue;
      }
      throw new RenderException(res.statusCode() == 413 ? "A document is too large to make into a PDF."
          : "The PDF service couldn't make a PDF (" + res.statusCode() + ").", null);
    }
  }

  private static void sleep(long ms) {
    try {
      Thread.sleep(ms);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new RenderException("Stopped.", e);
    }
  }
}
