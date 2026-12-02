package com.karthikdocs.document;

import java.util.List;
import java.util.UUID;

import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.document.DocumentDtos.CreateDocumentRequest;
import com.karthikdocs.document.DocumentDtos.CreateVersionRequest;
import com.karthikdocs.document.DocumentDtos.DocumentPage;
import com.karthikdocs.document.DocumentDtos.DocumentResponse;
import com.karthikdocs.document.DocumentDtos.RenameRequest;
import com.karthikdocs.document.DocumentDtos.SaveContentRequest;
import com.karthikdocs.document.DocumentDtos.SaveResult;
import com.karthikdocs.document.DocumentDtos.VersionResponse;
import com.karthikdocs.document.DocumentDtos.VersionSummary;
import com.karthikdocs.security.CurrentUser;
import jakarta.validation.Valid;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Documents. The revision travels as an ETag ("7") on reads and saves; a save
 * sends it back in If-Match, and a stale one gets 409 instead of overwriting.
 */
@RestController
@RequestMapping("/api/v1")
public class DocumentController {

  private final DocumentService documents;
  private final CurrentUser currentUser;

  public DocumentController(DocumentService documents, CurrentUser currentUser) {
    this.documents = documents;
    this.currentUser = currentUser;
  }

  @PostMapping("/workspaces/{workspaceId}/documents")
  public ResponseEntity<DocumentResponse> create(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID workspaceId,
      @Valid @RequestBody CreateDocumentRequest req) {
    DocumentResponse d = documents.create(currentUser.id(jwt), workspaceId, req.name(), req.content());
    return ResponseEntity.status(HttpStatus.CREATED).eTag(etag(d.revision())).body(d);
  }

  @GetMapping("/workspaces/{workspaceId}/documents")
  public DocumentPage list(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID workspaceId,
      @RequestParam(required = false) String q, @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "50") int size) {
    return documents.list(currentUser.id(jwt), workspaceId, q, page, size);
  }

  @GetMapping("/documents/{documentId}")
  public ResponseEntity<DocumentResponse> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId) {
    DocumentResponse d = documents.get(currentUser.id(jwt), documentId);
    return ResponseEntity.ok().eTag(etag(d.revision())).header(HttpHeaders.CACHE_CONTROL, "no-store").body(d);
  }

  @PutMapping("/documents/{documentId}/content")
  public ResponseEntity<SaveResult> save(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @RequestHeader(name = HttpHeaders.IF_MATCH, required = false) String ifMatch,
      @Valid @RequestBody SaveContentRequest req) {
    SaveResult r = documents.saveContent(currentUser.id(jwt), documentId, revisionFrom(ifMatch), req.content());
    return ResponseEntity.ok().eTag(etag(r.revision())).body(r);
  }

  @PatchMapping("/documents/{documentId}")
  public ResponseEntity<DocumentResponse> rename(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @Valid @RequestBody RenameRequest req) {
    DocumentResponse d = documents.rename(currentUser.id(jwt), documentId, req.name());
    return ResponseEntity.ok().eTag(etag(d.revision())).body(d);
  }

  @PostMapping("/documents/{documentId}/duplicate")
  public ResponseEntity<DocumentResponse> duplicate(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId) {
    DocumentResponse d = documents.duplicate(currentUser.id(jwt), documentId);
    return ResponseEntity.status(HttpStatus.CREATED).eTag(etag(d.revision())).body(d);
  }

  @DeleteMapping("/documents/{documentId}")
  public ResponseEntity<Void> delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId) {
    documents.delete(currentUser.id(jwt), documentId);
    return ResponseEntity.noContent().build();
  }

  @GetMapping("/documents/{documentId}/versions")
  public List<VersionSummary> versions(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId) {
    return documents.versions(currentUser.id(jwt), documentId);
  }

  @GetMapping("/documents/{documentId}/versions/{versionId}")
  public VersionResponse version(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId, @PathVariable UUID versionId) {
    return documents.version(currentUser.id(jwt), documentId, versionId);
  }

  @PostMapping("/documents/{documentId}/versions")
  public ResponseEntity<VersionSummary> createVersion(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID documentId,
      @Valid @RequestBody(required = false) CreateVersionRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(documents.createNamedVersion(currentUser.id(jwt), documentId, req == null ? null : req.summary()));
  }

  private static String etag(long revision) {
    return "\"" + revision + "\"";
  }

  /** If-Match: "7" (or W/"7", or 7) → 7; absent → null. */
  private static Long revisionFrom(String ifMatch) {
    if (ifMatch == null || ifMatch.isBlank()) return null;
    String v = ifMatch.trim().replaceFirst("^W/", "").replace("\"", "");
    try {
      return Long.parseLong(v);
    } catch (NumberFormatException e) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "if_match_invalid", "If-Match must be the document revision, like \"7\".");
    }
  }
}
