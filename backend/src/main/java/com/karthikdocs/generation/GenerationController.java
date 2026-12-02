package com.karthikdocs.generation;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import com.karthikdocs.generation.GenerationDtos.GenerateRequest;
import com.karthikdocs.generation.GenerationDtos.GenerationResponse;
import com.karthikdocs.generation.GenerationService.Result;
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
import org.springframework.web.bind.annotation.RestController;

/**
 * Generating PDF files from a document and rows of data.
 *
 * POST   /documents/{id}/generations   start a run (202) → poll GET /generations/{runId}
 * GET    /generations/{runId}/file     the ZIP of PDFs (one PDF for a single document) once DONE
 * DELETE /generations/{runId}          stop a run, or delete its file early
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
  public ResponseEntity<GenerationResponse> start(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @Valid @RequestBody GenerateRequest req) {
    GenerationResponse run = generations.start(currentUser.id(jwt), documentId, req);
    return ResponseEntity.status(HttpStatus.ACCEPTED).header(HttpHeaders.LOCATION, "/api/v1/generations/" + run.id()).body(run);
  }

  @GetMapping("/generations/{runId}")
  public ResponseEntity<GenerationResponse> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID runId) {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(generations.get(currentUser.id(jwt), runId));
  }

  @GetMapping("/generations/{runId}/file")
  public ResponseEntity<Resource> file(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID runId) {
    Result r = generations.result(currentUser.id(jwt), runId);
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(r.contentType()))
        .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(r.fileName(), StandardCharsets.UTF_8).build().toString())
        .cacheControl(CacheControl.noStore())
        .body(new FileSystemResource(r.path()));
  }

  @DeleteMapping("/generations/{runId}")
  public ResponseEntity<Void> cancel(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID runId) {
    generations.cancel(currentUser.id(jwt), runId);
    return ResponseEntity.noContent().build();
  }
}
