package com.karthikdocs.support;

import java.io.IOException;
import java.io.UncheckedIOException;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.springframework.test.context.DynamicPropertyRegistry;

/**
 * A real PostgreSQL server for tests, started once per test JVM from bundled
 * binaries — no Docker needed. Same major version as docker-compose.yml.
 */
public final class TestPostgres {

  private static EmbeddedPostgres server;

  private TestPostgres() {}

  public static synchronized EmbeddedPostgres server() {
    if (server == null) {
      try {
        server = EmbeddedPostgres.builder().start();
      } catch (IOException e) {
        throw new UncheckedIOException("Could not start embedded PostgreSQL", e);
      }
      Runtime.getRuntime().addShutdownHook(new Thread(() -> {
        try { server.close(); } catch (IOException ignored) { /* JVM is exiting */ }
      }));
    }
    return server;
  }

  /** Point Spring's datasource at the embedded server. */
  public static void register(DynamicPropertyRegistry registry) {
    EmbeddedPostgres pg = server();
    registry.add("spring.datasource.url", () -> pg.getJdbcUrl("postgres", "postgres"));
    registry.add("spring.datasource.username", () -> "postgres");
    registry.add("spring.datasource.password", () -> "");
  }
}
