package com.karthikdocs.document;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonRawValue;
import com.karthikdocs.workspace.WorkspaceRole;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import tools.jackson.databind.JsonNode;

/** Request and response bodies of the document endpoints. */
public final class DocumentDtos {

  private DocumentDtos() {}

  /** content is optional: a new document otherwise starts empty (not with the editor's sample). */
  public record CreateDocumentRequest(
      @NotBlank(message = "Enter a name.") @Size(max = 200, message = "Use at most 200 characters.") String name,
      JsonNode content) {}

  /** The editor's whole draft object, as it produced it. */
  public record SaveContentRequest(@NotNull(message = "Send the document content.") JsonNode content) {}

  public record RenameRequest(
      @NotBlank(message = "Enter a name.") @Size(max = 200, message = "Use at most 200 characters.") String name) {}

  public record CreateVersionRequest(@Size(max = 200, message = "Use at most 200 characters.") String summary) {}

  /** A document without its content (for lists). */
  public record DocumentSummary(UUID id, UUID workspaceId, UUID organizationId, String name, long revision,
      UUID createdBy, UUID updatedBy, Instant createdAt, Instant updatedAt) {}

  /** A document with its content, exactly the JSON the editor saved, and the caller's role. */
  public record DocumentResponse(UUID id, UUID workspaceId, UUID organizationId, String name, long revision,
      WorkspaceRole role, UUID createdBy, UUID updatedBy, Instant createdAt, Instant updatedAt,
      @JsonRawValue String content) {}

  public record DocumentPage(List<DocumentSummary> items, int page, int size, long total) {}

  /** What a successful content save returns: the new revision to send with the next save. */
  public record SaveResult(UUID documentId, long revision, Instant savedAt) {}

  public record VersionSummary(UUID id, int versionNumber, long revision, String kind, String changeSummary,
      UUID createdBy, Instant createdAt) {}

  public record VersionResponse(UUID id, UUID documentId, int versionNumber, long revision, String kind,
      String changeSummary, UUID createdBy, Instant createdAt, @JsonRawValue String content) {}
}
