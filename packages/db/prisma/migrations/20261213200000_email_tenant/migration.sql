-- Tenants Tuti set up at an email provider (docs/plan.md, Email providers, EP8): PostShiba's, each once it has the SMTP
-- login its API sends need, keyed `<team>/<cluster>/<slug>`. A new table: the release before knows nothing of it.
CREATE TABLE "email_tenant" (
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_tenant_pkey" PRIMARY KEY ("provider","name")
);
