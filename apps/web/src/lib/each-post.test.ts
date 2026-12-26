import { expect, test } from "vitest";

import { eachPost } from "./each-post";

test("each post is done in turn; one that fails, or whose call throws, is said, and the rest still go", async () => {
  const done: number[] = [];
  const failed = await eachPost([{ number: 1 }, { number: 2 }, { number: 3 }, { number: 4 }], async (post) => {
    done.push(post.number);
    if (post.number === 2) {
      throw new Error("network down");
    }
    return post.number === 3 ? { error: "This post was already merged" } : {};
  });
  expect(done).toEqual([1, 2, 3, 4]);
  expect(failed).toEqual(["#2: Couldn't reach Tuti. Try again.", "#3: This post was already merged"]);
});

test("saved together, a few go at once and the next once those are answered; what failed is said in the posts' order", async () => {
  const going = new Map<number, (result: { error?: string }) => void>();
  const all = eachPost([1, 2, 3, 4, 5].map((number) => ({ number })), ({ number }) => new Promise((answer) => going.set(number, answer)), 2);
  expect([...going.keys()]).toEqual([1, 2]);
  // Answered the other way round: the second is said second, and nothing more goes till both are.
  going.get(2)!({ error: "No such post" });
  await new Promise((resolve) => setTimeout(resolve));
  expect([...going.keys()]).toEqual([1, 2]);
  going.get(1)!({ error: "Already merged" });
  await expect.poll(() => [...going.keys()]).toEqual([1, 2, 3, 4]);
  going.get(3)!({});
  going.get(4)!({});
  await expect.poll(() => [...going.keys()]).toEqual([1, 2, 3, 4, 5]);
  going.get(5)!({ error: "No such post" });
  expect(await all).toEqual(["#1: Already merged", "#2: No such post", "#5: No such post"]);
});
