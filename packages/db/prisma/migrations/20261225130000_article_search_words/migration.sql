-- Each article's words as search matches them, stored instead of built from its whole text on every search (docs-search.ts):
-- whole words, stemmed ("searchWords"), and words as written, for the start of one still being typed ("searchStarts").
-- Kept by triggers, so any writer keeps them right, the previous release too. Not generated columns: adding those rewrites
-- the table while nobody can read it, and an article's BEFORE UPDATE trigger (article_source_hash_cleared) has Postgres
-- work them out again on every update, so moving one article in a big collection would read the text of all of them.
-- The rows already there stay null here (a long fill would hold up the start) until fillSearchWords (@tuti/jobs) fills them;
-- search builds a null one's from its text meanwhile, by the same function.
ALTER TABLE "article" ADD COLUMN "searchWords" tsvector, ADD COLUMN "searchStarts" tsvector;
ALTER TABLE "article_translation" ADD COLUMN "searchWords" tsvector;

-- The title counts most (A), then the keywords (B), then the text (D). STABLE, as array_to_string is: Postgres then puts it
-- in the query itself, and builds the words only of a row without them.
CREATE FUNCTION search_words(config regconfig, title text, keywords text[], body text) RETURNS tsvector LANGUAGE sql STABLE AS $$
  SELECT setweight(to_tsvector(config, title), 'A') || setweight(to_tsvector(config, coalesce(array_to_string(keywords, ' '), '')), 'B') || to_tsvector(config, body)
$$;

-- SET search_path, here and below: a restore writes rows with an empty one, where search_words wouldn't be found.
CREATE FUNCTION article_search_words() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  NEW."searchWords" := search_words('english', NEW.title, NEW.keywords, NEW.body);
  NEW."searchStarts" := search_words('simple', NEW.title, NEW.keywords, NEW.body);
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_search_words BEFORE INSERT OR UPDATE OF title, keywords, body ON "article"
  FOR EACH ROW EXECUTE FUNCTION article_search_words();

-- A translation's, stemmed in its language: the configurations of @tuti/shared's SEARCH_CONFIGS (a language added there with
-- one of its own needs it here too). Null for Japanese, Korean and Chinese, searched inside words by trigrams.
CREATE FUNCTION article_translation_search_words() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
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
  NEW."searchWords" := search_words(config, NEW.title, NEW.keywords, NEW.body);
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_translation_search_words BEFORE INSERT OR UPDATE OF language, title, keywords, body ON "article_translation"
  FOR EACH ROW EXECUTE FUNCTION article_translation_search_words();
