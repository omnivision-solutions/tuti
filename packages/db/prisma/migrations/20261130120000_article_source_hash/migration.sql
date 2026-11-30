-- The hash of each article's English as the translate job reads it (docs/plan.md L10): a translation kept up to date is
-- current while its own sourceHash matches, checked in the query. Written by the code (@tuti/jobs storeSourceHash); null
-- until then.
ALTER TABLE "article" ADD COLUMN "sourceHash" TEXT;

-- A write that changes the text without setting the hash (the previous release's, or any that leaves it to the job)
-- clears it: an unknown hash never passes for the text's.
CREATE FUNCTION article_source_hash_cleared() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.title, NEW.description, NEW.keywords, NEW.body, NEW.content) IS DISTINCT FROM (OLD.title, OLD.description, OLD.keywords, OLD.body, OLD.content)
    AND NEW."sourceHash" IS NOT DISTINCT FROM OLD."sourceHash" THEN
    NEW."sourceHash" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_source_hash_cleared BEFORE UPDATE ON "article"
  FOR EACH ROW EXECUTE FUNCTION article_source_hash_cleared();
