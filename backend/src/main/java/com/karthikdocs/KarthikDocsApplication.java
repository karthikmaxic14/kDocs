package com.karthikdocs;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

/**
 * Karthik Docs API: a modular monolith. Each feature area (auth, organization,
 * workspace, document, …) gets its own package under com.karthikdocs as it is built.
 */
@SpringBootApplication
@ConfigurationPropertiesScan
public class KarthikDocsApplication {

  public static void main(String[] args) {
    SpringApplication.run(KarthikDocsApplication.class, args);
  }
}
