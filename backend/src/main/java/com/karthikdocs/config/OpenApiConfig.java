package com.karthikdocs.config;

import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** OpenAPI description, served at /v3/api-docs and browsable at /swagger-ui.html. */
@Configuration
public class OpenApiConfig {

  @Bean
  OpenAPI karthikDocsOpenApi(@Value("${app.version:dev}") String version) {
    return new OpenAPI().info(new Info()
        .title("Karthik Docs API")
        .version(version)
        .description("Documents, workspaces and organizations for the Karthik Docs editor."));
  }
}
