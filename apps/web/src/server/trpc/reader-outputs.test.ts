import { expect, test, vi } from "vitest";
import { z } from "zod";

// Loading the operations loads the app's auth, which reads its addresses: placeholders (unit tests have none).
vi.hoisted(() => {
  process.env.APP_URL = "http://tuti.localhost:3100";
  process.env.PORTAL_URL_TEMPLATE = "http://{project}.localhost:3100";
  process.env.BETTER_AUTH_SECRET = "test-secret-at-least-32-characters-long";
});

import { allOperations } from "../operations";

/**
 * What someone outside the team is sent says what it is (docs/plan.md, "After one way in", H1). Tests fail an operation
 * whose result has a field its `output` doesn't declare (`checked` in operations/define.ts), but a field declared
 * `z.unknown()` passes whatever is in it, so for the operations a reader, a visitor or a key may call, none is.
 */

/** Whoever isn't on the team may call these. */
const OUTSIDE_THE_TEAM = new Set(["reader", "portal", "messages", "anyone", "public"]);

/** The paths in `schema` that take anything: `unknown`, `any`, `custom` and a transform's result (`posts[].author`, `byId{}`). */
function takesAnything(schema: z.core.$ZodType, path = "", above = new Set<z.core.$ZodType>()): string[] {
  // Only a schema inside itself (`z.lazy`) stops the walk: one used at two paths is reported at both. Inside itself
  // through a record and no object, it's any keys to any depth (`z.json()`): that takes anything too. A tree whose
  // nodes have named fields doesn't, in a record or not.
  if (above.has(schema)) {
    const between = [...above].slice([...above].indexOf(schema)).map((one) => (one as z.core.$ZodTypes)._zod.def.type);
    return between.includes("record") && !between.includes("object") ? [path] : [];
  }
  const def = (schema as z.core.$ZodTypes)._zod.def;
  const into = (inner: z.core.$ZodType, at = path) => takesAnything(inner, at, new Set(above).add(schema));
  switch (def.type) {
    case "unknown":
    case "any":
    case "custom":
    // A transform's result is whatever its function returns: nothing says what.
    case "transform":
      return [path];
    case "object":
      return [...Object.entries(def.shape).flatMap(([key, value]) => into(value, path ? `${path}.${key}` : key)), ...(def.catchall ? into(def.catchall, `${path}{}`) : [])];
    case "array":
      return into(def.element, `${path}[]`);
    case "tuple":
      return [...def.items.flatMap((item, index) => into(item, `${path}[${index}]`)), ...(def.rest ? into(def.rest, `${path}[]`) : [])];
    case "record":
    case "map":
      return into(def.valueType, `${path}{}`);
    case "set":
      return into(def.valueType, `${path}[]`);
    case "union":
      return def.options.flatMap((option) => into(option));
    case "intersection":
      return [...into(def.left), ...into(def.right)];
    case "pipe":
      return into(def.out);
    case "lazy":
      return into(def.getter());
    case "promise":
    case "optional":
    case "nullable":
    case "nonoptional":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "success":
      return into(def.innerType);
    default:
      return [];
  }
}

/** The editor's JSON document (a post's, an article's, an entry's `content`): its shape is the editor's (@tuti/content), not written again here. */
const EDITOR_DOCUMENTS = [
  "articles.get: changes.content{}",
  "articles.get: content{}",
  "articles.list: articles[].changes.content{}",
  "articles.list: articles[].content{}",
  "changelog.get: content{}",
  "changelog.list: entries[].content{}",
  "changelogComments.create: content{}",
  "changelogComments.list: comments[].content{}",
  "changelogComments.update: content{}",
  "comments.create: content{}",
  "comments.list: comments[].content{}",
  "docs.portalPage: view.article.doc{}",
  "posts.get: content{}",
];

/**
 * Values from a team's own API spec, as uploaded (an example, a default, an enum's values; GraphQL's variables, made from
 * them): any JSON, so an object in one is any keys. Everything around them that Tuti makes from the spec is typed.
 */
const SPEC_VALUES = ["apiReferences.tryTarget", "docs.portalOperation"].flatMap((name) =>
  [
    "body.example{}",
    "body.schema.default{}",
    "body.schema.enum[]{}",
    "params[].example{}",
    "params[].schema.default{}",
    "params[].schema.enum[]{}",
    "query.variables{}{}",
    "responses[].example{}",
    "responses[].schema.default{}",
    "responses[].schema.enum[]{}",
  ].map((path) => `${name}: operation.${path}`),
);

/** Reads that came across as their pages' shapes, not typed yet (H2): this only shrinks, a PR per area. */
const NOT_TYPED_YET = [
  "account.portal: boards",
  "account.portal: changelog",
  "account.portal: name",
  "account.portal: posts",
  "account.portal: preferences",
  "account.portal: sso",
  "account.portal: user",
  "account.portal: votes",
  "account.portal: whyNot",
  "changelog.portalEntry: commenter",
  "changelog.portalEntry: comments",
  "changelog.portalEntry: entry",
  "changelog.portalEntry: listing",
  "changelog.portalEntry: media",
  "changelog.portalEntry: project",
  "changelog.portalEntry: you",
  "changelog.portalList: announced",
  "changelog.portalList: dates",
  "changelog.portalList: entries",
  "changelog.portalList: media",
  "changelog.portalList: project",
  "changelog.portalList: signedIn",
  "changelog.portalMenu: entries",
  "feedback.portalBoard: board",
  "feedback.portalBoard: boards",
  "feedback.portalBoard: counts",
  "feedback.portalBoard: more",
  "feedback.portalBoard: moved",
  "feedback.portalBoard: posts",
  "feedback.portalBoard: project",
  "feedback.portalBoard: reach",
  "feedback.portalBoard: shipped",
  "feedback.portalBoard: tab",
  "feedback.portalBoard: uploads",
  "feedback.portalBoard: voter",
  "feedback.portalBoard: you",
  "feedback.portalOverview: boards",
  "feedback.portalOverview: project",
  "feedback.portalOverview: reach",
  "feedback.portalOverview: results",
  "feedback.portalOverview: shipped",
  "feedback.portalOverview: tops",
  "feedback.portalOverview: voter",
  "feedback.portalOverview: you",
  "feedback.portalPost: address",
  "feedback.portalPost: comments",
  "feedback.portalPost: events",
  "feedback.portalPost: media",
  "feedback.portalPost: merged",
  "feedback.portalPost: post",
  "feedback.portalPost: shippedIn",
  "feedback.portalPost: similar",
  "feedback.portalPost: standing",
  "feedback.portalPost: teamBoard",
  "feedback.portalPost: uploads",
  "feedback.portalPost: voter",
  "feedback.portalPost: voters",
  "feedback.portalPost: you",
  "portal.frame: address",
  "portal.frame: boards",
  "portal.frame: brand",
  "portal.frame: languages",
  "portal.frame: name",
  "portal.frame: newChangelog",
  "portal.frame: onSite",
  "portal.frame: ownOrigin",
  "portal.frame: public",
  "portal.frame: readable",
  "portal.frame: widgetOnPortal",
  "portal.frame: you",
  "portal.shell: brand",
  "roadmap.portal: board",
  "roadmap.portal: boards",
  "roadmap.portal: columns",
  "roadmap.portal: counts",
  "roadmap.portal: shipped",
  "roadmap.portal: signedIn",
  "roadmap.portal: voted",
  "roadmap.portal: voter",
  "widget.docs: view",
  "widget.frame: aiFirst",
  "widget.frame: assistant",
  "widget.frame: board",
  "widget.frame: docs",
  "widget.frame: messages",
  "widget.frame: name",
  "widget.frame: settings",
  "widget.frame: signedIn",
  "widget.frame: team",
  "widget.frame: uploads",
  "widget.home: latest",
  "widget.home: portalReader",
  "widget.home: seen",
  "widget.home: suggested",
  "widget.whatsNew: announcedAt",
  "widget.whatsNew: entries",
  "widget.whatsNew: media",
  "widget.whatsNew: seen",
  "widget.whatsNew: signedIn",
];

test("no field of what a reader, a visitor or a key is sent takes anything", () => {
  const found = allOperations
    .filter((operation) => OUTSIDE_THE_TEAM.has(operation.access))
    .flatMap((operation) => [...new Set(takesAnything(operation.output))].map((path) => `${operation.name}: ${path}`));
  // Both ways: a new one fails, and so does one listed that's typed by now.
  expect(found.sort()).toEqual([...EDITOR_DOCUMENTS, ...SPEC_VALUES, ...NOT_TYPED_YET].sort());
});

test("a field that takes anything is found wherever it sits, each time its schema is used", () => {
  const doc = z.record(z.string(), z.unknown());
  type Tree = { children: Tree[]; note: unknown };
  const tree: z.ZodType<Tree> = z.object({ children: z.array(z.lazy(() => tree)), note: z.unknown() });
  type Named = { name: string; children: Record<string, Named> };
  const named: z.ZodType<Named> = z.object({ name: z.string(), children: z.record(z.string(), z.lazy(() => named)) });
  const schema = z.object({
    title: z.string(),
    author: z.unknown(),
    posts: z.array(z.object({ id: z.string(), tags: z.any().optional() })),
    byId: z.record(z.string(), z.object({ body: z.custom<object>().nullable() })),
    either: z.union([z.object({ a: z.number() }), z.object({ b: z.unknown() })]),
    content: doc,
    summary: doc.describe("The same schema again"),
    tree,
    turned: z.object({ inside: z.unknown() }).transform((value) => value),
    data: z.json(),
    named,
  });
  expect(takesAnything(schema)).toEqual(["author", "posts[].tags", "byId{}.body", "either.b", "content{}", "summary{}", "tree.note", "turned", "data{}"]);
});
