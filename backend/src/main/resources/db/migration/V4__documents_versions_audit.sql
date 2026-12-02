-- Documents, their version snapshots, and the audit trail.
-- content is the editor's draft object, stored as given (JSONB keeps it as
-- data: key order and whitespace aren't preserved, values are).

CREATE TABLE documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL,
  workspace_id    UUID         NOT NULL,
  name            VARCHAR(200) NOT NULL,
  content         JSONB        NOT NULL,
  revision        BIGINT       NOT NULL DEFAULT 1,     -- +1 on every content save (optimistic concurrency)
  status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DELETED')),
  created_by      UUID         NOT NULL REFERENCES users (id),
  updated_by      UUID         NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ,                         -- soft delete
  -- the workspace really belongs to organization_id
  CONSTRAINT documents_ws_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES workspaces (id, organization_id),
  CONSTRAINT documents_id_org_uq UNIQUE (id, organization_id)
);
CREATE INDEX documents_ws_active_idx ON documents (workspace_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE document_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     UUID         NOT NULL,
  organization_id UUID         NOT NULL,
  version_number  INT          NOT NULL,
  revision        BIGINT       NOT NULL,               -- the document revision this snapshot is of
  kind            VARCHAR(10)  NOT NULL CHECK (kind IN ('AUTO', 'NAMED')),
  content         JSONB        NOT NULL,
  change_summary  VARCHAR(200),
  created_by      UUID         NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- same organization as its document
  CONSTRAINT document_versions_doc_fk FOREIGN KEY (document_id, organization_id) REFERENCES documents (id, organization_id),
  CONSTRAINT document_versions_num_uq UNIQUE (document_id, version_number)
);

CREATE TABLE audit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES organizations (id),
  user_id         UUID        REFERENCES users (id),
  action          VARCHAR(60) NOT NULL,                 -- e.g. document.created
  resource_type   VARCHAR(40) NOT NULL,                 -- e.g. document
  resource_id     UUID,
  details         JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_org_time_idx ON audit_logs (organization_id, created_at DESC);
