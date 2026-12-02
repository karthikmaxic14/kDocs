package com.karthikdocs.document;

import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.karthikdocs.audit.AuditService;
import com.karthikdocs.common.error.ApiException;
import com.karthikdocs.document.DocumentDtos.DocumentPage;
import com.karthikdocs.document.DocumentDtos.DocumentResponse;
import com.karthikdocs.document.DocumentDtos.DocumentSummary;
import com.karthikdocs.document.DocumentDtos.SaveResult;
import com.karthikdocs.document.DocumentDtos.VersionResponse;
import com.karthikdocs.document.DocumentDtos.VersionSummary;
import com.karthikdocs.permission.PermissionService;
import com.karthikdocs.permission.PermissionService.WorkspaceAccess;
import com.karthikdocs.workspace.WorkspaceRole;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Documents in workspaces. Plain SQL on purpose: the draft goes into JSONB
 * exactly as the editor produced it, and every statement carries its tenant
 * scope in plain sight.
 *
 * Access: every call starts with the caller's role in the document's workspace
 * (PermissionService). Reading needs VIEWER, changing needs EDITOR; no access
 * at all answers 404, so documents of other tenants don't seem to exist.
 *
 * Saving: the caller sends the revision it loaded; one UPDATE … WHERE revision = ?
 * either moves it on by one or changes nothing, so a stale or concurrent save can
 * never overwrite newer content: it gets 409 with the current revision instead.
 */
@Service
public class DocumentService {

  private static final String EMPTY_HTML = "<p><br></p>";

  private final JdbcTemplate jdbc;
  private final JsonMapper json;
  private final PermissionService permissions;
  private final AuditService audit;
  private final DocumentProperties props;
  private final Clock clock;

  public DocumentService(JdbcTemplate jdbc, JsonMapper json, PermissionService permissions, AuditService audit,
      DocumentProperties props, Clock clock) {
    this.jdbc = jdbc;
    this.json = json;
    this.permissions = permissions;
    this.audit = audit;
    this.props = props;
    this.clock = clock;
  }

  /** The tenant keys of a live document, before any access check. */
  private record DocRef(UUID id, UUID organizationId, UUID workspaceId) {}

  /** A document the caller may use, for features built on documents (generation): its keys, name and the caller's role. */
  public record DocumentAccess(UUID id, UUID organizationId, UUID workspaceId, String name, WorkspaceRole role) {}

  /** The document, if the caller has at least {@code min} on it; else 404 (no access) or 403 (role too low). */
  @Transactional(readOnly = true)
  public DocumentAccess requireAccess(UUID userId, UUID documentId, WorkspaceRole min) {
    Access a = access(userId, documentId, min);
    String name = jdbc.queryForObject("select name from documents where id = ?", String.class, a.doc().id());
    return new DocumentAccess(a.doc().id(), a.doc().organizationId(), a.doc().workspaceId(), name, a.role());
  }

  /** The document and the caller's role, at least {@code min}; else 404 (no access) or 403 (role too low). */
  private record Access(DocRef doc, WorkspaceRole role) {}

  private Access access(UUID userId, UUID documentId, WorkspaceRole min) {
    List<DocRef> rows = jdbc.query(
        "select id, organization_id, workspace_id from documents where id = ? and deleted_at is null",
        (rs, i) -> new DocRef(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getObject(3, UUID.class)),
        documentId);
    if (rows.isEmpty()) throw notFound();
    DocRef doc = rows.get(0);
    WorkspaceAccess wa;
    try {
      wa = permissions.requireWorkspaceRole(userId, doc.workspaceId(), WorkspaceRole.VIEWER);
    } catch (ApiException e) {
      if (e.getStatus() == HttpStatus.NOT_FOUND) throw notFound();   // not the workspace's existence either
      throw e;
    }
    if (!wa.role().atLeast(min)) {
      throw new ApiException(HttpStatus.FORBIDDEN, "forbidden",
          min == WorkspaceRole.EDITOR ? "You can view this document but not change it." : "You don't have permission to do this.");
    }
    return new Access(doc, wa.role());
  }

  // ── create, list, read ─────────────────────────────────────────────

  @Transactional
  public DocumentResponse create(UUID userId, UUID workspaceId, String name, JsonNode content) {
    WorkspaceAccess wa = permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.EDITOR);
    String clean = name.trim();
    /* No content: an empty draft, so the editor doesn't fill a new document with its sample text. */
    JsonNode draft = content != null ? requireObject(content)
        : json.createObjectNode().put("name", clean).put("html", EMPTY_HTML);
    String body = serialize(draft);
    UUID id = UUID.randomUUID();
    Timestamp now = Timestamp.from(clock.instant());
    jdbc.update("""
        insert into documents (id, organization_id, workspace_id, name, content, revision, created_by, updated_by, created_at, updated_at)
        values (?, ?, ?, ?, ?::jsonb, 1, ?, ?, ?, ?)""",
        id, wa.workspace().getOrganizationId(), workspaceId, clean, body, userId, userId, now, now);
    audit.record(wa.workspace().getOrganizationId(), userId, "document.created", "document", id,
        Map.of("name", clean, "workspaceId", workspaceId));
    return read(id, wa.role());
  }

  @Transactional(readOnly = true)
  public DocumentPage list(UUID userId, UUID workspaceId, String query, int page, int size) {
    permissions.requireWorkspaceRole(userId, workspaceId, WorkspaceRole.VIEWER);
    int p = Math.max(0, page), s = Math.max(1, Math.min(size, 100));
    String q = query == null || query.isBlank() ? null : "%" + query.trim().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
    String where = "workspace_id = ? and deleted_at is null" + (q != null ? " and name ilike ?" : "");
    Object[] args = q != null ? new Object[] {workspaceId, q} : new Object[] {workspaceId};
    Long total = jdbc.queryForObject("select count(*) from documents where " + where, Long.class, args);
    List<Object> pageArgs = new ArrayList<>(List.of(args));
    pageArgs.add(s);
    pageArgs.add((long) p * s);
    List<DocumentSummary> items = jdbc.query("""
        select id, workspace_id, organization_id, name, revision, created_by, updated_by, created_at, updated_at
        from documents where %s order by updated_at desc, id limit ? offset ?""".formatted(where),
        (rs, i) -> summary(rs), pageArgs.toArray());
    return new DocumentPage(items, p, s, total == null ? 0 : total);
  }

  @Transactional(readOnly = true)
  public DocumentResponse get(UUID userId, UUID documentId) {
    Access a = access(userId, documentId, WorkspaceRole.VIEWER);
    return read(a.doc().id(), a.role());
  }

  // ── save, rename, duplicate, delete ────────────────────────────────

  @Transactional
  public SaveResult saveContent(UUID userId, UUID documentId, Long expectedRevision, JsonNode content) {
    if (expectedRevision == null) {
      throw new ApiException(HttpStatus.PRECONDITION_REQUIRED, "revision_required",
          "Send the revision you loaded in the If-Match header, so newer changes are never overwritten.");
    }
    Access a = access(userId, documentId, WorkspaceRole.EDITOR);
    String body = serialize(requireObject(content));
    String name = nameIn(content);
    Instant now = clock.instant();
    int changed = jdbc.update("""
        update documents set content = ?::jsonb, revision = revision + 1, name = coalesce(?, name),
               updated_by = ?, updated_at = ?
        where id = ? and revision = ? and deleted_at is null""",
        body, name, userId, Timestamp.from(now), documentId, expectedRevision);
    if (changed == 0) {
      Long current = jdbc.queryForObject("select revision from documents where id = ?", Long.class, documentId);
      throw new ApiException(HttpStatus.CONFLICT, "revision_conflict",
          "This document was changed somewhere else since you opened it, so your changes weren't saved over it.")
          .with("currentRevision", current);
    }
    long revision = expectedRevision + 1;
    checkpointIfDue(a.doc(), revision, body, userId, now);
    return new SaveResult(documentId, revision, now);
  }

  /**
   * Renames the document and the name inside its draft, as a new revision: an
   * editor that has it open then gets a conflict instead of saving the old name back.
   */
  @Transactional
  public DocumentResponse rename(UUID userId, UUID documentId, String name) {
    Access a = access(userId, documentId, WorkspaceRole.EDITOR);
    String clean = name.trim();
    jdbc.update("""
        update documents set name = ?, content = jsonb_set(content, '{name}', to_jsonb(?::text)),
               revision = revision + 1, updated_by = ?, updated_at = ?
        where id = ? and deleted_at is null""",
        clean, clean, userId, Timestamp.from(clock.instant()), documentId);
    audit.record(a.doc().organizationId(), userId, "document.renamed", "document", documentId, Map.of("name", clean));
    return read(documentId, a.role());
  }

  /** A copy in the same workspace, named "Copy of …", starting at revision 1 with no history. */
  @Transactional
  public DocumentResponse duplicate(UUID userId, UUID documentId) {
    Access a = access(userId, documentId, WorkspaceRole.EDITOR);
    UUID id = UUID.randomUUID();
    Timestamp now = Timestamp.from(clock.instant());
    jdbc.update("""
        insert into documents (id, organization_id, workspace_id, name, content, revision, created_by, updated_by, created_at, updated_at)
        select ?, organization_id, workspace_id, left('Copy of ' || name, 200),
               jsonb_set(content, '{name}', to_jsonb(left('Copy of ' || name, 200))), 1, ?, ?, ?, ?
        from documents where id = ? and deleted_at is null""",
        id, userId, userId, now, now, documentId);
    audit.record(a.doc().organizationId(), userId, "document.duplicated", "document", id, Map.of("sourceId", documentId));
    return read(id, a.role());
  }

  /** Soft delete: gone from lists and reads; the row (and its history) stays for recovery. */
  @Transactional
  public void delete(UUID userId, UUID documentId) {
    Access a = access(userId, documentId, WorkspaceRole.EDITOR);
    Timestamp now = Timestamp.from(clock.instant());
    jdbc.update("update documents set status = 'DELETED', deleted_at = ?, updated_by = ?, updated_at = ? where id = ? and deleted_at is null",
        now, userId, now, documentId);
    audit.record(a.doc().organizationId(), userId, "document.deleted", "document", documentId, Map.of());
  }

  // ── versions ───────────────────────────────────────────────────────

  @Transactional(readOnly = true)
  public List<VersionSummary> versions(UUID userId, UUID documentId) {
    access(userId, documentId, WorkspaceRole.VIEWER);
    return jdbc.query("""
        select id, version_number, revision, kind, change_summary, created_by, created_at
        from document_versions where document_id = ? order by version_number desc""",
        (rs, i) -> new VersionSummary(rs.getObject(1, UUID.class), rs.getInt(2), rs.getLong(3), rs.getString(4),
            rs.getString(5), rs.getObject(6, UUID.class), rs.getTimestamp(7).toInstant()),
        documentId);
  }

  @Transactional(readOnly = true)
  public VersionResponse version(UUID userId, UUID documentId, UUID versionId) {
    access(userId, documentId, WorkspaceRole.VIEWER);
    List<VersionResponse> rows = jdbc.query("""
        select id, document_id, version_number, revision, kind, change_summary, created_by, created_at, content::text
        from document_versions where id = ? and document_id = ?""",
        (rs, i) -> new VersionResponse(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getInt(3), rs.getLong(4),
            rs.getString(5), rs.getString(6), rs.getObject(7, UUID.class), rs.getTimestamp(8).toInstant(), rs.getString(9)),
        versionId, documentId);
    if (rows.isEmpty()) {
      throw new ApiException(HttpStatus.NOT_FOUND, "version_not_found", "That version doesn't exist.");
    }
    return rows.get(0);
  }

  /** A named snapshot of the current content, taken on request. */
  @Transactional
  public VersionSummary createNamedVersion(UUID userId, UUID documentId, String summary) {
    Access a = access(userId, documentId, WorkspaceRole.EDITOR);
    /* Lock the document: version numbers are handed out one at a time per document. */
    Map<String, Object> cur = jdbc.queryForMap(
        "select revision, content::text as content from documents where id = ? for update", documentId);
    String text = summary == null || summary.isBlank() ? null : summary.trim();
    VersionSummary v = insertVersion(a.doc(), ((Number) cur.get("revision")).longValue(), (String) cur.get("content"),
        "NAMED", text, userId, clock.instant());
    audit.record(a.doc().organizationId(), userId, "document.version_created", "document", documentId,
        text == null ? Map.of("versionNumber", v.versionNumber()) : Map.of("versionNumber", v.versionNumber(), "summary", text));
    return v;
  }

  /** After a save: snapshot automatically when the newest snapshot is older than the interval (or there is none). */
  private void checkpointIfDue(DocRef doc, long revision, String body, UUID userId, Instant now) {
    Timestamp newest = jdbc.queryForObject(
        "select max(created_at) from document_versions where document_id = ?", Timestamp.class, doc.id());
    if (newest == null || !newest.toInstant().plus(props.checkpointInterval()).isAfter(now)) {
      insertVersion(doc, revision, body, "AUTO", "Automatic checkpoint", userId, now);
    }
  }

  private VersionSummary insertVersion(DocRef doc, long revision, String body, String kind, String summary,
      UUID userId, Instant now) {
    Integer next = jdbc.queryForObject(
        "select coalesce(max(version_number), 0) + 1 from document_versions where document_id = ?", Integer.class, doc.id());
    UUID id = UUID.randomUUID();
    jdbc.update("""
        insert into document_versions (id, document_id, organization_id, version_number, revision, kind, content, change_summary, created_by, created_at)
        values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?)""",
        id, doc.id(), doc.organizationId(), next, revision, kind, body, summary, userId, Timestamp.from(now));
    return new VersionSummary(id, next, revision, kind, summary, userId, now);
  }

  // ── helpers ────────────────────────────────────────────────────────

  private DocumentResponse read(UUID id, WorkspaceRole role) {
    return jdbc.queryForObject("""
        select id, workspace_id, organization_id, name, revision, created_by, updated_by, created_at, updated_at, content::text
        from documents where id = ?""",
        (rs, i) -> new DocumentResponse(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
            rs.getString(4), rs.getLong(5), role, rs.getObject(6, UUID.class), rs.getObject(7, UUID.class),
            rs.getTimestamp(8).toInstant(), rs.getTimestamp(9).toInstant(), rs.getString(10)),
        id);
  }

  private static DocumentSummary summary(ResultSet rs) throws SQLException {
    return new DocumentSummary(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
        rs.getString(4), rs.getLong(5), rs.getObject(6, UUID.class), rs.getObject(7, UUID.class),
        rs.getTimestamp(8).toInstant(), rs.getTimestamp(9).toInstant());
  }

  private static JsonNode requireObject(JsonNode content) {
    if (content == null || !content.isObject()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "content_invalid", "The document content must be a JSON object.");
    }
    return content;
  }

  private String serialize(JsonNode content) {
    String body = json.writeValueAsString(content);
    long bytes = body.getBytes(StandardCharsets.UTF_8).length;
    if (bytes > props.maxContentBytes()) {
      throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "content_too_large",
          "This document is too large to save. Large pictures make documents big: try smaller ones.")
          .with("maxBytes", props.maxContentBytes()).with("bytes", bytes);
    }
    return body;
  }

  /** The name the editor keeps in its draft ("name"), when it's a usable one. */
  private static String nameIn(JsonNode content) {
    JsonNode n = content.get("name");
    if (n == null || !n.isString()) return null;
    String s = n.asString().trim();
    if (s.isEmpty()) return null;
    return s.length() > 200 ? s.substring(0, 200) : s;
  }

  private static ApiException notFound() {
    return new ApiException(HttpStatus.NOT_FOUND, "document_not_found", "That document doesn't exist or you don't have access to it.");
  }
}
