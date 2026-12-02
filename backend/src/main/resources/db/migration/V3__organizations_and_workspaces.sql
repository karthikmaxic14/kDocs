-- Tenant model: organizations own workspaces; users join both through memberships.
-- Composite foreign keys keep every membership inside one organization, so a
-- workspace membership can never point across tenants, even by a bug.

CREATE TABLE organizations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(120) NOT NULL,
  slug       VARCHAR(60)  NOT NULL UNIQUE,
  status     VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE organization_members (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES organizations (id),
  user_id         UUID        NOT NULL REFERENCES users (id),
  role            VARCHAR(20) NOT NULL CHECK (role IN ('OWNER', 'ORG_ADMIN', 'ORG_MEMBER')),
  status          VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REMOVED')),
  joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organization_members_org_user_uq UNIQUE (organization_id, user_id)
);
CREATE INDEX organization_members_user_idx ON organization_members (user_id);

CREATE TABLE workspaces (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL REFERENCES organizations (id),
  name            VARCHAR(120) NOT NULL,
  created_by      UUID         NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- target for composite keys that pin rows to this workspace's organization
  CONSTRAINT workspaces_id_org_uq UNIQUE (id, organization_id)
);
CREATE INDEX workspaces_org_idx ON workspaces (organization_id);

CREATE TABLE workspace_members (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID        NOT NULL,
  organization_id UUID        NOT NULL,
  user_id         UUID        NOT NULL,
  role            VARCHAR(20) NOT NULL CHECK (role IN ('WORKSPACE_ADMIN', 'EDITOR', 'VIEWER')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_members_ws_user_uq UNIQUE (workspace_id, user_id),
  -- the workspace really belongs to organization_id …
  CONSTRAINT workspace_members_ws_fk FOREIGN KEY (workspace_id, organization_id)
    REFERENCES workspaces (id, organization_id),
  -- … and the user is a member of that same organization
  CONSTRAINT workspace_members_org_member_fk FOREIGN KEY (organization_id, user_id)
    REFERENCES organization_members (organization_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);
