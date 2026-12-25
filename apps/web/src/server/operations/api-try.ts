import { prisma } from "@tuti/db";
import { z } from "zod";

import { apiReferencePage } from "../api-reference-queries";
import { defineOperation, OperationError } from "./define";
import { apiConsoleDoc, apiOperation } from "./docs-portal";

/**
 * What a reader may try from an API reference's page (Try it through Tuti, server/api-try.ts): the reference and the
 * operation, only on the help center, for whoever may read its tab, and only while the team lets readers try requests
 * (Settings' Try it); off, it's as if nothing could be tried. The route sends the request (its limits, its checks).
 */
export const getTryTarget = defineOperation({
  name: "apiReferences.tryTarget",
  title: "Open Try it",
  summary: "The API reference operation a reader may try from the help center: only while Try it is on, for whoever may read its tab.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ reference: z.string().min(1).max(200), operation: z.string().min(1).max(200) }),
  output: z.object({
    baseUrl: z.string().nullable(),
    /** What tryRequest builds the request from, as the operation's page gives its console: never the whole spec. */
    doc: apiConsoleDoc,
    operation: apiOperation,
  }),
  run: async ({ projectId }, input) => {
    const { slug } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
    const page = await apiReferencePage(slug, input.reference, input.operation);
    const operation = page?.kind === "reference" && page.reference.tryIt ? page.operations.find((o) => o.slug === input.operation) : undefined;
    if (page?.kind !== "reference" || !operation) {
      throw new OperationError(404, "not_found", "Not found");
    }
    // What the console reads, as the operation's page gives it (components/portal-api-operation.tsx): the spec's format,
    // servers and ways of signing, and this operation. Never the whole spec: it's served to readers, and has what the team hid.
    const { format, servers, auth } = page.doc;
    return { baseUrl: page.reference.baseUrl, doc: { format, servers, auth }, operation: { ...operation, responses: [], description: "" } };
  },
});
