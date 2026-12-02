package com.karthikdocs;

import java.nio.file.Path;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.springframework.boot.SpringApplication;

/**
 * Run the API locally without Docker:  mvn spring-boot:test-run
 * Starts a real PostgreSQL from bundled binaries on port 5433, keeping its data
 * in backend/.local/postgres between runs, then starts the API on port 8090.
 * (With Docker, use docker-compose.yml and mvn spring-boot:run instead.)
 * Lives in the test sources, so none of this ships in the application jar.
 */
public final class LocalDevApplication {

  private LocalDevApplication() {}

  public static void main(String[] args) throws Exception {
    EmbeddedPostgres pg = EmbeddedPostgres.builder()
        .setPort(5433)
        .setDataDirectory(Path.of(".local", "postgres"))
        .setCleanDataDirectory(false)
        .start();
    Runtime.getRuntime().addShutdownHook(new Thread(() -> {
      try { pg.close(); } catch (Exception ignored) { /* JVM is exiting */ }
    }));
    System.setProperty("spring.datasource.url", pg.getJdbcUrl("postgres", "postgres"));
    System.setProperty("spring.datasource.username", "postgres");
    System.setProperty("spring.datasource.password", "");
    /* 8080 is often taken on dev machines (Apache, other APIs): default to 8090
       here; SERVER_PORT or --server.port still win. */
    if (System.getenv("SERVER_PORT") == null && System.getProperty("server.port") == null) {
      System.setProperty("server.port", "8090");
    }
    SpringApplication.run(KarthikDocsApplication.class, args);
  }
}
