-- New projects' widgets pop up new announcements (Settings → Changelog's Announcement popup); existing projects keep theirs.
ALTER TABLE "project" ALTER COLUMN "widgetPopup" SET DEFAULT true;
