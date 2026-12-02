package com.karthikdocs.common.info;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * GET /api/v1/info: lets the editor find out whether a server is there and
 * which API it speaks, before it switches from local drafts to server storage.
 */
@RestController
@RequestMapping("/api/v1")
public class ApiInfoController {

  /** The API's public description. */
  public record ApiInfo(String name, String apiVersion, String version) {}

  private final String version;

  public ApiInfoController(@Value("${app.version:dev}") String version) {
    this.version = version;
  }

  @GetMapping("/info")
  public ApiInfo info() {
    return new ApiInfo("KDocs  API", "v1", version);
  }
}
