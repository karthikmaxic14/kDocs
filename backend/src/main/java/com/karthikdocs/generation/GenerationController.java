package com.karthikdocs.generation;

import java.nio.charset.StandardCharsets;
import java.io.IOException;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;

import com.karthikdocs.generation.GenerationDtos.DataRequest;
import com.karthikdocs.generation.GenerationDtos.GenerateRequest;
import com.karthikdocs.generation.GenerationDtos.GenerationPage;
import com.karthikdocs.generation.GenerationDtos.GenerationResponse;
import com.karthikdocs.security.CurrentUser;
import jakarta.validation.Valid;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.multipart.MultipartFile;
import com.karthikdocs.common.error.ApiException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * Generation jobs: PDF files made in the background from a document and rows of data.
 *
 * POST   /documents/{id}/generations            queue a job of laid-out pages (the editor; 202); may be gzip-compressed
 * POST   /generations                           queue a job from data (the API; 202): a template id and either
 *                                                JSON records, or a data file (multipart: Excel, CSV or JSON)
 * GET    /generations?workspaceId=…             your jobs in a workspace, newest first
 * GET    /generations/{jobId}                   one job: status, progress, files
 * GET    /generations/{jobId}/file              all its PDFs as one ZIP
 * GET    /generations/{jobId}/files/{index}     one file (PDF, or Word when asked for)
 * DELETE /generations/{jobId}                   delete the job and its files (stops it if running)
 */
@RestController
@RequestMapping("/api/v1")
public class GenerationController {

  private final GenerationService generations;
  private final CurrentUser currentUser;
  private final JsonMapper json;

  public GenerationController(GenerationService generations, CurrentUser currentUser, JsonMapper json) {
    this.generations = generations;
    this.currentUser = currentUser;
    this.json = json;
  }

  @PostMapping("/documents/{documentId}/generations")
  public ResponseEntity<GenerationResponse> submit(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @Valid @RequestBody GenerateRequest req) {
    GenerationResponse job = generations.submit(currentUser.id(jwt), documentId, req);
    return ResponseEntity.status(HttpStatus.ACCEPTED).header(HttpHeaders.LOCATION, "/api/v1/generations/" + job.id()).body(job);
  }

  /** From data, as JSON: {"templateId": "…", "records": [{…}, …], "fileName"?, "name"?, "fields"?}. */
  @PostMapping(path = "/generations", consumes = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<GenerationResponse> submitData(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody DataRequest req) {
    return accepted(generations.submitData(currentUser.id(jwt), req));
  }

  /** From a data file, as multipart/form-data: templateId, file, and optionally sheet, fileName, name, fields (JSON), formats ("pdf,docx"). */
  @PostMapping(path = "/generations", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<GenerationResponse> submitDataFile(@AuthenticationPrincipal Jwt jwt, @RequestParam UUID templateId,
      @RequestPart("file") MultipartFile file, @RequestParam(required = false) String sheet,
      @RequestParam(required = false) String fileName, @RequestParam(required = false) String name,
      @RequestParam(required = false) String fields, @RequestParam(required = false) String formats) throws IOException {
    Map<String, String> map = null;
    if (fields != null && !fields.isBlank()) {
      try {
        map = json.readValue(fields, new TypeReference<Map<String, String>>() {});
      } catch (RuntimeException e) {
        throw new ApiException(HttpStatus.BAD_REQUEST, "fields_invalid",
            "fields must be JSON mapping a field to a column: {\"Client\": \"Customer name\"}.");
      }
    }
    return accepted(generations.submitDataFile(currentUser.id(jwt), templateId, file.getOriginalFilename(), file.getBytes(),
        sheet, fileName, name, map, formats == null || formats.isBlank() ? null
            : java.util.Arrays.stream(formats.split("[,\\s]+")).filter(f -> !f.isBlank()).map(String::strip).toList()));
  }

  private static ResponseEntity<GenerationResponse> accepted(GenerationResponse job) {
    return ResponseEntity.status(HttpStatus.ACCEPTED).header(HttpHeaders.LOCATION, "/api/v1/generations/" + job.id()).body(job);
  }

  @GetMapping("/generations")
  public ResponseEntity<GenerationPage> list(@AuthenticationPrincipal Jwt jwt, @RequestParam UUID workspaceId,
      @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "50") int size) {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore())
        .body(generations.list(currentUser.id(jwt), workspaceId, page, size));
  }

  @GetMapping("/generations/{jobId}")
  public ResponseEntity<GenerationResponse> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID jobId) {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(generations.get(currentUser.id(jwt), jobId));
  }

  @GetMapping("/generations/{jobId}/file")
  public ResponseEntity<StreamingResponseBody> zip(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID jobId) {
    UUID userId = currentUser.id(jwt);
    GenerationResponse job = generations.ready(userId, jobId);   // errors now, before the response starts
    StreamingResponseBody body = out -> generations.writeZip(userId, jobId, out);
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType("application/zip"))
        .header(HttpHeaders.CONTENT_DISPOSITION, attachment(job.name() + ".zip"))
        .cacheControl(CacheControl.noStore())
        .body(body);
  }

  @GetMapping("/generations/{jobId}/files/{index}")
  public ResponseEntity<Resource> file(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID jobId, @PathVariable int index) {
    Path p = generations.file(currentUser.id(jwt), jobId, index);
    return ResponseEntity.ok()
        .contentType(p.getFileName().toString().endsWith(".docx")
            ? MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
            : MediaType.APPLICATION_PDF)
        .header(HttpHeaders.CONTENT_DISPOSITION, attachment(p.getFileName().toString()))
        .cacheControl(CacheControl.noStore())
        .body(new FileSystemResource(p));
  }

  @DeleteMapping("/generations/{jobId}")
  public ResponseEntity<Void> delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID jobId) {
    generations.delete(currentUser.id(jwt), jobId);
    return ResponseEntity.noContent().build();
  }

  private static String attachment(String name) {
    return ContentDisposition.attachment().filename(name, StandardCharsets.UTF_8).build().toString();
  }
}
