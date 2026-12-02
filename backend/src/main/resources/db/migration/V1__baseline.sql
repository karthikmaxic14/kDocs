-- Baseline: an empty, versioned schema that Flyway owns from the start.
-- Domain tables arrive with the milestones that use them:
--   users, refresh tokens                       → authentication
--   organizations, workspaces, memberships      → tenant model
--   documents, document versions, audit logs    → document persistence
COMMENT ON SCHEMA public IS 'Karthik Docs: schema managed by Flyway (src/main/resources/db/migration)';
