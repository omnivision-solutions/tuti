import type { FormState } from "@/server/form-state";

import { headers } from "./next-headers";

/**
 * Posting from the portal's and the widget's new post form, as it sends it (components/new-post-form.tsx): posts.create
 * through /api/trpc's context, as the request's own cookies (actAs, onPortal) or, from the widget, as the widget's person
 * (`Authorization: Widget <token>`). From a language's address (the proxy's headers a test sets), the call says the page's
 * language, as the app's tRPC client does. `{}`, or the refusal's message.
 */
async function post(formData: FormData, widgetToken?: string): Promise<FormState> {
  const [{ createCaller }, { requestContext }, { PAGE_LANGUAGE_HEADER }] = await Promise.all([
    import("@/server/trpc/server"),
    import("@/server/trpc/context"),
    import("@/lib/language-addresses"),
  ]);
  const said = await headers();
  const value = (name: string) => {
    const field = formData.get(name);
    return typeof field === "string" ? field : undefined;
  };
  const project = value("projectSlug") ?? "";
  // From the form's own page: the browser says so (the portal's host, where none is set).
  said.set("sec-fetch-site", "same-origin");
  if (!said.has("host")) {
    said.set("host", `${project}.localhost:3100`);
  }
  if (said.get("x-tuti-language-prefix")) {
    said.set(PAGE_LANGUAGE_HEADER, said.get("x-tuti-language") ?? "");
  }
  if (widgetToken) {
    said.set("authorization", `Widget ${widgetToken}`);
  }
  return createCaller(await requestContext(said))
    .posts.create({ project, board: value("boardSlug") ?? "", title: value("title") ?? "", content: value("content") || undefined, body: value("body") })
    .then(
      () => ({}),
      (error: Error) => ({ error: error.message }),
    );
}

/** The portal's form: `projectSlug`, `boardSlug`, `title` and the details in `formData`. */
export const createPost = (_prev: FormState, formData: FormData) => post(formData);

/** The widget's form, as the person the customer's site signed in (their widget token). */
export const widgetCreatePost = (projectSlug: string, token: string, _prev: FormState, formData: FormData) => {
  const withProject = new FormData();
  formData.forEach((value, name) => withProject.set(name, value));
  withProject.set("projectSlug", projectSlug);
  return post(withProject, token);
};
