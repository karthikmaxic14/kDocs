package com.karthikdocs.generation;

import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.Enumeration;
import java.util.zip.GZIPInputStream;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Generation uploads may be gzip-compressed (Content-Encoding: gzip): the editor compresses
 * the laid-out pages, which shrinks them about tenfold. Only for POST …/generations, and
 * the decompressed size is capped at max-request-bytes (a "zip bomb" gets 413).
 */
@Component
public class GzipRequestFilter extends OncePerRequestFilter {

  private final GenerationProperties props;

  public GzipRequestFilter(GenerationProperties props) {
    this.props = props;
  }

  @Override
  protected boolean shouldNotFilter(HttpServletRequest req) {
    return !"POST".equals(req.getMethod()) || !"gzip".equalsIgnoreCase(req.getHeader("Content-Encoding"))
        || !req.getRequestURI().matches("/api/v1/documents/[^/]+/generations/?");
  }

  @Override
  protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
      throws ServletException, IOException {
    long max = props.maxRequestBytes() + 1_048_576;      // the JSON around the content
    chain.doFilter(new HttpServletRequestWrapper(req) {
      private ServletInputStream stream;

      @Override
      public ServletInputStream getInputStream() throws IOException {
        if (stream == null) stream = new Inflating(new GZIPInputStream(req.getInputStream(), 1 << 16), max);
        return stream;
      }

      @Override
      public String getHeader(String name) {
        return "Content-Encoding".equalsIgnoreCase(name) || "Content-Length".equalsIgnoreCase(name) ? null : super.getHeader(name);
      }

      @Override
      public Enumeration<String> getHeaders(String name) {
        return "Content-Encoding".equalsIgnoreCase(name) || "Content-Length".equalsIgnoreCase(name)
            ? Collections.emptyEnumeration() : super.getHeaders(name);
      }

      @Override
      public int getContentLength() {
        return -1;
      }

      @Override
      public long getContentLengthLong() {
        return -1;
      }
    }, res);
  }

  /** A size-capped view of the decompressed body. */
  static final class Inflating extends ServletInputStream {
    private final InputStream in;
    private final long max;
    private long read;
    private boolean finished;

    Inflating(InputStream in, long max) {
      this.in = in;
      this.max = max;
    }

    private void count(long n) throws IOException {
      if (n < 0) {
        finished = true;
        return;
      }
      read += n;
      if (read > max) throw new TooLarge();
    }

    @Override
    public int read() throws IOException {
      int b = in.read();
      count(b < 0 ? -1 : 1);
      return b;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
      int n = in.read(b, off, len);
      count(n);
      return n;
    }

    @Override
    public boolean isFinished() {
      return finished;
    }

    @Override
    public boolean isReady() {
      return true;
    }

    @Override
    public void setReadListener(ReadListener listener) {
      throw new UnsupportedOperationException();
    }

    @Override
    public void close() throws IOException {
      in.close();
    }
  }

  /** The upload decompresses to more than allowed. */
  public static final class TooLarge extends IOException {
    TooLarge() {
      super("Decompressed request body too large");
    }
  }
}
