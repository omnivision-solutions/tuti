"use server";

import { prisma } from "@tuti/db";

import type { FormState } from "./form-state";
import { createPost as createPostOperation } from "./operations/create";
import { asAnyone, call } from "./operations/run";

/** Posts on a portal board; see the posts.create operation. */
export async function createPost(_prev: FormState, formData: FormData): Promise<FormState> {
  const value = (name: string) => {
    const field = formData.get(name);
    return typeof field === "string" ? field : undefined;
  };
  return asAnyone(
    "Sign in to post feedback",
    "Board not found",
    () => prisma.project.findUnique({ where: { slug: value("projectSlug") ?? "" }, select: { id: true } }),
    (context) =>
      call(createPostOperation, context, {
        board: value("boardSlug") ?? "",
        title: value("title") ?? "",
        content: value("content") || undefined,
        body: value("body"),
      }),
  );
}
