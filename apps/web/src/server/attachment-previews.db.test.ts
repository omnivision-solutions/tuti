import { randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";

import { attachmentPreviewKey } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { billingFile, type S3Fake, startS3Fake } from "@tuti/testkit";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { widgetToken } from "@/server/auth/widget-session";
import { actAs, callerAs, createProject, signUp } from "@/test/helpers";
import { widgetConversation, widgetStartConversation } from "@/test/widget-messages";

import { upsertProjectUser } from "./project-users";

/** The small copies conversations show of the pictures sent in them (@tuti/jobs attachment-previews.ts). */

let s3: S3Fake;
beforeAll(async () => {
  s3 = await startS3Fake();
});
afterAll(() => s3.close());
beforeEach(() => {
  s3.beforeGet = s3.beforePut = undefined;
  s3.failPuts.clear();
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
});

const quiet = { info: () => {}, warn: () => {} };
const run = () => handlers.previewAttachments({}, quiet);

/** Noise: a picture that stays large however it's kept, as a photo does. */
const noise = (width: number, height: number, channels: 3 | 4 = 3) => sharp(randomBytes(width * height * channels), { raw: { width, height, channels } });
const photo = () => noise(800, 600).jpeg().toBuffer();

/** A project whose user wrote in the widget, and the team's reply with these files: how both sides see them, and their rows. */
async function sent(files: Record<string, [type: string, body: Buffer]>) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const auth = { token: widgetToken(project.id, await upsertProjectUser(project.id, "user-42", { name: "Sam" })) };
  await widgetStartConversation(project.slug, auth, "Can I see it?");
  actAs(owner);
  const team = await callerAs(owner);
  const ids = await Promise.all(
    Object.entries(files).map(async ([filename, [contentType, body]]) => {
      const started = await team.conversations.upload({ project: project.slug, filename, contentType, size: body.length });
      await fetch(started.uploadUrl, { method: "PUT", body: new Uint8Array(body), headers: { "content-type": started.contentType } });
      return started.id;
    }),
  );
  await team.conversations.reply({ project: project.slug, number: 1, body: "Here", attachments: ids });
  const row = await prisma.conversationAttachment.findFirstOrThrow({ where: { projectId: project.id } });
  // In the order of their names here: uploaded at once, they come in any.
  const inOrder = <T extends { filename: string }>(shown: T[]) => Object.keys(files).map((name) => shown.find((a) => a.filename === name)!);
  return {
    project,
    row,
    stored: () => [...s3.objects.keys()].filter((key) => key.includes(project.id)).sort(),
    inbox: async () => inOrder((await team.inbox.conversation({ project: project.slug, number: 1 })).conversation!.messages[1]!.attachments),
    phone: async () => inOrder((await team.conversations.get({ project: project.slug, number: 1 })).messages[1]!.attachments),
    widget: async () => {
      const opened = await widgetConversation(project.slug, auth, 1);
      return "messages" in opened ? inOrder(opened.messages[1]!.attachments) : [];
    },
  };
}

test("a picture is shown by a small copy once the job has made it, the same way up and see-through where it is; the picture itself stays as sent, a click away", async () => {
  // A phone's: kept on its side, with a note to turn it.
  const turned = await noise(800, 600).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const clear = await noise(1000, 400, 4).png().toBuffer();
  // Taller than a WebP can be.
  const tall = await noise(10, 17_000).png().toBuffer();
  const { inbox, widget, phone } = await sent({ "photo.jpg": ["image/jpeg", turned], "clear.png": ["image/png", clear], "tall.png": ["image/png", tall] });
  // Until then: as it was sent, its size not known.
  expect(await inbox()).toMatchObject([{ image: true, previewUrl: null, width: null, height: null }, { previewUrl: null }, { previewUrl: null }]);
  expect(await phone()).toMatchObject([{ url: expect.any(String), previewUrl: null, width: null, height: null }, { previewUrl: null }, { previewUrl: null }]);

  await run();
  const shown = await inbox();
  expect(shown).toMatchObject([
    { image: true, width: 600, height: 800 },
    { image: true, width: 1000, height: 400 },
    { image: true, width: 10, height: 17_000 },
  ]);
  expect(await widget()).toEqual(shown);
  // conversations.get, which the phone app reads (and the public API): its contentType says it's an image.
  expect(await phone()).toEqual(shown.map(({ image: _, ...a }) => a));
  const read = async (url: string | null) => Buffer.from(await (await fetch(url!)).arrayBuffer());
  const small = await Promise.all(shown.map((a) => read(a.previewUrl).then((body) => sharp(body).metadata())));
  // Twice what's shown at most: 192 pixels high on the page, a tall one 220 wide in the phone app.
  expect(small).toMatchObject([
    { format: "webp", width: 440, height: 587 },
    { format: "webp", width: 960, height: 384, hasAlpha: true },
    { format: "webp", height: 4096 },
  ]);
  expect(small[0]!.orientation).toBeUndefined();
  expect(await read(shown[0]!.url)).toEqual(turned);
  // Read with a link signed as the picture's own is, never one that says where the file is.
  expect(shown[0]).not.toHaveProperty("key");
  expect(new URL(shown[0]!.previewUrl!).searchParams.get("X-Amz-Expires")).toBe(new URL(shown[0]!.url!).searchParams.get("X-Amz-Expires"));
  });

test("a moving picture, a small one, a broken one and anything that isn't a picture are shown as sent, and looked at once", async () => {
  const frames = Buffer.concat([await noise(200, 200).raw().toBuffer(), await noise(200, 200).raw().toBuffer()]);
  const film = () => sharp(frames, { raw: { width: 200, height: 400, channels: 3, pageHeight: 200 } });
  const png = await noise(300, 300).png().toBuffer();
  // Says it opens to 400 million pixels.
  const bomb = Buffer.from(png);
  bomb.writeUInt32BE(20_000, 16);
  bomb.writeUInt32BE(20_000, 20);
  bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29);
  const files: Record<string, [string, Buffer]> = {
    "moving.gif": ["image/gif", await film().gif().toBuffer()],
    "moving.webp": ["image/webp", await film().webp({ lossless: true }).toBuffer()],
    // An animated PNG: its animation's chunk, right after the header's 33 bytes.
    "moving.png": ["image/png", Buffer.concat([png.subarray(0, 33), Buffer.from("\0\0\0\x08acTL\0\0\0\x01\0\0\0\0\0\0\0\0", "latin1"), png.subarray(33)])],
    "small.png": ["image/png", await sharp({ create: { width: 40, height: 30, channels: 3, background: "#fff" } }).png().toBuffer()],
    "broken.png": ["image/png", png.subarray(0, 100_000)],
    "drawn.png": ["image/png", Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="2000"><rect width="9" height="9"/></svg>${" ".repeat(9000)}`)],
    "bomb.png": ["image/png", bomb],
    // A download, never shown.
    "photo.heic": ["image/heic", png],
  };
  const { inbox, stored } = await sent(files);
  const ran = await run();
  expect((await inbox()).map((a) => [a.filename, a.previewUrl, !!a.url, a.width])).toEqual([
    ["moving.gif", null, true, 200],
    ["moving.webp", null, true, 200],
    ["moving.png", null, true, 300],
    ["small.png", null, true, 40],
    ["broken.png", null, true, null],
    ["drawn.png", null, true, null],
    ["bomb.png", null, true, null],
    ["photo.heic", null, true, null],
  ]);
  expect(ran).toEqual({ looked: 8, made: 0 });
  expect(stored()).toHaveLength(8);
  expect(await run()).toEqual({ looked: 0, made: 0 });
});

test("where the storage refuses the small copy, the picture is shown as sent and the next run makes it; one that came long before is left", async () => {
  const { row, inbox } = await sent({ "photo.jpg": ["image/jpeg", await photo()] });
  s3.failPuts.add(attachmentPreviewKey(row.key));
  expect(await run()).toEqual({ looked: 1, made: 0 });
  expect(await inbox()).toMatchObject([{ previewUrl: null, url: expect.any(String) }]);
  s3.failPuts.clear();
  expect(await run()).toEqual({ looked: 1, made: 1 });

  await prisma.conversationAttachment.update({ where: { id: row.id }, data: { preview: null, createdAt: new Date(Date.now() - 2 * 60 * 60_000) } });
  s3.failPuts.add(attachmentPreviewKey(row.key));
  expect(await run()).toEqual({ looked: 1, made: 0 });
  expect(await run()).toEqual({ looked: 0, made: 0 });
});

test("a conversation deleted while its picture's small copy is being made leaves neither file", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const old = async () => {
    const it = await sent({ "photo.jpg": ["image/jpeg", await photo()] });
    await prisma.conversation.updateMany({ where: { projectId: it.project.id }, data: { status: "CLOSED", activeAt: new Date(Date.now() - 400 * 86_400_000) } });
    return it;
  };
  // Deleted, files and all, while the job is still reading the picture.
  const reading = await old();
  s3.beforeGet = async () => {
    s3.beforeGet = undefined;
    await handlers.deleteOldHistory({}, quiet);
  };
  await run();
  expect(reading.stored()).toEqual([]);

  // Its deletion starts while the copy is on its way to the storage: it waits for it, then deletes both.
  const storing = await old();
  let deleting: Promise<unknown> | undefined;
  s3.beforePut = async (key) => {
    if (key === attachmentPreviewKey(storing.row.key)) {
      deleting = handlers.deleteOldHistory({}, quiet);
      // Under way, waiting on the row the job holds.
      await vi.waitFor(
        async () => {
          const [{ waiting }] = await prisma.$queryRaw<[{ waiting: number }]>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(waiting).toBeGreaterThan(0);
        },
        // The test's own limit decides.
        { timeout: 60_000 },
      );
    }
  };
  expect(await run()).toEqual({ looked: 1, made: 1 });
  await deleting;
  expect(storing.stored()).toEqual([]);
});
