import { emailImageKey, imageKey, imageWidths, mediaKeys, originalKey } from "@tuti/content";
import { prisma } from "@tuti/db";
import { handlers, lastingMediaUrl } from "@tuti/jobs";
import { savedPicture } from "@tuti/shared/media-links";
import { configFile, type S3Fake, startS3Fake } from "@tuti/testkit";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// The jobs as they are, each enqueue counted (two finishes at once queue one image job).
const jobs = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@tuti/jobs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/jobs")>();
  jobs.enqueue.mockImplementation(real.enqueue);
  return { ...real, enqueue: jobs.enqueue };
});

import { actAs, uploadsAs, addMember, createProject, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { setAvatar } from "@/test/account";
import { postVoters } from "./post-lists";
import { createPost } from "@/test/posting";

let s3: S3Fake;
let owner: TestUser;
let ada: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const { createUpload, finishUpload, uploadStatus } = await uploadsAs(() => project.slug);

beforeAll(async () => {
  s3 = await startS3Fake();
});
afterAll(() => s3.close());

beforeEach(async () => {
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  owner = await signUp("Owner");
  project = await createProject(owner);
  ada = await signUp("Ada"); // a portal user: not on the team
  actAs(ada);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const MB = 1024 * 1024;

/** A JPEG photo, `width`×`height`, with GPS coordinates in its EXIF data. */
function photo(width: number, height: number, orientation?: number) {
  let image = sharp({ create: { width, height, channels: 3, background: "#3a7" } })
    .withExif({ IFD0: { Artist: "Ada" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" } })
    .jpeg();
  if (orientation) {
    image = image.withMetadata({ orientation });
  }
  return image.toBuffer();
}

/** Uploads like the browser does: ask for a URL, PUT the file, say it's done. */
async function upload(file: Buffer, type = "image/jpeg") {
  const created = await createUpload(project.slug, { type, size: file.length });
  if ("error" in created) {
    return created;
  }
  const put = await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file), headers: { "content-type": type } });
  expect(put.ok).toBe(true);
  const finished = await finishUpload(created.mediaId);
  return { ...finished, mediaId: created.mediaId };
}

describe("processing", () => {
  test("a photo is re-encoded to WebP sizes and an email JPEG, without its metadata, and the original is deleted", async () => {
    const original = await photo(3000, 2000);
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const result = await upload(original);
    expect(result).toEqual({ mediaId: expect.any(String) });
    const id = (result as { mediaId: string }).mediaId;

    const keys = [480, 960, 1600, 2400].map((w) => imageKey(id, w));
    const status = await uploadStatus(id);
    expect(status).toMatchObject({ status: "READY", width: 2400, height: 1600 });
    const { src, urls } = status as { src: string; urls: Record<string, string> };
    expect(Object.keys(urls).sort()).toEqual([...keys, emailImageKey(id)].sort());
    expect(src).toBe(urls[imageKey(id, 2400)]);
    // Saved, not shown, by its own link (the AI image dialog's Download).
    const download = new URL((status as { download: string }).download);
    expect(download.pathname).toBe(new URL(src).pathname);
    expect(download.searchParams.get("response-content-disposition")).toBe("attachment; filename*=UTF-8''image.webp");
    // The bucket is private: the signed URL reads the file, its bare address doesn't.
    expect(new URL(src).searchParams.get("X-Amz-Signature")).toBeTruthy();
    expect((await fetch(src)).status).toBe(200);
    expect((await fetch(src.split("?")[0]!)).status).toBe(403);
    const stored = [...s3.objects.keys()].filter((key) => key.includes(id));
    expect(stored.sort()).toEqual([...keys, emailImageKey(id)].sort());

    for (const key of keys) {
      const meta = await sharp(s3.objects.get(key)!.body).metadata();
      expect(meta).toMatchObject({ format: "webp", width: Number(/(\d+)\.webp$/.exec(key)![1]) });
      expect(meta.exif).toBeUndefined();
    }
    const email = await sharp(s3.objects.get(emailImageKey(id))!.body).metadata();
    expect(email).toMatchObject({ format: "jpeg", width: 1200 });
    expect(email.exif).toBeUndefined();
    expect(s3.objects.has(originalKey(id))).toBe(false);

    const media = await prisma.media.findUniqueOrThrow({ where: { id } });
    const bytes = stored.reduce((sum, key) => sum + s3.objects.get(key)!.body.length, 0);
    expect(media).toMatchObject({ status: "READY", width: 2400, height: 1600, size: bytes });
  });

  test("photos taken sideways are turned upright; small images aren't enlarged", async () => {
    const sideways = (await upload(await photo(400, 300, 6))) as { mediaId: string };
    expect(await uploadStatus(sideways.mediaId)).toMatchObject({ width: 300, height: 400 });
    expect(s3.objects.has(imageKey(sideways.mediaId, 300))).toBe(true);
    expect(s3.objects.has(imageKey(sideways.mediaId, 480))).toBe(false);
  });

  test("files are checked by content: an SVG sent as a PNG is refused and deleted", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    const result = (await upload(svg, "image/png")) as { mediaId: string };
    expect(await uploadStatus(result.mediaId)).toEqual({ status: "FAILED" });
    expect([...s3.objects.keys()].filter((key) => key.includes(result.mediaId))).toEqual([]);
    expect(await prisma.media.findUniqueOrThrow({ where: { id: result.mediaId } })).toMatchObject({ size: 0 });
  });

  test("something that isn't an image at all is refused", async () => {
    const result = (await upload(Buffer.from("just text, not a picture"), "image/jpeg")) as { mediaId: string };
    expect(await uploadStatus(result.mediaId)).toEqual({ status: "FAILED" });
  });
});

describe("limits", () => {
  test("only JPEG, PNG, WebP and GIF; never SVG", async () => {
    for (const type of ["image/svg+xml", "text/html", "application/pdf"]) {
      expect(await createUpload(project.slug, { type, size: 1000 })).toEqual({
        error: "Only JPEG, PNG, WebP and GIF images can be uploaded",
      });
    }
  });

  test("portal users get 5 MB per image, the team 10 MB", async () => {
    expect(await createUpload(project.slug, { type: "image/png", size: 5 * MB + 1 })).toEqual({
      error: "Images can be up to 5 MB",
    });
    actAs(owner);
    expect(await createUpload(project.slug, { type: "image/png", size: 5 * MB + 1 })).toMatchObject({ mediaId: expect.any(String) });
    expect(await createUpload(project.slug, { type: "image/png", size: 10 * MB + 1 })).toEqual({
      error: "Images can be up to 10 MB",
    });
  });

  test("on its own project's portal, a team member's session uploads as a reader's does", async () => {
    actAs(owner);
    await prisma.session.updateMany({ where: { userId: owner.id }, data: { boundTo: project.id } });
    request.host = `${project.slug}.localhost:3100`;
    expect(await createUpload(project.slug, { type: "image/png", size: 5 * MB + 1 })).toEqual({ error: "Images can be up to 5 MB" });
    expect(await createUpload(project.slug, { type: "application/pdf", size: 1000, name: "notes.pdf" })).toEqual({ error: "Only the team can attach files" });
    request.host = "";
  });

  test("limits can be changed in the config file", async () => {
    vi.stubEnv("TUTI_CONFIG", configFile({ media: { maxMb: { userImage: 1 } } }));
    expect(await createUpload(project.slug, { type: "image/png", size: MB + 1 })).toEqual({ error: "Images can be up to 1 MB" });
  });

  test("a project's images share a quota", async () => {
    vi.stubEnv("TUTI_CONFIG", configFile({ media: { projectQuotaMb: 1 } }));
    const member = await addMember(project.id, "MEMBER");
    actAs(member);
    expect(await createUpload(project.slug, { type: "image/png", size: 600 * 1024 })).toMatchObject({ mediaId: expect.any(String) });
    expect(await createUpload(project.slug, { type: "image/png", size: 600 * 1024 })).toEqual({
      error: "This project has no space left for images",
    });
    // Failed uploads give their space back.
    await prisma.media.updateMany({ where: { projectId: project.id }, data: { status: "FAILED", size: 0 } });
    expect(await createUpload(project.slug, { type: "image/png", size: 600 * 1024 })).toMatchObject({ mediaId: expect.any(String) });
  });

  test("a portal user can start 30 uploads an hour, a team member 300", async () => {
    const started = (uploaderId: string, length: number) =>
      prisma.media.createMany({
        data: Array.from({ length }, () => ({ projectId: project.id, uploaderId, size: 1, status: "FAILED" as const })),
      });
    await started(ada.id, 30);
    expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({
      error: "You've uploaded a lot of images in the last hour. Try again later.",
    });
    actAs(owner);
    await started(owner.id, 299);
    expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toMatchObject({ mediaId: expect.any(String) });
    expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({
      error: "You've uploaded a lot of images in the last hour. Try again later.",
    });
  });

  test("a session another portal started uploads nothing here, even on that portal", async () => {
    const other = await createProject(owner);
    await prisma.session.updateMany({ where: { userId: ada.id }, data: { boundTo: other.id } });
    request.host = `${other.slug}.localhost:3100`;
    expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({ error: "No such project, or it isn't yours" });
    expect(await createUpload(other.slug, { type: "image/png", size: 1000 })).toMatchObject({ mediaId: expect.any(String) });
    request.host = "";
  });

  test("without media storage, uploads are off", async () => {
    vi.stubEnv("MEDIA_S3_ENDPOINT", "");
    expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({
      error: "Image uploads aren't set up on this server",
    });
  });
});

describe("finishing", () => {
  test("an upload that never arrived, or arrived with another size, isn't processed", async () => {
    const file = await photo(100, 100);
    const missing = await createUpload(project.slug, { type: "image/jpeg", size: file.length });
    expect(await finishUpload((missing as { mediaId: string }).mediaId)).toEqual({ error: "The upload didn't arrive. Try again." });

    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(Buffer.concat([file, file])) });
    expect(await finishUpload(created.mediaId)).toEqual({ error: "The upload didn't match the file. Try again." });
    expect(s3.objects.has(originalKey(created.mediaId))).toBe(false);
    expect(await uploadStatus(created.mediaId)).toEqual({ status: "FAILED" });
  });

  // Both read the upload as waiting before either claims it: each held where storage is asked (HEAD) till the other is too.
  test("two finishes at once process the image once", async () => {
    const file = await photo(100, 100);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });
    let arrived = 0;
    let bothIn!: () => void;
    const together = new Promise<void>((resolve) => (bothIn = resolve));
    s3.beforeHead = async (key) => {
      if (key === originalKey(created.mediaId) && ++arrived === 2) {
        bothIn();
      }
      await together;
    };
    jobs.enqueue.mockClear();
    const results = await Promise.all([finishUpload(created.mediaId), finishUpload(created.mediaId)]);
    s3.beforeHead = undefined;
    expect(results).toEqual([{}, {}]);
    expect(jobs.enqueue.mock.calls.filter(([name]) => name === "imageUploaded")).toEqual([["imageUploaded", { mediaId: created.mediaId }]]);
    expect(await uploadStatus(created.mediaId)).toMatchObject({ status: "READY" });
  });

  test("a finish that lands after another found the upload wrong leaves it failed, and processes nothing", async () => {
    const file = await photo(100, 100);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    const key = originalKey(created.mediaId);
    // Another size than declared: the first finish fails it.
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(Buffer.concat([file, file])) });
    let arrived = 0;
    let secondIn!: () => void;
    let releaseSecond!: () => void;
    const second = new Promise<void>((resolve) => (secondIn = resolve));
    const released = new Promise<void>((resolve) => (releaseSecond = resolve));
    s3.beforeHead = async (each) => {
      if (each !== key) {
        return;
      }
      if (++arrived === 1) {
        await second;
        return;
      }
      secondIn();
      await released;
    };
    jobs.enqueue.mockClear();
    const late = finishUpload(created.mediaId);
    const first = finishUpload(created.mediaId);
    const [one, other] = [first, late];
    const done = await Promise.race([one.then(() => "first"), other.then(() => "late")]);
    // Whichever asked storage first fails it; then the right file is there for the other, which read it as waiting.
    expect(await (done === "first" ? one : other)).toEqual({ error: "The upload didn't match the file. Try again." });
    s3.objects.set(key, { body: file, contentType: "image/jpeg" });
    releaseSecond();
    expect(await (done === "first" ? other : one)).toEqual({ error: "The upload didn't match the file. Try again." });
    s3.beforeHead = undefined;
    expect(await uploadStatus(created.mediaId)).toEqual({ status: "FAILED" });
    expect(jobs.enqueue.mock.calls.filter(([name]) => name === "imageUploaded")).toEqual([]);
  });

  test("an image whose job couldn't be queued waits to be finished again, and a retry processes it once", async () => {
    const file = await photo(100, 100);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });
    jobs.enqueue.mockClear();
    jobs.enqueue.mockImplementationOnce(async () => {
      throw new Error("The queue is down");
    });
    expect(await finishUpload(created.mediaId)).toEqual({ error: "The image couldn't be processed" });
    expect(await uploadStatus(created.mediaId)).toEqual({ status: "UPLOADING" });
    expect(await finishUpload(created.mediaId)).toEqual({});
    // The failed attempt, then the retry's one job.
    expect(jobs.enqueue.mock.calls.filter(([name]) => name === "imageUploaded")).toHaveLength(2);
    expect(await uploadStatus(created.mediaId)).toMatchObject({ status: "READY" });
  });

  test("an image is ready even when deleting its original fails: that's only tidying, and it counts the files kept", async () => {
    const file = await photo(400, 300);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });
    // Claimed, its job queued but not run here: the run below is it.
    jobs.enqueue.mockImplementationOnce(async () => {});
    expect(await finishUpload(created.mediaId)).toEqual({});
    s3.failDeletes.add(originalKey(created.mediaId));
    const warned: string[] = [];
    const result = await handlers.imageUploaded({ mediaId: created.mediaId }, { info: () => {}, warn: (message) => warned.push(message) });
    s3.failDeletes.delete(originalKey(created.mediaId));
    expect(result).toMatchObject({ ready: true });
    const media = await prisma.media.findUniqueOrThrow({ where: { id: created.mediaId } });
    expect(media.status).toBe("READY");
    const kept = [...s3.objects.entries()].filter(([key]) => key.startsWith(`m/${created.mediaId}/`));
    expect(kept.length).toBeGreaterThan(0);
    expect(media.size).toBe(kept.reduce((sum, [, object]) => sum + object.body.length, 0));
    expect(warned.some((message) => message.includes("deleting its original failed"))).toBe(true);
  });

  // A job queued twice (an enqueue that timed out but went through, then a retry): two runs at once for one image.
  test("the image job run twice at once keeps the image ready, its size counted once, and leaves no files behind", async () => {
    const quiet = { info: () => {}, warn: () => {} };
    const filesOf = (id: string) => [...s3.objects.entries()].filter(([key]) => key.includes(id) && key !== originalKey(id));
    /** An upload claimed with its job queued but not run here: the runs below are it. */
    const claimed = async () => {
      const file = await photo(400, 300);
      const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
      await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });
      jobs.enqueue.mockImplementationOnce(async () => {});
      expect(await finishUpload(created.mediaId)).toEqual({});
      return created.mediaId;
    };

    // Two runs: whichever reads the original second waits till the other is done (and has deleted it).
    const id = await claimed();
    let reads = 0;
    let oneDone!: () => void;
    const done = new Promise<void>((resolve) => (oneDone = resolve));
    s3.beforeGet = async (key) => {
      if (key === originalKey(id) && ++reads === 2) {
        await done;
      }
    };
    const results = await Promise.all([0, 1].map(() => handlers.imageUploaded({ mediaId: id }, quiet).finally(oneDone)));
    s3.beforeGet = undefined;
    expect(results.map((result) => (result.ready ? "ready" : result.skipped ? "skipped" : JSON.stringify(result))).sort()).toEqual(["ready", "skipped"]);
    const media = await prisma.media.findUniqueOrThrow({ where: { id } });
    expect(media.status).toBe("READY");
    // The ready run's files, counted once: the other wrote the same keys, which stay.
    expect(filesOf(id).length).toBeGreaterThan(0);
    expect(media.size).toBe(filesOf(id).reduce((sum, [, object]) => sum + object.body.length, 0));
    // Run again later: nothing to do.
    expect(await handlers.imageUploaded({ mediaId: id }, quiet)).toEqual({ skipped: true });

    // Settled otherwise while a run works on it (another run failed it): what this run wrote is deleted.
    const failed = await claimed();
    s3.beforeGet = async (key) => {
      if (key === originalKey(failed)) {
        await prisma.media.update({ where: { id: failed }, data: { status: "FAILED", size: 0 } });
      }
    };
    expect(await handlers.imageUploaded({ mediaId: failed }, quiet)).toEqual({ skipped: true });
    s3.beforeGet = undefined;
    expect(await prisma.media.findUniqueOrThrow({ where: { id: failed }, select: { status: true, size: true } })).toEqual({ status: "FAILED", size: 0 });
    expect(filesOf(failed)).toEqual([]);

    // Waiting again meanwhile (its claim given back, a retried finish's run to come): the keys aren't this run's to delete.
    const retried = await claimed();
    s3.beforeGet = async (key) => {
      if (key === originalKey(retried)) {
        await prisma.media.update({ where: { id: retried }, data: { status: "UPLOADING" } });
      }
    };
    expect(await handlers.imageUploaded({ mediaId: retried }, quiet)).toEqual({ skipped: true });
    s3.beforeGet = undefined;
    expect(filesOf(retried).length).toBeGreaterThan(0);

    // Both runs at work at once (both read the original): the one that lost keeps every file the ready image uses.
    const parallel = await claimed();
    let arrived = 0;
    let bothIn!: () => void;
    const together = new Promise<void>((resolve) => (bothIn = resolve));
    s3.beforeGet = async (key) => {
      if (key === originalKey(parallel) && ++arrived === 2) {
        bothIn();
      }
      if (key === originalKey(parallel)) {
        await together;
      }
    };
    const both = await Promise.all([0, 1].map(() => handlers.imageUploaded({ mediaId: parallel }, quiet)));
    s3.beforeGet = undefined;
    expect(both.map((result) => (result.ready ? "ready" : result.skipped ? "skipped" : JSON.stringify(result))).sort()).toEqual(["ready", "skipped"]);
    const ready = await prisma.media.findUniqueOrThrow({ where: { id: parallel } });
    const own = [...imageWidths(ready.width!).map((width) => imageKey(parallel, width)), emailImageKey(parallel)];
    expect(own.filter((key) => !s3.objects.has(key))).toEqual([]);

    // Settled READY at other widths meanwhile: only what isn't among its files goes (the email copy is shared).
    const wider = await claimed();
    s3.beforeGet = async (key) => {
      if (key === originalKey(wider)) {
        await prisma.media.update({ where: { id: wider }, data: { status: "READY", width: 2400, height: 1800 } });
      }
    };
    expect(await handlers.imageUploaded({ mediaId: wider }, quiet)).toEqual({ skipped: true });
    s3.beforeGet = undefined;
    expect(s3.objects.has(imageKey(wider, 400))).toBe(false);
    expect(s3.objects.has(emailImageKey(wider))).toBe(true);
  });

  test("only the uploader can finish an upload or see its status", async () => {
    const file = await photo(100, 100);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });

    actAs(owner);
    expect(await finishUpload(created.mediaId)).toEqual({ error: "Upload not found" });
    expect(await uploadStatus(created.mediaId)).toEqual({ error: "Upload not found" });
    actAs(ada);
    expect(await finishUpload(created.mediaId)).toEqual({});
    expect(await finishUpload(created.mediaId)).toEqual({ error: "Upload not found" }); // only once
  });

  test("an upload is finished, and its status read, only in the project it was made in", async () => {
    const file = await photo(100, 100);
    const created = (await createUpload(project.slug, { type: "image/jpeg", size: file.length })) as { mediaId: string; uploadUrl: string };
    await fetch(created.uploadUrl, { method: "PUT", body: new Uint8Array(file) });
    // Another project ada may act in, named with the upload's id.
    const other = await createProject(owner);
    const elsewhere = await uploadsAs(() => other.slug);
    expect(await elsewhere.finishUpload(created.mediaId)).toEqual({ error: "Upload not found" });
    expect(await elsewhere.uploadStatus(created.mediaId)).toEqual({ error: "Upload not found" });
    expect(await finishUpload(created.mediaId)).toEqual({});
  });
});

describe("cleanup", () => {
  const day = 24 * 60 * 60 * 1000;

  test("uploads no saved content uses are deleted after a day, with their files", async () => {
    const media = (fields: { attachedAt?: Date; createdAt: Date }) =>
      prisma.media.create({
        data: { projectId: project.id, uploaderId: ada.id, size: 10, status: "READY", width: 1200, height: 800, ...fields },
      });
    const [unused, used, recent] = await Promise.all([
      media({ createdAt: new Date(Date.now() - day - 60_000) }),
      media({ createdAt: new Date(Date.now() - 2 * day), attachedAt: new Date(Date.now() - day) }),
      media({ createdAt: new Date(Date.now() - day + 60_000) }),
    ]);
    for (const m of [unused, used, recent]) {
      for (const key of mediaKeys(m)) {
        s3.objects.set(key, { body: Buffer.from("x"), contentType: "image/webp" });
      }
    }

    const log = { info: () => {}, warn: () => {} };
    const requests = vi.spyOn(globalThis, "fetch");
    expect(await handlers.cleanupMedia({}, log)).toEqual({ deleted: 1, unsentAttachments: 0, failedFiles: 0, guestActions: 0 });
    // All its files in one request, not one each.
    expect(requests.mock.calls.map(([request]) => (request as Request).method)).toEqual(["POST"]);
    requests.mockRestore();

    const left = await prisma.media.findMany({ where: { projectId: project.id }, select: { id: true } });
    expect(left.map((m) => m.id).sort()).toEqual([used.id, recent.id].sort());
    expect(mediaKeys(unused).filter((key) => s3.objects.has(key))).toEqual([]);
    expect(mediaKeys(used).every((key) => s3.objects.has(key))).toBe(true);
  });

  test("a file that can't be deleted doesn't hold up the others", async () => {
    const old = () =>
      prisma.media.create({
        data: { projectId: project.id, uploaderId: ada.id, size: 10, width: 480, createdAt: new Date(Date.now() - 2 * day) },
      });
    const [stuck, fine] = [await old(), await old()];
    for (const m of [stuck, fine]) {
      for (const key of mediaKeys(m)) {
        s3.objects.set(key, { body: Buffer.from("x"), contentType: "image/webp" });
      }
    }
    s3.failDeletes.add(imageKey(stuck.id, 480));

    const requests = vi.spyOn(globalThis, "fetch");
    expect(await handlers.cleanupMedia({}, { info: () => {}, warn: () => {} })).toEqual({ deleted: 2, unsentAttachments: 0, failedFiles: 1, guestActions: 0 });
    // Only that file is tried again on its own.
    const alone = requests.mock.calls.map(([request]) => request as Request).filter(({ method }) => method === "DELETE");
    expect(new Set(alone.map(({ url }) => new URL(url).pathname))).toEqual(new Set([`/${s3.bucket}/${imageKey(stuck.id, 480)}`]));
    requests.mockRestore();
    expect(mediaKeys(fine).filter((key) => s3.objects.has(key))).toEqual([]);
    expect(await prisma.media.count({ where: { id: { in: [stuck.id, fine.id] } } })).toBe(0);
  });

  test("a storage that can't delete many files at once has them deleted one by one", async () => {
    const unused = await prisma.media.create({
      data: { projectId: project.id, uploaderId: ada.id, size: 10, width: 480, createdAt: new Date(Date.now() - 2 * day) },
    });
    for (const key of mediaKeys(unused)) {
      s3.objects.set(key, { body: Buffer.from("x"), contentType: "image/webp" });
    }
    s3.noDeleteObjects = true;
    try {
      expect(await handlers.cleanupMedia({}, { info: () => {}, warn: () => {} })).toMatchObject({ deleted: 1, failedFiles: 0 });
    } finally {
      s3.noDeleteObjects = false;
    }
    expect(mediaKeys(unused).filter((key) => s3.objects.has(key))).toEqual([]);
  });

  test("an upload claimed by the cleanup can't be used by a post saved afterwards", async () => {
    const old = await prisma.media.create({
      data: { projectId: project.id, uploaderId: ada.id, size: 10, status: "READY", width: 480, height: 320, createdAt: new Date(Date.now() - 2 * day) },
    });
    // The post's content was checked while the upload still existed…
    const form = new FormData();
    form.set("projectSlug", project.slug);
    form.set("boardSlug", "feature-requests");
    form.set("title", "Screenshot");
    form.set(
      "content",
      JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { mediaId: old.id, width: "100", align: "center", alt: "" } }] }),
    );
    const realFindMany = prisma.media.findMany.bind(prisma.media);
    vi.spyOn(prisma.media, "findMany").mockImplementationOnce((async (args: never) => {
      const found = await realFindMany(args);
      // …then the cleanup claimed it before the post was saved.
      await handlers.cleanupMedia({}, { info: () => {}, warn: () => {} });
      return found;
    }) as never);

    expect(await createPost({}, form)).toEqual({
      error: "An image is still uploading or can't be used here. Wait for it, or remove it.",
    });
    expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
  });
});

describe("avatar", () => {
  const day = 24 * 60 * 60 * 1000;
  const ready = (uploaderId: string) =>
    prisma.media.create({
      data: { projectId: project.id, uploaderId, size: 10, status: "READY", width: 480, height: 480, createdAt: new Date(Date.now() - 2 * day) },
    });
  const user = () => prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { image: true, imageId: true } });
  const release = async () => {
    await prisma.media.updateMany({ data: { attachedAt: new Date(Date.now() - 2 * day) } });
    await handlers.releaseMedia({}, { info: () => {}, warn: () => {} });
  };

  test("their own upload becomes their photo, a lasting link, kept while it's their photo", async () => {
    actAs(owner);
    const media = await ready(owner.id);
    expect(await setAvatar(media.id)).toEqual({});
    // Saved without host or path (its file and signature); read as a lasting link made then.
    const key = imageKey(media.id, imageWidths(480)[0]!);
    expect(await prisma.$queryRaw`SELECT image FROM "user" WHERE id = ${owner.id}`).toEqual([{ image: savedPicture(key) }]);
    expect(await user()).toEqual({ image: lastingMediaUrl(key), imageId: media.id });

    await release();
    expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).attachedAt).not.toBeNull();

    expect(await setAvatar(null)).toEqual({});
    expect(await user()).toEqual({ image: null, imageId: null });
    await release();
    expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).attachedAt).toBeNull();
  });

  test("an upload saved without host or path (savedPicture) is read as a lasting link: by the client, and in a post's voters", async () => {
    const media = await ready(owner.id);
    const key = imageKey(media.id, 96);
    await prisma.user.update({ where: { id: owner.id }, data: { image: savedPicture(key), imageId: media.id } });
    expect(await user()).toEqual({ image: lastingMediaUrl(key), imageId: media.id });
    const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id } });
    const post = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 900, title: "Dark mode", body: "" } });
    await prisma.vote.create({ data: { postId: post.id, userId: owner.id, projectId: project.id } });
    expect((await postVoters(project.id, null, post.id)).map((voter) => voter.image)).toEqual([lastingMediaUrl(key)]);
    // Through relations and lists too, as most pictures are shown (a post's author, the team's members).
    expect(await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { author: { select: { image: true } } } })).toEqual({ author: { image: lastingMediaUrl(key) } });
    expect(await prisma.teamMember.findMany({ where: { userId: owner.id }, select: { user: { select: { image: true } } } })).toEqual([{ user: { image: lastingMediaUrl(key) } }]);
    // Only users' pictures: a JSON value with an `image` (a user's properties from the team's app) stays as it is.
    await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "owner-1", userId: owner.id, properties: { image: savedPicture(key) } } });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { image: true, ssoIdentity: { select: { properties: true } } } })).toEqual({
      image: lastingMediaUrl(key),
      ssoIdentity: { properties: { image: savedPicture(key) } },
    });
  });

  test("someone who leaves the team gets their initials back, and the upload is released; a photo set elsewhere since stays", async () => {
    const member = await addMember(project.id, "MEMBER");
    const other = await addMember(project.id, "MEMBER");
    const people = [member, other];
    const uploads = await Promise.all(people.map((person) => ready(person.id)));
    for (const [i, person] of people.entries()) {
      actAs(person);
      expect(await setAvatar(uploads[i]!.id)).toEqual({});
    }
    // Their photo since comes from elsewhere (sign-in), the upload still recorded; a path that happens to hold the
    // upload's id isn't the upload (only the saved form is).
    const elsewhere = `https://example.com/media/${uploads[1]!.id}/face.png`;
    await prisma.user.update({ where: { id: other.id }, data: { image: elsewhere } });
    await prisma.teamMember.deleteMany({ where: { projectId: project.id, userId: { in: people.map((person) => person.id) } } });

    await release();
    const after = await prisma.user.findMany({ where: { id: { in: people.map((person) => person.id) } }, select: { id: true, image: true, imageId: true } });
    expect(after.find((p) => p.id === member.id)).toMatchObject({ image: null, imageId: null });
    expect(after.find((p) => p.id === other.id)).toMatchObject({ image: elsewhere, imageId: null });
    const media = await prisma.media.findMany({ where: { id: { in: uploads.map((u) => u.id) } }, select: { attachedAt: true } });
    expect(media.map((m) => m.attachedAt)).toEqual([null, null]);
  });

  test("someone else's upload, one not processed yet, or a reader's own (not on the team) isn't", async () => {
    actAs(ada);
    expect(await setAvatar((await ready(ada.id)).id)).toEqual({ error: "Upload not found" });
    actAs(owner);
    expect(await setAvatar((await ready(ada.id)).id)).toEqual({ error: "Upload not found" });
    const processing = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "PROCESSING" } });
    expect(await setAvatar(processing.id)).toEqual({ error: "Upload not found" });
    expect(await user()).toEqual({ image: null, imageId: null });
  });
});
