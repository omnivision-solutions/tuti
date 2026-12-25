-- Each article's words as search matches them, stored instead of built from its whole text on every search (docs-search.ts):
-- whole words, stemmed ("searchWords"), and words as written, for the start of one still being typed ("searchStarts").
-- Kept by triggers, so any writer keeps them right, the previous release too. Not generated columns: adding those rewrites
-- the table while nobody can read it, and an article's BEFORE UPDATE trigger (article_source_hash_cleared) has Postgres
-- work them out again on every update, so moving one article in a big collection would read the text of all of them.
ALTER TABLE "article" ADD COLUMN "searchWords" tsvector, ADD COLUMN "searchStarts" tsvector;

CREATE FUNCTION article_search_words() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  keywords text := coalesce(array_to_string(NEW.keywords, ' '), '');
BEGIN
  NEW."searchWords" := setweight(to_tsvector('english', NEW.title), 'A') || setweight(to_tsvector('english', keywords), 'B') || to_tsvector('english', NEW.body);
  NEW."searchStarts" := setweight(to_tsvector('simple', NEW.title), 'A') || setweight(to_tsvector('simple', keywords), 'B') || to_tsvector('simple', NEW.body);
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_search_words BEFORE INSERT OR UPDATE OF title, keywords, body ON "article"
  FOR EACH ROW EXECUTE FUNCTION article_search_words();

-- A translation's, stemmed in its language: the configurations of @tuti/shared's SEARCH_CONFIGS (a language added there with
-- one of its own needs it here too). Null for Japanese, Korean and Chinese, searched inside words by trigrams.
ALTER TABLE "article_translation" ADD COLUMN "searchWords" tsvector;

CREATE FUNCTION article_translation_search_words() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  config regconfig := CASE
    WHEN NEW.language = 'en' THEN 'english'
    WHEN NEW.language = 'de' THEN 'german'
    WHEN NEW.language = 'fr' THEN 'french'
    WHEN NEW.language = 'es' THEN 'spanish'
    WHEN NEW.language = 'pt-BR' THEN 'portuguese'
    WHEN NEW.language = 'it' THEN 'italian'
    WHEN NEW.language = 'nl' THEN 'dutch'
    WHEN NEW.language IN ('ja', 'ko', 'zh-CN') THEN NULL
    ELSE 'simple'
  END;
BEGIN
  NEW."searchWords" := setweight(to_tsvector(config, NEW.title), 'A') || setweight(to_tsvector(config, array_to_string(NEW.keywords, ' ')), 'B') || to_tsvector(config, NEW.body);
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_translation_search_words BEFORE INSERT OR UPDATE OF language, title, keywords, body ON "article_translation"
  FOR EACH ROW EXECUTE FUNCTION article_translation_search_words();
