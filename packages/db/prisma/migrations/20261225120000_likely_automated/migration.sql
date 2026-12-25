-- Conversations started by a service's notice rather than a person (docs/plan.md, HR3): set from the email that starts one.
ALTER TABLE "conversation" ADD COLUMN "likelyAutomated" BOOLEAN NOT NULL DEFAULT false;

-- Older ones, by address alone (an email's headers are deleted once read): email-started, from a no-reply or notification
-- address (AUTOMATED_SENDERS in apps/web/src/lib/email-noise.ts, separators and a +tag left out), that no teammate has
-- replied to. One pass over the table; each candidate's replies looked up by its messages' conversationId index.
UPDATE "conversation" c SET "likelyAutomated" = true
WHERE c."origin" = 'EMAIL'
  AND regexp_replace(split_part(split_part(c."email", '@', 1), '+', 1), '[-_.]', '', 'g')
    IN ('noreply', 'donotreply', 'notifications', 'notification', 'notify', 'alerts', 'alert', 'mailer', 'news', 'newsletter')
  AND NOT EXISTS (SELECT 1 FROM "conversation_message" m WHERE m."conversationId" = c."id" AND m."author" = 'TEAM' AND NOT m."note");
