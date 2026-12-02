package com.karthikdocs.generation;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.UUID;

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
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * Generation jobs: PDF files made in the background from a document and rows of data.
 *
 * POST   /documents/{id}/generations            queue a job (202); the body may be gzip-compressed
 * GET    /generations?workspaceId=…             your jobs in a workspace, newest first
 * GET    /generations/{jobId}                   one job: status, progress, files
 * GET    /generations/{jobId}/file              all its PDFs as one ZIP
 * GET    /generations/{jobId}/files/{index}     one PDF
 * DELETE /generations/{jobId}                   delete the job and its files (stops it if running)
 */
@RestController
@RequestMapping("/api/v1")
public class GenerationController {

  private final GenerationService generations;
  private final CurrentUser currentUser;

  public GenerationController(GenerationService generations, CurrentUser currentUser) {
    this.generations = generations;
    this.currentUser = currentUser;
  }

  @PostMapping("/documents/{documentId}/generations")
  public ResponseEntity<GenerationResponse> submit(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @Valid @RequestBody GenerateRequest req) {
    GenerationResponse job = generations.submit(currentUser.id(jwt), documentId, req);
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
        .contentType(MediaType.APPLICATION_PDF)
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
