package com.karthikdocs.generation;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

public final class GenerationDtos {

  private GenerationDtos() {}

  /**
   * One run: the documents the editor laid out, ready to print.
   *
   * @param name    the download's name, without extension ("Invoice (30 documents)")
   * @param width   page width in CSS px (96 per inch)
   * @param height  page height in CSS px
   * @param head    styles shared by every document (fonts inlined as kd-asset:N)
   * @param assets  data: URLs (fonts, pictures) referenced as kd-asset:N, sent once for all documents
   * @param records one per document: its file name and the page HTML
   */
  public record GenerateRequest(
      @NotBlank @Size(max = 200) String name,
      @DecimalMin("50") @DecimalMax("10000") double width,
      @DecimalMin("50") @DecimalMax("10000") double height,
      @NotNull String head,
      List<@NotNull String> assets,
      @NotEmpty List<@Valid @NotNull RecordInput> records) {}

  public record RecordInput(@NotBlank @Size(max = 200) String fileName, @NotNull String body) {}

  /**
   * A run's progress. {@code status}: QUEUED, RUNNING, DONE or FAILED; when DONE,
   * GET …/file downloads a ZIP of the PDFs (or the one PDF).
   */
  public record GenerationResponse(UUID id, UUID documentId, String status, int total, int done, String fileName,
      String error, Instant createdAt, Instant finishedAt) {}
}
