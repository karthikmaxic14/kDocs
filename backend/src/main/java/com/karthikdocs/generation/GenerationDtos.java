package com.karthikdocs.generation;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import tools.jackson.databind.JsonNode;

public final class GenerationDtos {

  private GenerationDtos() {}

  /**
   * A job: the documents the editor laid out, ready to print.
   *
   * @param name    the job's name, without extension ("Invoice (30 documents)")
   * @param width   page width in CSS px (96 per inch)
   * @param height  page height in CSS px
   * @param head    styles shared by every document (fonts inlined as kd-asset:N)
   * @param assets  data: URLs (fonts, pictures) referenced as kd-asset:N, sent once for all documents
   * @param records one per document: its file name and the page HTML (and its Word file, for "docx")
   * @param formats what to make of each: ["pdf"] (the default), ["pdf", "docx"] or ["docx"]
   */
  public record GenerateRequest(
      @NotBlank @Size(max = 200) String name,
      @DecimalMin("50") @DecimalMax("10000") double width,
      @DecimalMin("50") @DecimalMax("10000") double height,
      @NotNull String head,
      List<@NotNull String> assets,
      @NotEmpty List<@Valid @NotNull RecordInput> records,
      List<String> formats) {

    public boolean makes(String format) {
      return formats == null || formats.isEmpty() ? format.equals("pdf") : formats.contains(format);
    }
  }

/** One document: its file name, its page HTML and, when Word files are wanted, the .docx (base64) the editor built. */
  public record RecordInput(@NotBlank @Size(max = 200) String fileName, @NotNull String body, String docx) {
    public RecordInput(String fileName, String body) {
      this(fileName, body, null);
    }
  }

  /** One PDF of a finished job; download it at …/files/{index}. */
  public record GeneratedFile(int index, String name, long size) {}

  /**
   * A job. {@code status}: QUEUED (waiting for the worker), RUNNING ({@code done} of {@code total}),
   * DONE (files ready until {@code expiresAt}), FAILED ({@code error}) or EXPIRED (files deleted).
   */
  public record GenerationResponse(UUID id, UUID workspaceId, UUID documentId, String documentName, String name,
      String status, int total, int done, List<GeneratedFile> files, long sizeBytes, String error,
      Instant createdAt, Instant startedAt, Instant finishedAt, Instant expiresAt) {}

  /**
   * A job sent through the API with data instead of laid-out pages: the server lays the
   * template out for each record, as the editor would.
   *
   * @param templateId the document to fill in
   * @param records    one object per document: {"Client": "Acme", "Invoice number": 1001, …}; nested objects
   *                   become dotted names ("client.name")
   * @param fileName   file names, with fields: "Invoice ${Invoice number} - ${Client}" (default: the document's name
   *                   and its first field)
   * @param name       the job's name (default: "<document> (N documents)")
   * @param formats    ["pdf"] (the default), ["pdf", "docx"] or ["docx"]
   * @param fields     a field → the record key that fills it, where the names differ (otherwise matched by name,
   *                   ignoring case, spaces and punctuation)
   */
  public record DataRequest(
      @NotNull UUID templateId,
      @NotNull JsonNode records,
      @Size(max = 200) String fileName,
      @Size(max = 200) String name,
      @Size(max = 200) Map<String, String> fields,
      List<String> formats) {}

  /** What the layout page is given for an API job: the template's draft and the data, as the editor reads it. */
  public record LayoutJob(String content, Map<String, Object> data, String fileName, String name,
      Map<String, String> fields, int maxRecords, List<String> formats) {}

  public record GenerationPage(List<GenerationResponse> items, int page, int size, long total) {}
}
