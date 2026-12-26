-- Each article's words as search matches them, stored instead of built from its whole text on every search (docs-search.ts):
-- whole words, stemmed ("searchWords"), and words as written, for the start of one still being typed ("searchStarts"). A
-- translation's, stemmed in its language. Written by the jobs (@tuti/jobs storeArticleWords, storeTranslationWords); while
-- one's are null, as every row's are here, search builds them from its text.
ALTER TABLE "article" ADD COLUMN "searchWords" tsvector, ADD COLUMN "searchStarts" tsvector;
ALTER TABLE "article_translation" ADD COLUMN "searchWords" tsvector;

-- A write that changes the text (the previous release's too) clears them: stored words are always the text's. Built by a
-- job and not here, so a save never waits for them, nor fails for a text Postgres can't take.
CREATE FUNCTION search_words_cleared() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchWords" := NULL;
  IF TG_TABLE_NAME = 'article' THEN
    NEW."searchStarts" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_search_words_cleared BEFORE UPDATE OF title, keywords, body ON "article" FOR EACH ROW
  WHEN ((OLD.title, OLD.keywords, OLD.body) IS DISTINCT FROM (NEW.title, NEW.keywords, NEW.body))
  EXECUTE FUNCTION search_words_cleared();

CREATE TRIGGER article_translation_search_words_cleared BEFORE UPDATE OF language, title, keywords, body ON "article_translation" FOR EACH ROW
  WHEN ((OLD.language, OLD.title, OLD.keywords, OLD.body) IS DISTINCT FROM (NEW.language, NEW.title, NEW.keywords, NEW.body))
  EXECUTE FUNCTION search_words_cleared();
