-- Email providers (docs/plan.md, EP6): names no project gets as its mail name, kept as rows with no project (the
-- release before reads a row as taken). A project that holds one already keeps it, and its old address only.
INSERT INTO "mail_subdomain" ("subdomain", "projectId") VALUES ('abuse', NULL), ('dkim', NULL), ('postmaster', NULL), ('rp', NULL)
ON CONFLICT ("subdomain") DO NOTHING;
