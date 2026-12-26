/**
 * How many rows' saves go at once, in one request (the tRPC client batches calls made together). Few: the server runs a
 * batch's calls side by side, each in a transaction, and a process has 10 database connections for everybody.
 */
export const SAVES_TOGETHER = 5;

/**
 * Does `run` to each post, `together` at a time (one, unless rows can be saved side by side: never a merge, whose posts
 * all write to the one kept), the next ones once those are answered; returns what failed and why ("#12: …"), in the
 * posts' order. One failing, or its call throwing (the network, the server), is that post's: the rest still go.
 */
export async function eachPost<P extends { number: number }>(posts: P[], run: (post: P) => Promise<{ error?: string }>, together = 1): Promise<string[]> {
  const failed: string[] = [];
  for (let i = 0; i < posts.length; i += together) {
    const group = posts.slice(i, i + together);
    const results = await Promise.all(group.map((post) => run(post).catch(() => ({ error: "Couldn't reach Tuti. Try again." }))));
    results.forEach((result, k) => {
      if (result.error) {
        failed.push(`#${group[k]!.number}: ${result.error}`);
      }
    });
  }
  return failed;
}
