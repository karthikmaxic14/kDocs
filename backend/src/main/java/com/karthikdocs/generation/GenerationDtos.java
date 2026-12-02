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
   * A job: the documents the editor laid out, ready to print.
   *
   * @param name    the job's name, without extension ("Invoice (30 documents)")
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

  /** One PDF of a finished job; download it at …/files/{index}. */
  public record GeneratedFile(int index, String name, long size) {}

  /**
   * A job. {@code status}: QUEUED (waiting for the worker), RUNNING ({@code done} of {@code total}),
   * DONE (files ready until {@code expiresAt}), FAILED ({@code error}) or EXPIRED (files deleted).
   */
  public record GenerationResponse(UUID id, UUID workspaceId, UUID documentId, String documentName, String name,
      String status, int total, int done, List<GeneratedFile> files, long sizeBytes, String error,
      Instant createdAt, Instant startedAt, Instant finishedAt, Instant expiresAt) {}

  public record GenerationPage(List<GenerationResponse> items, int page, int size, long total) {}
}
