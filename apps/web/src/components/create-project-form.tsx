"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import { keepingFields } from "@/lib/forms";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TRPCClientError } from "@trpc/client";

import { errorMessage, useTRPCClient } from "@/components/trpc";

/** `portalTemplate`: PORTAL_URL_TEMPLATE (e.g. https://{project}.tuti.so), to show the address being typed. */
export function CreateProjectForm({ portalTemplate }: { portalTemplate: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [state, action, pending] = useActionState<{ error?: string; onSlug?: boolean }, FormData>(async (_prev, form) => {
    let project: string;
    try {
      ({ project } = await trpc.projects.create.mutate({ name: String(form.get("name") ?? ""), slug: String(form.get("slug") ?? "") }));
    } catch (error) {
      // Under the URL when it's about it (taken, reserved); else the form's own, like a disposable address.
      const field = error instanceof TRPCClientError ? (error.data as { field?: string } | undefined)?.field : undefined;
      return { error: errorMessage(error), onSlug: field === "slug" };
    }
    // Its first run's setup, every step skippable, with the /app layout's list of your projects refreshed: the new one too.
    router.push(`/app/${project}/setup`);
    router.refresh();
    return {};
  }, {});
  const [slug, setSlug] = useState("");
  // The address as people see it: no scheme, no trailing slash.
  const address = portalTemplate.replace("{project}", slug.trim().toLowerCase() || "acme").replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");

  return (
    <form {...keepingFields(action)}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-name">Name</FieldLabel>
          <Input id="project-name" name="name" placeholder="Acme" required />
        </Field>
        <Field data-invalid={state.onSlug ? true : undefined}>
          <FieldLabel htmlFor="project-slug">URL</FieldLabel>
          <Input
            id="project-slug"
            name="slug"
            placeholder="acme"
            required
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-invalid={state.onSlug ? true : undefined}
          />
          <FieldDescription>Your portal will be {address}</FieldDescription>
          {state.onSlug && <FieldError>{state.error}</FieldError>}
        </Field>
        {state.error && !state.onSlug && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}
        <Button type="submit" disabled={pending} className="self-start">
          {pending ? "Creating…" : "Create project"}
        </Button>
      </FieldGroup>
    </form>
  );
}
