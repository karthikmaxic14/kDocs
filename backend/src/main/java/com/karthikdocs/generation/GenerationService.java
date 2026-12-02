package com.karthikdocs.generation;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import com.karthikdocs.audit.AuditService;
import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.document.DocumentService;
import com.karthikdocs.document.DocumentService.DocumentAccess;
import com.karthikdocs.generation.GenerationDtos.GenerateRequest;
import com.karthikdocs.generation.GenerationDtos.GenerationResponse;
import com.karthikdocs.generation.GenerationDtos.RecordInput;
import com.karthikdocs.workspace.WorkspaceRole;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Generation runs: the editor lays every document out in the browser (the same
 * layout as its preview) and sends the pages here; each becomes a PDF through
 * the internal renderer, and the PDFs go into one ZIP (or one PDF for a single
 * document), kept for {@code keepResultsFor}.
 *
 * Runs are in memory, on this instance: fine for one app container. A restart
 * drops runs in progress (the editor says so and the user starts again).
 * Only the person who started a run can see or download it.
 */
@Service
public class GenerationService {

  private static final Logger log = LoggerFactory.getLogger(GenerationService.class);
  /** kd-asset:N in the HTML → assets[N]. */
  private static final Pattern ASSET_REF = Pattern.compile("kd-asset:(\\d{1,6})");
  /** Assets are inline data only: nothing the renderer would have to fetch. */
  private static final Pattern DATA_URL_HEAD = Pattern.compile("^data:[\\w.+-]+/[\\w.+-]+(;[\\w.+-]+=[\\w.+-]+)*(;base64)?$");

  enum Status { QUEUED, RUNNING, DONE, FAILED }

  static final class Job {
    final UUID id = UUID.randomUUID();
    final UUID userId;
    final UUID documentId;
    final UUID organizationId;
    final String fileName;
    final int total;
    final Instant createdAt;
    final AtomicInteger done = new AtomicInteger();
    volatile Status status = Status.QUEUED;
    volatile String error;
    volatile Path file;
    volatile Instant finishedAt;
    volatile boolean cancelled;
    volatile GenerateRequest request;     // released once the run ends

    Job(UUID userId, DocumentAccess doc, String fileName, int total, Instant now, GenerateRequest request) {
      this.userId = userId;
      this.documentId = doc.id();
      this.organizationId = doc.organizationId();
      this.fileName = fileName;
      this.total = total;
      this.createdAt = now;
      this.request = request;
    }

    boolean finished() {
      return status == Status.DONE || status == Status.FAILED;
    }
  }

  /** A finished run's file, for the download. */
  public record Result(Path path, String fileName, String contentType) {}

  private final Map<UUID, Job> jobs = new ConcurrentHashMap<>();
  private final DocumentService documents;
  private final AuditService audit;
  private final PdfRenderer renderer;
  private final GenerationProperties props;
  private final Clock clock;
  /** Runs, two at a time; a short queue behind them. */
  private final ThreadPoolExecutor runs = new ThreadPoolExecutor(2, 2, 0, TimeUnit.MILLISECONDS, new LinkedBlockingQueue<>(20),
      r -> named(r, "generation-run"));
  /** Individual PDFs, shared by all runs. */
  private final ExecutorService renders;

  public GenerationService(DocumentService documents, AuditService audit, PdfRenderer renderer, GenerationProperties props,
      Clock clock) {
    this.documents = documents;
    this.audit = audit;
    this.renderer = renderer;
    this.props = props;
    this.clock = clock;
    this.renders = Executors.newFixedThreadPool(Math.max(1, props.concurrency()), r -> named(r, "generation-render"));
  }

  private static Thread named(Runnable r, String name) {
    Thread t = new Thread(r, name);
    t.setDaemon(true);
    return t;
  }

  // ── start, progress, download, cancel ─────────────────────────────

  public GenerationResponse start(UUID userId, UUID documentId, GenerateRequest req) {
    DocumentAccess doc = documents.requireAccess(userId, documentId, WorkspaceRole.VIEWER);
    validate(req);
    long active = jobs.values().stream().filter(j -> j.userId.equals(userId) && !j.finished()).count();
    if (active >= props.maxActiveJobsPerUser()) {
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "generation_busy",
          "You already have documents being generated. Wait for them to finish, then try again.", 10L);
    }
    int total = req.records().size();
    String base = safeFileName(req.name(), "Documents");
    String fileName = total == 1 ? entryNames(req.records()).get(0) : base + ".zip";
    Job job = new Job(userId, doc, fileName, total, clock.instant(), req);
    jobs.put(job.id, job);
    Job j = job;
    try {
      runs.execute(() -> run(j));
    } catch (RejectedExecutionException e) {
      jobs.remove(job.id);
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "generation_queue_full",
          "Many documents are being generated right now. Please try again in a minute.", 30L);
    }
    log.info("Generation {} started: {} document(s) from {}", job.id, total, documentId);
    return view(job);
  }

  public GenerationResponse get(UUID userId, UUID jobId) {
    return view(own(userId, jobId));
  }

  public Result result(UUID userId, UUID jobId) {
    Job job = own(userId, jobId);
    if (job.status != Status.DONE || job.file == null || !Files.exists(job.file)) {
      throw new ApiException(HttpStatus.CONFLICT, "generation_not_ready",
          job.status == Status.FAILED ? "These documents couldn't be generated." : "The documents aren't ready yet.");
    }
    return new Result(job.file, job.fileName, job.total == 1 ? "application/pdf" : "application/zip");
  }

  /** Stops a run (what's in flight finishes) and deletes its file. */
  public void cancel(UUID userId, UUID jobId) {
    Job job = own(userId, jobId);
    job.cancelled = true;
    jobs.remove(job.id);
    deleteQuietly(job.file);
  }

  private Job own(UUID userId, UUID jobId) {
    Job job = jobs.get(jobId);
    if (job == null || !job.userId.equals(userId)) {
      throw new ApiException(HttpStatus.NOT_FOUND, "generation_not_found",
          "That generation doesn't exist any more. Finished files are kept for a short time only.");
    }
    return job;
  }

  private GenerationResponse view(Job j) {
    return new GenerationResponse(j.id, j.documentId, j.status.name(), j.total, j.done.get(), j.fileName, j.error,
        j.createdAt, j.finishedAt);
  }

  // ── validation ────────────────────────────────────────────────────

  private void validate(GenerateRequest req) {
    if (req.records().size() > props.maxRecords()) {
      throw bad("too_many_records", "At most " + props.maxRecords() + " documents can be generated at once.");
    }
    List<String> assets = req.assets() == null ? List.of() : req.assets();
    long bytes = req.head().length();
    for (String a : assets) {
      if (!isDataUrl(a)) throw bad("invalid_asset", "Fonts and pictures must be sent inline (data: URLs).");
      bytes += a.length();
    }
    for (RecordInput r : req.records()) {
      bytes += r.body().length();
      checkRefs(r.body(), assets.size());
    }
    checkRefs(req.head(), assets.size());
    if (bytes > props.maxRequestBytes()) {
      throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "generation_too_large",
          "These documents are too large to generate together. Try fewer at a time.");
    }
  }

  /** data:type/subtype[;param=value][;base64],payload with URL-safe payload characters only (no quotes, spaces or brackets). */
  static boolean isDataUrl(String a) {
    int comma = a.indexOf(',');
    if (comma < 0 || comma > 200 || !DATA_URL_HEAD.matcher(a.substring(0, comma)).matches()) return false;
    for (int i = comma + 1; i < a.length(); i++) {
      char c = a.charAt(i);
      boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || "+/=%._~!$&*,;:@-".indexOf(c) >= 0;
      if (!ok) return false;
    }
    return true;
  }

  private static void checkRefs(String html, int assetCount) {
    Matcher m = ASSET_REF.matcher(html);
    while (m.find()) {
      if (Integer.parseInt(m.group(1)) >= assetCount) throw bad("invalid_asset", "A document refers to a font or picture that wasn't sent.");
    }
  }

  private static ApiException bad(String code, String message) {
    return new ApiException(HttpStatus.BAD_REQUEST, code, message);
  }

  // ── the run ───────────────────────────────────────────────────────

  private void run(Job job) {
    if (job.cancelled) return;
    job.status = Status.RUNNING;
    GenerateRequest req = job.request;
    Path file = null;
    try {
      file = Files.createTempFile(workDir(), "generation-", job.total == 1 ? ".pdf" : ".zip");
      if (job.total == 1) {
        Files.write(file, renderer.render(html(req, req.records().get(0)), req.width(), req.height()));
        job.done.set(1);
      } else {
        writeZip(job, req, file);
      }
      if (job.cancelled) {
        deleteQuietly(file);
        return;
      }
      job.file = file;
      job.status = Status.DONE;
      audit.record(job.organizationId, job.userId, "document.generated", "document", job.documentId,
          Map.of("documents", job.total, "file", job.fileName));
      log.info("Generation {} done: {} document(s)", job.id, job.total);
    } catch (Exception e) {
      deleteQuietly(file);
      job.status = Status.FAILED;
      Throwable cause = e instanceof java.util.concurrent.CompletionException && e.getCause() != null ? e.getCause() : e;
      job.error = cause instanceof PdfRenderer.RenderException ? cause.getMessage() : "The documents couldn't be generated.";
      log.warn("Generation {} failed after {}/{}: {}", job.id, job.done.get(), job.total, cause.toString());
    } finally {
      job.request = null;                 // the page HTML can be large: don't keep it
      job.finishedAt = clock.instant();
    }
  }

  /** Up to {@code concurrency} PDFs at once; each goes into the ZIP as soon as it's ready. */
  private void writeZip(Job job, GenerateRequest req, Path file) throws IOException {
    List<String> names = entryNames(req.records());
    try (OutputStream out = Files.newOutputStream(file); ZipOutputStream zip = new ZipOutputStream(out)) {
      zip.setLevel(1);                    // PDFs are compressed already
      List<CompletableFuture<Void>> parts = new ArrayList<>();
      for (int i = 0; i < req.records().size(); i++) {
        int n = i;
        parts.add(CompletableFuture.supplyAsync(() -> {
          if (job.cancelled || job.status == Status.FAILED) throw new PdfRenderer.RenderException("Stopped.", null);
          return renderer.render(html(req, req.records().get(n)), req.width(), req.height());
        }, renders).thenAccept(pdf -> {
          synchronized (zip) {
            try {
              zip.putNextEntry(new ZipEntry(names.get(n)));
              zip.write(pdf);
              zip.closeEntry();
            } catch (IOException e) {
              throw new java.io.UncheckedIOException(e);
            }
          }
          job.done.incrementAndGet();
        }));
      }
      CompletableFuture.allOf(parts.toArray(CompletableFuture[]::new)).join();
    }
  }

  /** The record's page HTML in a complete document, with its fonts and pictures put back inline. */
  static String html(GenerateRequest req, RecordInput rec) {
    String doc = "<!doctype html><html><head><meta charset=\"utf-8\"><title>" + escape(rec.fileName()) + "</title>"
        + req.head() + "</head><body>" + rec.body() + "</body></html>";
    List<String> assets = req.assets() == null ? List.of() : req.assets();
    Matcher m = ASSET_REF.matcher(doc);
    StringBuilder out = new StringBuilder(doc.length() + 1024);
    while (m.find()) m.appendReplacement(out, Matcher.quoteReplacement(assets.get(Integer.parseInt(m.group(1)))));
    m.appendTail(out);
    return out.toString();
  }

  private static String escape(String s) {
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
  }

  /** ZIP entry names: safe, ending in .pdf, unique (case-insensitive). */
  static List<String> entryNames(List<RecordInput> records) {
    Set<String> taken = new HashSet<>();
    List<String> names = new ArrayList<>(records.size());
    for (int i = 0; i < records.size(); i++) {
      String raw = records.get(i).fileName() == null ? "" : records.get(i).fileName().strip().replaceFirst("(?i)\\.pdf$", "");
      String base = safeFileName(raw, "Document " + (i + 1));
      String name = base;
      for (int n = 2; !taken.add(name.toLowerCase(Locale.ROOT)); n++) name = base + " (" + n + ")";
      names.add(name + ".pdf");
    }
    return names;
  }

  /** No path parts, control or reserved characters; at most 150 characters. */
  static String safeFileName(String name, String fallback) {
    String s = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
    s = s.replaceAll("^[.\\s]+|[.\\s]+$", "");
    if (s.length() > 150) s = s.substring(0, 150).trim();
    return s.isEmpty() ? fallback : s;
  }

  private Path workDir() throws IOException {
    Path dir = props.workDir().isBlank() ? Path.of(System.getProperty("java.io.tmpdir"), "karthik-docs-generation") : Path.of(props.workDir());
    return Files.createDirectories(dir);
  }

  private static void deleteQuietly(Path p) {
    if (p == null) return;
    try {
      Files.deleteIfExists(p);
    } catch (IOException ignored) {
      // removed by the next cleanup or a restart
    }
  }

  // ── housekeeping ──────────────────────────────────────────────────

  /** Finished runs are kept for keepResultsFor, then forgotten and their files deleted. */
  @Scheduled(fixedDelayString = "PT1M", initialDelayString = "PT1M")
  public void removeExpired() {
    Instant cutoff = clock.instant().minus(props.keepResultsFor());
    jobs.values().removeIf(j -> {
      boolean expired = j.finished() && j.finishedAt != null && j.finishedAt.isBefore(cutoff);
      if (expired) deleteQuietly(j.file);
      return expired;
    });
  }

  @PreDestroy
  void shutdown() {
    runs.shutdownNow();
    renders.shutdownNow();
    jobs.values().forEach(j -> deleteQuietly(j.file));
  }
}
