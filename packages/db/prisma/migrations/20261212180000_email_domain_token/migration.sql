-- A team's domain on the server's own DNS records (docs/plan.md, Email providers, EP3): the token its two CNAMEs lead to.
-- Null on a domain added before, which keeps its provider's own records.
ALTER TABLE "email_domain" ADD COLUMN "token" TEXT;
