package com.karthikdocs.generation;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.GZIPInputStream;

import com.karthikdocs.audit.AuditService;
import com.karthikdocs.generation.GenerationDtos.GenerateRequest;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * The background side of generation: a scheduled job ("cron") that every few seconds
 * takes the oldest queued job (SELECT … FOR UPDATE SKIP LOCKED, so two instances never
 * take the same one), renders its PDFs through the renderer into the job's date folder,
 * and marks it DONE with the list of files. Hourly, it deletes the files of jobs older
 * than keep-results-for (the job stays listed, as EXPIRED).
 *
 * A restart while a job runs puts it back in the queue (up to max-attempts times);
 * PDFs already made by the interrupted attempt are made again.
 */
@Component
public class GenerationWorker {

  private static final Logger log = LoggerFactory.getLogger(GenerationWorker.class);

  private record Claimed(UUID id, UUID organizationId, UUID documentId, UUID userId, String storageDir, int total) {}

  private final JdbcTemplate jdbc;
  private final JsonMapper json;
  private final GenerationService generations;
  private final PdfRenderer renderer;
  private final AuditService audit;
  private final GenerationProperties props;
  private final Clock clock;
  private final ExecutorService jobs;
  private final ExecutorService renders;
  private final AtomicInteger active = new AtomicInteger();
  private volatile boolean stopping;

  public GenerationWorker(JdbcTemplate jdbc, JsonMapper json, GenerationService generations, PdfRenderer renderer,
      AuditService audit, GenerationProperties props, Clock clock) {
    this.jdbc = jdbc;
    this.json = json;
    this.generations = generations;
    this.renderer = renderer;
    this.audit = audit;
    this.props = props;
    this.clock = clock;
    this.jobs = Executors.newFixedThreadPool(Math.max(1, props.workers()), r -> daemon(r, "generation-job"));
    this.renders = Executors.newFixedThreadPool(Math.max(1, props.concurrency()), r -> daemon(r, "generation-render"));
  }

  private static Thread daemon(Runnable r, String name) {
    Thread t = new Thread(r, name);
    t.setDaemon(true);
    return t;
  }

  /** Jobs a restart interrupted go back in the queue; ones interrupted too often fail. */
  @EventListener(ApplicationReadyEvent.class)
  public void recover() {
    int failed = jdbc.update("""
        update generation_jobs set status = 'FAILED', finished_at = ?, error = 'The job was interrupted too many times.'
        where status = 'RUNNING' and attempts >= ?""", Timestamp.from(clock.instant()), props.maxAttempts());
    int requeued = jdbc.update("update generation_jobs set status = 'QUEUED', done = 0 where status = 'RUNNING'");
    if (failed + requeued > 0) log.warn("Generation jobs interrupted by a restart: {} queued again, {} failed", requeued, failed);
  }

  /** The "cron": take queued jobs while a worker is free. */
  @Scheduled(fixedDelayString = "${app.generation.poll-interval-ms:3000}", initialDelayString = "${app.generation.poll-interval-ms:3000}")
  public void poll() {
    while (!stopping && active.get() < Math.max(1, props.workers())) {
      Claimed job = claim();
      if (job == null) return;
      active.incrementAndGet();
      jobs.execute(() -> {
        try {
          process(job);
        } finally {
          active.decrementAndGet();
        }
      });
    }
  }

  private Claimed claim() {
    List<Claimed> rows = jdbc.query("""
        update generation_jobs set status = 'RUNNING', started_at = ?, attempts = attempts + 1, done = 0, error = null
        where id = (select id from generation_jobs where status = 'QUEUED' order by created_at limit 1 for update skip locked)
        returning id, organization_id, document_id, created_by, storage_dir, total""",
        (rs, i) -> new Claimed(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
            rs.getObject(4, UUID.class), rs.getString(5), rs.getInt(6)),
        Timestamp.from(clock.instant()));
    return rows.isEmpty() ? null : rows.get(0);
  }

  void process(Claimed job) {
    Path dir = generations.storage().resolve(job.storageDir());
    AtomicBoolean stop = new AtomicBoolean();
    long t0 = System.nanoTime();
    try {
      if (!Files.exists(dir.resolve(GenerationService.INPUT)) && Files.exists(dir.resolve(GenerationService.DATA))) {
        layOut(job, dir);
      }
      GenerateRequest req;
      try (InputStream in = new GZIPInputStream(Files.newInputStream(dir.resolve(GenerationService.INPUT)), 1 << 16)) {
        req = json.readValue(in, GenerateRequest.class);
      }
      removePdfs(dir);                                  // from an interrupted attempt
      List<String> names = GenerationService.entryNames(req.records());
      boolean pdf = req.makes("pdf"), docx = req.makes("docx");
      AtomicInteger done = new AtomicInteger();
      List<CompletableFuture<Void>> parts = new ArrayList<>();
      for (int i = 0; i < req.records().size(); i++) {
        int n = i;
        parts.add(CompletableFuture.runAsync(() -> {
          if (stop.get() || stopping) throw new CompletionException(new Stopped());
          try {
            if (pdf) {
              Files.write(dir.resolve(names.get(n)),
                  renderWithRetry(GenerationService.html(req, req.records().get(n)), req.width(), req.height()));
            }
            if (docx) Files.write(dir.resolve(docxName(names.get(n))), Base64.getDecoder().decode(req.records().get(n).docx()));
          } catch (IOException e) {
            throw new CompletionException(e);
          }
          /* Progress; no row means the job was deleted meanwhile: stop. */
          if (jdbc.update("update generation_jobs set done = ? where id = ? and status = 'RUNNING'", done.incrementAndGet(), job.id()) == 0) {
            stop.set(true);
          }
        }, renders));
      }
      try {
        CompletableFuture.allOf(parts.toArray(CompletableFuture[]::new)).join();
      } catch (CompletionException e) {
        stop.set(true);
        throw e.getCause() != null ? e.getCause() : e;
      }
      if (stop.get()) throw new Stopped();

      List<Map<String, Object>> files = new ArrayList<>();
      long size = 0;
      for (String pdfName : names) {
        for (String name : pdf && docx ? List.of(pdfName, docxName(pdfName)) : List.of(docx ? docxName(pdfName) : pdfName)) {
          long s = Files.size(dir.resolve(name));
          size += s;
          files.add(Map.of("name", name, "size", s));
        }
      }
      Instant now = clock.instant();
      int updated = jdbc.update("""
          update generation_jobs set status = 'DONE', done = total, files = ?::jsonb, size_bytes = ?, finished_at = ?, expires_at = ?
          where id = ? and status = 'RUNNING'""",
          json.writeValueAsString(files), size, Timestamp.from(now), Timestamp.from(now.plus(props.keepResultsFor())), job.id());
      if (updated == 0) throw new Stopped();
      Files.deleteIfExists(dir.resolve(GenerationService.INPUT));
      audit.record(job.organizationId(), job.userId(), "document.generated", "document", job.documentId(),
          Map.of("documents", names.size(), "job", job.id().toString()));
      log.info("Generation job {} done: {} PDF(s), {} KB, {} ms", job.id(), names.size(), size / 1024, (System.nanoTime() - t0) / 1_000_000);
    } catch (Throwable e) {
      if (e instanceof Stopped || stopping) {
        if (!stopping) {
          GenerationService.deleteTree(dir);            // deleted while running
          log.info("Generation job {} stopped: deleted while running", job.id());
        }
        return;                                       // shutting down: recover() queues it again on the next start
      }
      String message = e instanceof PdfRenderer.RenderException || e instanceof com.karthikdocs.common.error.ApiException
          ? e.getMessage() : "The PDF files couldn't be made.";
      jdbc.update("update generation_jobs set status = 'FAILED', error = ?, finished_at = ? where id = ? and status = 'RUNNING'",
          message, Timestamp.from(clock.instant()), job.id());
      removePdfs(dir);
      try {
        Files.deleteIfExists(dir.resolve(GenerationService.INPUT));
        Files.deleteIfExists(dir.resolve(GenerationService.DATA));
      } catch (IOException ignored) {
        // removed with the job
      }
      log.warn("Generation job {} failed: {}", job.id(), e.toString());
    }
  }

  /**
   * An API job: the renderer's layout page reads the data and lays every record out, as the
   * editor does for the Generate button; the result becomes the job's input, as if a browser
   * had sent it. Checked like any upload.
   */
  private void layOut(Claimed job, Path dir) throws IOException {
    GenerationDtos.LayoutJob data;
    try (InputStream in = new GZIPInputStream(Files.newInputStream(dir.resolve(GenerationService.DATA)), 1 << 16)) {
      data = json.readValue(in, GenerationDtos.LayoutJob.class);
    }
    GenerateRequest laid = renderer.layout(data);
    generations.validate(laid);
    Path tmp = dir.resolve(GenerationService.INPUT + ".tmp");
    try (java.io.OutputStream out = new java.util.zip.GZIPOutputStream(Files.newOutputStream(tmp), 1 << 16)) {
      json.writeValue(out, laid);
    }
    Files.move(tmp, dir.resolve(GenerationService.INPUT), java.nio.file.StandardCopyOption.REPLACE_EXISTING,
        java.nio.file.StandardCopyOption.ATOMIC_MOVE);
    Files.deleteIfExists(dir.resolve(GenerationService.DATA));
    jdbc.update("update generation_jobs set total = ?, name = ? where id = ? and status = 'RUNNING'",
        laid.records().size(), GenerationService.safeFileName(laid.name(), "Documents"), job.id());
  }

  /** The renderer may restart or be busy for a moment: one more try per PDF. */
  private byte[] renderWithRetry(String html, double width, double height) {
    try {
      return renderer.render(html, width, height);
    } catch (PdfRenderer.RenderException first) {
      if (first.getMessage().contains("too large")) throw first;
      try {
        Thread.sleep(2000);
      } catch (InterruptedException ie) {
        Thread.currentThread().interrupt();
        throw first;
      }
      return renderer.render(html, width, height);
    }
  }

  static String docxName(String pdfName) {
    return pdfName.substring(0, pdfName.length() - 4) + ".docx";
  }

  /** The files an interrupted attempt made. */
  private static void removePdfs(Path dir) {
    if (!Files.isDirectory(dir)) return;
    try (DirectoryStream<Path> pdfs = Files.newDirectoryStream(dir, "*.{pdf,docx}")) {
      for (Path p : pdfs) Files.deleteIfExists(p);
    } catch (IOException ignored) {
      // the next attempt clears them again
    }
  }

  /** Hourly: delete the files of jobs past their keep time; the job stays listed as EXPIRED. */
  @Scheduled(fixedDelay = 3_600_000L, initialDelay = 60_000L)
  public void expire() {
    Instant now = clock.instant();
    List<Object[]> old = jdbc.query("select id, storage_dir from generation_jobs where status = 'DONE' and expires_at < ?",
        (rs, i) -> new Object[] {rs.getObject(1, UUID.class), rs.getString(2)}, Timestamp.from(now));
    for (Object[] row : old) {
      GenerationService.deleteTree(generations.storage().resolve((String) row[1]));
      jdbc.update("update generation_jobs set status = 'EXPIRED' where id = ?", row[0]);
    }
    if (!old.isEmpty()) log.info("Deleted the files of {} expired generation job(s)", old.size());
  }

  @PreDestroy
  void shutdown() {
    stopping = true;
    jobs.shutdownNow();
    renders.shutdownNow();
  }

  /** The job was deleted while it ran, or the app is stopping. */
  private static final class Stopped extends RuntimeException {
    Stopped() {
      super(null, null, false, false);
    }
  }
}
