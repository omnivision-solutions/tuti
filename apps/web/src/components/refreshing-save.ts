"use client";

import { useRouter } from "next/navigation";

import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";

/**
 * A save through the router (`client`), in the page's order (useInOrder: tRPC calls don't wait for each other, as server
 * actions did), the page refreshed once it's saved and before `save` answers, so a caller awaiting it in its transition
 * or action refreshes inside it (AGENTS.md). Nothing, or what it was refused with.
 */
export function useRefreshingSave() {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  return {
    client,
    save: (call: () => Promise<unknown>): Promise<{ error?: string }> =>
      inOrder(call).then(
        () => {
          router.refresh();
          return {};
        },
        (error: unknown) => ({ error: errorMessage(error) }),
      ),
  };
}
