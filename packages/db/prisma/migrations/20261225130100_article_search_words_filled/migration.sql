-- The words of the articles and translations already there: setting the title to itself runs the trigger. One row at a time,
-- each committed, so reads go on and a save waits for one row at most. In a migration of its own, with one statement: Prisma
-- runs several as one transaction, where COMMIT isn't allowed. Run again, it goes on from where it stopped.
DO $$
DECLARE
  row_id text;
BEGIN
  FOR row_id IN SELECT id FROM "article" WHERE "searchWords" IS NULL LOOP
    UPDATE "article" SET title = title WHERE id = row_id;
    COMMIT;
  END LOOP;
  FOR row_id IN SELECT id FROM "article_translation" WHERE "searchWords" IS NULL AND language NOT IN ('ja', 'ko', 'zh-CN') LOOP
    UPDATE "article_translation" SET title = title WHERE id = row_id;
    COMMIT;
  END LOOP;
END;
$$;
