-- Email providers (docs/plan.md, EP6): names no project gets as its mail name, kept as rows with no project (the
-- release before reads a row as taken). A project that holds one already keeps it, and its old address only.
INSERT INTO "mail_subdomain" ("subdomain", "projectId") VALUES ('abuse', NULL), ('admin', NULL), ('administrator', NULL), ('dkim', NULL), ('hostmaster', NULL),
  ('info', NULL), ('mailer-daemon', NULL), ('no-reply', NULL), ('noc', NULL), ('noreply', NULL), ('postmaster', NULL), ('rp', NULL), ('sales', NULL),
  ('security', NULL), ('support', NULL), ('webmaster', NULL)
ON CONFLICT ("subdomain") DO NOTHING;
