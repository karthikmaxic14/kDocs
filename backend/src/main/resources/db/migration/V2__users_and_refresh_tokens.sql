-- Authentication: accounts and refresh-token sessions.

CREATE TABLE users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email          VARCHAR(254) NOT NULL,                 -- stored lower-cased
  password_hash  VARCHAR(100) NOT NULL,                 -- BCrypt, never the password
  first_name     VARCHAR(100) NOT NULL,
  last_name      VARCHAR(100) NOT NULL,
  status         VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  email_verified BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

-- One row per issued refresh token. Only a SHA-256 hash of the token is kept.
-- Tokens rotate on every use; all tokens from one sign-in share a family_id,
-- so presenting an already-rotated token revokes the whole family (theft signal).
CREATE TABLE refresh_tokens (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_id      UUID         NOT NULL,
  token_hash     VARCHAR(64)  NOT NULL UNIQUE,
  expires_at     TIMESTAMPTZ  NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  revoked_at     TIMESTAMPTZ,
  revoked_reason VARCHAR(20)  CHECK (revoked_reason IN ('ROTATED', 'LOGOUT', 'REUSE_DETECTED')),
  replaced_by    UUID         REFERENCES refresh_tokens (id)
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
