-- The announcement popup (Settings → Changelog) is on for every project there is too, as it is for new ones since the
-- column's default became true: a project turns it off in Settings → Changelog.
UPDATE "project" SET "widgetPopup" = true WHERE "widgetPopup" = false;
