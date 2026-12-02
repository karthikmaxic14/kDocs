-- Generation jobs: PDF files made from a document and rows of data, in the background.
-- The editor uploads the laid-out pages; a scheduled worker makes the PDFs and keeps
-- them on disk under <storage>/<yyyy>/<mm>/<dd>/<job id>/ (storage_dir), listed in files.

CREATE TABLE generation_jobs (
  id              UUID PRIMARY KEY,
  organization_id UUID         NOT NULL,
  workspace_id    UUID         NOT NULL,
  document_id     UUID         NOT NULL,
  created_by      UUID         NOT NULL REFERENCES users (id),
  name            VARCHAR(200) NOT NULL,                -- the download's name, without extension
  document_name   VARCHAR(200) NOT NULL,                -- the document's name when the job was made
  status          VARCHAR(10)  NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'EXPIRED')),
  total           INT          NOT NULL CHECK (total > 0),
  done            INT          NOT NULL DEFAULT 0,
  attempts        INT          NOT NULL DEFAULT 0,      -- times a worker has picked it up
  files           JSONB        NOT NULL DEFAULT '[]'::jsonb,   -- [{"name": "...pdf", "size": 123}] in row order
  size_bytes      BIGINT       NOT NULL DEFAULT 0,
  storage_dir     VARCHAR(300) NOT NULL,                -- relative to app.generation.storage-dir
  error           VARCHAR(500),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  started_at      TIMESTAMPTZ,
  finished_at     TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ,                          -- files are deleted after this (status → EXPIRED)
  CONSTRAINT generation_jobs_doc_fk FOREIGN KEY (document_id, organization_id) REFERENCES documents (id, organization_id),
  CONSTRAINT generation_jobs_ws_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES workspaces (id, organization_id)
);
CREATE INDEX generation_jobs_mine_idx ON generation_jobs (created_by, workspace_id, created_at DESC);
CREATE INDEX generation_jobs_queue_idx ON generation_jobs (created_at) WHERE status = 'QUEUED';
CREATE INDEX generation_jobs_expiry_idx ON generation_jobs (expires_at) WHERE status = 'DONE';
