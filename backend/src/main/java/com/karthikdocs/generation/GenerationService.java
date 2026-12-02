package com.karthikdocs.generation;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.GZIPOutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.document.DocumentService;
import com.karthikdocs.document.DocumentService.DocumentAccess;
import com.karthikdocs.generation.GenerationDtos.GenerateRequest;
import com.karthikdocs.generation.GenerationDtos.GeneratedFile;
import com.karthikdocs.generation.GenerationDtos.GenerationPage;
import com.karthikdocs.generation.GenerationDtos.GenerationResponse;
import com.karthikdocs.generation.GenerationDtos.RecordInput;
import com.karthikdocs.permission.PermissionService;
import com.karthikdocs.workspace.WorkspaceRole;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Generation jobs, as people see them: submit one (stored, queued), list yours by date,
 * follow it, download its PDFs (one, or all as a ZIP), delete it. The work itself is
 * done in the background by {@link GenerationWorker}.
 *
 * Files live under {@code storage-dir/yyyy/mm/dd/<job id>/}: the upload (input.json.gz,
 * deleted when the job ends) and the PDFs. Only the person who made a job can see it.
 */
@Service
public class GenerationService {

  /** kd-asset:N in the HTML → assets[N]. */
  static final Pattern ASSET_REF = Pattern.compile("kd-asset:(\\d{1,6})");
  private static final Pattern DATA_URL_HEAD = Pattern.compile("^data:[\\w.+-]+/[\\w.+-]+(;[\\w.+-]+=[\\w.+-]+)*(;base64)?$");
  private static final DateTimeFormatter DAY_DIR = DateTimeFormatter.ofPattern("yyyy/MM/dd").withZone(ZoneOffset.UTC);
  static final String INPUT = "input.json.gz";

  private final JdbcTemplate jdbc;
  private final JsonMapper json;
  private final DocumentService documents;
  private final PermissionService permissions;
  private final GenerationProperties props;
  private final Clock clock;

  public GenerationService(JdbcTemplate jdbc, JsonMapper json, DocumentService documents, PermissionService permissions,
      GenerationProperties props, Clock clock) {
    this.jdbc = jdbc;
    this.json = json;
    this.documents = documents;
    this.permissions = permissions;
    this.props = props;
    this.clock = clock;
  }

  // ── submit ────────────────────────────────────────────────────────

  public GenerationResponse submit(UUID userId, UUID documentId, GenerateRequest req) {
    DocumentAccess doc = documents.requireAccess(userId, documentId, WorkspaceRole.VIEWER);
    validate(req);
    Integer pending = jdbc.queryForObject(
        "select count(*) from generation_jobs where created_by = ? and status in ('QUEUED', 'RUNNING')", Integer.class, userId);
    if (pending != null && pending >= props.maxPendingPerUser()) {
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "generation_busy",
          "You have " + pending + " jobs waiting or running. Wait for one to finish, then try again.", 30L);
    }
    UUID id = UUID.randomUUID();
    Instant now = clock.instant();
    String dir = DAY_DIR.format(now) + "/" + id;
    Path jobDir = storage().resolve(dir);
    try {
      Files.createDirectories(jobDir);
      try (OutputStream out = new GZIPOutputStream(Files.newOutputStream(jobDir.resolve(INPUT)), 1 << 16)) {
        json.writeValue(out, req);
      }
      jdbc.update("""
          insert into generation_jobs (id, organization_id, workspace_id, document_id, created_by, name, document_name,
                                       status, total, storage_dir, created_at)
          values (?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)""",
          id, doc.organizationId(), doc.workspaceId(), doc.id(), userId, safeFileName(req.name(), "Documents"),
          truncate(doc.name(), 200), req.records().size(), dir, Timestamp.from(now));
    } catch (IOException | RuntimeException e) {
      deleteTree(jobDir);
      if (e instanceof ApiException a) throw a;
      throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "generation_not_saved", "The job couldn't be saved. Please try again.");
    }
    return get(userId, id);
  }

  // ── read ──────────────────────────────────────────────────────────

  /** The caller's jobs in a workspace, newest first. */
  public GenerationPage list(UUID userId, UUID workspaceId, int page, int size) {
    permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.VIEWER);
    int s = Math.max(1, Math.min(size, 100));
    int p = Math.max(0, page);
    Long total = jdbc.queryForObject("select count(*) from generation_jobs where created_by = ? and workspace_id = ?",
        Long.class, userId, workspaceId);
    List<GenerationResponse> items = jdbc.query(
        "select * from generation_jobs where created_by = ? and workspace_id = ? order by created_at desc, id limit ? offset ?",
        (rs, i) -> view(rs), userId, workspaceId, s, (long) p * s);
    return new GenerationPage(items, p, s, total == null ? 0 : total);
  }

  public GenerationResponse get(UUID userId, UUID id) {
    List<GenerationResponse> rows = jdbc.query("select * from generation_jobs where id = ? and created_by = ?",
        (rs, i) -> view(rs), id, userId);
    if (rows.isEmpty()) throw notFound();
    return rows.get(0);
  }

  /** One PDF of a finished job. */
  public Path file(UUID userId, UUID id, int index) {
    GenerationResponse job = ready(userId, id);
    if (index < 0 || index >= job.files().size()) throw notFound();
    Path p = jobDir(id).resolve(job.files().get(index).name());
    if (!Files.isRegularFile(p)) throw gone();
    return p;
  }

  /** All PDFs of a finished job as one ZIP, written straight to the response. */
  public void writeZip(UUID userId, UUID id, OutputStream target) {
    GenerationResponse job = ready(userId, id);
    Path dir = jobDir(id);
    try (ZipOutputStream zip = new ZipOutputStream(target)) {
      zip.setLevel(1);                                  // PDFs are compressed already
      for (GeneratedFile f : job.files()) {
        zip.putNextEntry(new ZipEntry(f.name()));
        try (InputStream in = Files.newInputStream(dir.resolve(f.name()))) {
          in.transferTo(zip);
        }
        zip.closeEntry();
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  public GenerationResponse ready(UUID userId, UUID id) {
    GenerationResponse job = get(userId, id);
    if (job.status().equals("EXPIRED")) throw gone();
    if (!job.status().equals("DONE")) {
      throw new ApiException(HttpStatus.CONFLICT, "generation_not_ready",
          job.status().equals("FAILED") ? "This job failed, so it has no files." : "This job's files aren't ready yet.");
    }
    return job;
  }

  /** Removes a job and its files; a running job stops after the PDFs in flight. */
  public void delete(UUID userId, UUID id) {
    String dir = jdbc.query("select storage_dir from generation_jobs where id = ? and created_by = ?",
        rs -> rs.next() ? rs.getString(1) : null, id, userId);
    if (dir == null) throw notFound();
    jdbc.update("delete from generation_jobs where id = ?", id);
    deleteTree(storage().resolve(dir));
  }

  private Path jobDir(UUID id) {
    String dir = jdbc.queryForObject("select storage_dir from generation_jobs where id = ?", String.class, id);
    return storage().resolve(dir);
  }

  private GenerationResponse view(ResultSet rs) throws SQLException {
    List<GeneratedFile> files = new ArrayList<>();
    JsonNode arr = json.readTree(rs.getString("files"));
    for (int i = 0; i < arr.size(); i++) {
      files.add(new GeneratedFile(i, arr.get(i).get("name").asString(), arr.get(i).get("size").asLong()));
    }
    return new GenerationResponse(rs.getObject("id", UUID.class), rs.getObject("workspace_id", UUID.class),
        rs.getObject("document_id", UUID.class), rs.getString("document_name"), rs.getString("name"),
        rs.getString("status"), rs.getInt("total"), rs.getInt("done"), files, rs.getLong("size_bytes"), rs.getString("error"),
        instant(rs, "created_at"), instant(rs, "started_at"), instant(rs, "finished_at"), instant(rs, "expires_at"));
  }

  private static Instant instant(ResultSet rs, String col) throws SQLException {
    Timestamp t = rs.getTimestamp(col);
    return t == null ? null : t.toInstant();
  }

  private static ApiException notFound() {
    return new ApiException(HttpStatus.NOT_FOUND, "generation_not_found", "That job doesn't exist or isn't yours.");
  }

  private ApiException gone() {
    return new ApiException(HttpStatus.GONE, "generation_expired",
        "These files were deleted: generated files are kept for " + props.keepResultsFor().toDays() + " days.");
  }

  // ── validation ────────────────────────────────────────────────────

  private void validate(GenerateRequest req) {
    if (req.records().size() > props.maxRecords()) {
      throw bad("too_many_records", "At most " + props.maxRecords() + " documents can be generated in one job.");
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
          "These documents are too large to generate in one job. Try fewer rows at a time.");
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

  // ── shared with the worker ────────────────────────────────────────

  Path storage() {
    return props.storageDir().isBlank()
        ? Path.of(System.getProperty("java.io.tmpdir"), "karthik-docs-generation")
        : Path.of(props.storageDir());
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

  /** File names: safe, ending in .pdf, unique (case-insensitive). */
  static List<String> entryNames(List<RecordInput> records) {
    Set<String> taken = new HashSet<>();
    taken.add(INPUT);
    List<String> names = new ArrayList<>(records.size());
    for (int i = 0; i < records.size(); i++) {
      String raw = records.get(i).fileName() == null ? "" : records.get(i).fileName().strip().replaceFirst("(?i)\\.pdf$", "");
      String base = safeFileName(raw, "Document " + (i + 1));
      String name = base;
      for (int n = 2; !taken.add(name.toLowerCase(Locale.ROOT) + ".pdf"); n++) name = base + " (" + n + ")";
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

  private static String truncate(String s, int max) {
    return s == null ? "" : s.length() <= max ? s : s.substring(0, max);
  }

  static void deleteTree(Path dir) {
    if (dir == null || !Files.exists(dir)) return;
    try (Stream<Path> walk = Files.walk(dir)) {
      walk.sorted(Comparator.reverseOrder()).forEach(p -> {
        try {
          Files.deleteIfExists(p);
        } catch (IOException ignored) {
          // left for the next cleanup
        }
      });
    } catch (IOException ignored) {
      // left for the next cleanup
    }
  }
}
