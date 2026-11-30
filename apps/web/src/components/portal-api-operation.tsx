import { ARTICLE_TITLE_ID, type Doc, MAX_CODE_TABS, toPlainText } from "@tuti/content";
import { RichText } from "@tuti/content/react";
import {
  type ApiAuth,
  type ApiOperation,
  type ApiParam,
  type ApiProperty,
  type ApiResponse,
  type ApiSchema,
  graphqlResponse,
  graphqlSignature,
  operationMarkdown,
  requestExamples,
  serverAddress,
  tryable,
  tryServers,
  wordBlocks,
} from "@tuti/shared/api-reference";
import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { Method } from "@/components/api-method";
import { ArticleActions } from "@/components/article-actions";
import { CodeCopyButtons } from "@/components/code-copy-buttons";
import { TryIt } from "@/components/portal-api-try";
import { DocsLayout, LockedMessage } from "@/components/portal-docs";
import { cn } from "@/lib/utils";
import { langOf, type SpecWords } from "@/lib/api-reference";
import { firstLine, markdownDoc } from "@/lib/api-reference-markdown";
import { docsTree, type DocsTree } from "@/lib/docs-tree";
import type { PortalDocsPage } from "@/lib/portal-docs-reads";
import type { ApiReferencePage } from "@/server/api-reference-queries";
import type { DocsContents } from "@/server/docs-queries";
import { pageTranslator, portalLanguage, portalLinks, teamLanguage } from "@/lib/portal-request";

/** The page's own words (the spec's text is the team's). */
type Translate = Awaited<ReturnType<typeof pageTranslator<"apiReference">>>["t"];

type Reference = Extract<ApiReferencePage, { kind: "reference" }>;

/** A spec's Markdown, through markdownDoc: never as markup. */
async function Markdown({ text, spec, className }: { text: string | undefined; spec: SpecWords; className?: string }) {
  if (!text?.trim()) {
    return null;
  }
  // The spec's words: in the address's language where translated, else the team's.
  return <RichText doc={await markdownDoc(text)} lang={langOf(spec, text)} className={cn("rich-text break-words", className)} />;
}

/**
 * The reference's part of the docs' tree, as the team set it to sit there: its page ("Overview"), then each group a
 * folder (the current operation's open), each group a heading over its operations, or the reference as one entry
 * that opens to them. The tab's other references (`references`, the tree's) are a link each. `current`: the
 * operation's slug, null on the reference's own page.
 */
async function ReferenceTree({ page, references, current }: { page: Reference; references: DocsTree["references"]; current: string | null }) {
  const at = await portalLinks();
  const { t } = await pageTranslator("apiReference");
  // The team's names: the team's language; the spec's words: the address's where translated (langOf).
  const team = await teamLanguage();
  const spec = page.words;
  const { reference, groups, operations } = page;
  const rest = "rounded-lg px-2.5 py-1.5 text-muted-foreground transition-colors hover:text-foreground";
  const byGroup = Map.groupBy(operations, (operation) => operation.group);
  const inGroup = (key: string) => (
    <ul className="flex flex-col gap-0.5">
      {(byGroup.get(key) ?? []).map((operation) => (
          <li key={operation.slug}>
            <Link
              href={at(`/docs/${reference.slug}/${operation.slug}`)}
              title={operation.title}
              aria-current={operation.slug === current ? "page" : undefined}
              className={cn(rest, "flex items-center justify-between gap-2 aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground")}
            >
              <span className={cn("min-w-0 break-words", operation.deprecated && "line-through")}>
                <span lang={langOf(spec, operation.title)}>{operation.title}</span>
                {/* The line through it isn't read out. */}
                {operation.deprecated && <span className="sr-only"> {t("deprecatedNote")}</span>}
              </span>
              <Method kind={operation.kind} short />
            </Link>
          </li>
        ))}
    </ul>
  );
  const open = operations.find((operation) => operation.slug === current)?.group;
  const folder = (key: string, name: string, lang: string | undefined, isOpen: boolean, inside: ReactNode) => (
    <details key={key} open={isOpen} className="group/collection">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden">
        <span lang={lang} className="min-w-0 break-words">
          {name}
        </span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open/collection:rotate-90" />
      </summary>
      <div className="my-1 ml-2.5">{inside}</div>
    </details>
  );
  const overview = (
    <Link
      key="overview"
      href={at(`/docs/${reference.slug}`)}
      aria-current={current === null ? "page" : undefined}
      className={cn(rest, "aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground")}
    >
      {t("overview")}
    </Link>
  );
  const headings = groups.map((group) => (
    <div key={group.key} role="group" aria-label={group.name} className="flex flex-col gap-0.5">
      <p lang={langOf(spec, group.name)} className="px-2.5 pt-2 pb-1 text-[0.8125rem] font-medium break-words">
        {group.name}
      </p>
      {inGroup(group.key)}
    </div>
  ));
  const own =
    reference.treeStyle === "FOLDERS"
      ? [overview, ...groups.map((group) => folder(group.key, group.name, langOf(spec, group.name), group.key === open, inGroup(group.key)))]
      : reference.treeStyle === "HEADINGS"
        ? [overview, ...headings]
        : folder(
            reference.slug,
            reference.name,
            team,
            true,
            <div className="flex flex-col gap-0.5">
              {overview}
              {headings}
            </div>,
          );
  // Itself in its place among them; last, should the tree not have it.
  const listed = references.some((other) => other.slug === reference.slug) ? references : [...references, reference];
  return listed.map((other) =>
    other.slug === reference.slug ? (
      <Fragment key={other.slug}>{own}</Fragment>
    ) : (
      <Link key={other.slug} href={at(`/docs/${other.slug}`)} title={other.name} lang={team} className={cn(rest, "font-medium break-words text-foreground")}>
        {other.name}
      </Link>
    ),
  );
}

/** How one of the spec's ways of signing a request reads. */
function authLabel(auth: ApiAuth, t: Translate): ReactNode {
  const code = (name: ReactNode) => <code className="font-mono text-[0.9em] text-foreground">{name}</code>;
  switch (auth.kind) {
    case "bearer":
      return t("bearer");
    case "basic":
      return t("basic");
    case "header":
      return t.rich("apiKeyHeader", { name: auth.name, code });
    case "query":
      return t.rich("apiKeyQuery", { name: auth.name, code });
    case "cookie":
      return t.rich("apiKeyCookie", { name: auth.name, code });
    case "oauth2":
      return "OAuth 2.0";
    case "openIdConnect":
      return "OpenID Connect";
  }
}

/**
 * How the operation is signed: any one of its ways, each the schemes it needs together, and "or none" when unsigned
 * is one of them. A way that needs a scheme the reference doesn't show (digest, mutual TLS) is left out whole: named
 * by the rest of its schemes, it would read as if they were enough. Nothing for an operation with no way left: it needs
 * none, or only ones that can't be described, and the shape doesn't say which, so the page never says "none needed".
 */
async function Signing({ operation, schemes }: { operation: ApiOperation; schemes: ApiAuth[] }) {
  const { t } = await pageTranslator("apiReference");
  const ways = operation.auth
    .filter((keys) => keys.length > 0)
    .map((keys) => keys.map((key) => schemes.find((scheme) => scheme.key === key)))
    .filter((way): way is ApiAuth[] => way.every((scheme) => scheme !== undefined));
  if (ways.length === 0) {
    return null;
  }
  return (
    <p className="text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{t("authorization")}</span>{" "}
      {ways.map((way, i) => (
        <Fragment key={i}>
          {i > 0 && ` ${t("or")} `}
          {way.map((scheme, j) => (
            <Fragment key={scheme.key}>
              {j > 0 && ` ${t("and")} `}
              {authLabel(scheme, t)}
            </Fragment>
          ))}
        </Fragment>
      ))}
      {operation.auth.some((keys) => keys.length === 0) && t("orNone")}
    </p>
  );
}

/** A value from the spec as it's written in JSON ("open", 1, null). */
const literal = (value: unknown) => JSON.stringify(value) ?? String(value);

/** What a schema spells out under it: an object's fields, an array's items' fields, or the shapes it's one of. */
function inside(schema: ApiSchema): { properties: ApiProperty[] } | { oneOf: ApiSchema[] } | null {
  for (let at: ApiSchema | undefined = schema; at; at = at.items) {
    if (at.properties?.length) {
      return { properties: at.properties };
    }
    if (at.oneOf?.length) {
      return { oneOf: at.oneOf };
    }
  }
  return null;
}

/** The values an array holds, when they're plain ones (no fields or shapes of their own): an array of arrays', the innermost. */
function plainItems(schema: ApiSchema): ApiSchema | null {
  let item = schema.items;
  while (item?.items) {
    item = item.items;
  }
  return item && !inside(item) ? item : null;
}

/** The values a schema may be. */
function Allowed({ label, values }: { label: string; values: unknown[] | undefined }) {
  return (
    values &&
    values.length > 0 && (
      <p className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
        {label}
        {values.map((value, i) => (
          <Value key={i}>{literal(value)}</Value>
        ))}
      </p>
    )
  );
}

/**
 * What a schema says about its own value, under its name and type: its description, default and allowed values, and
 * for an array of plain values what each item is held to. A field's, and a body's or response's own (one that's an
 * array of strings or a plain value has nothing else to show).
 */
async function Details({ schema, description, spec }: { schema: ApiSchema; description?: string; spec: SpecWords }) {
  const { t } = await pageTranslator("apiReference");
  const item = plainItems(schema);
  const limits = item && [item.format, item.nullable && t("nullable"), item.constraints].filter(Boolean).join(" · ");
  return (
    <>
      <Markdown text={description || schema.description} spec={spec} className="gap-2 text-[0.9375rem] text-muted-foreground" />
      {schema.default !== undefined && (
        <p className="text-[0.8125rem] text-muted-foreground">
          {t("defaultIs")} <Value>{literal(schema.default)}</Value>
        </p>
      )}
      <Allowed label={t("oneOf")} values={schema.enum} />
      {limits && <p className="text-[0.8125rem] text-muted-foreground">{t("eachItem", { limits })}</p>}
      <Markdown text={item?.description} spec={spec} className="gap-2 text-[0.9375rem] text-muted-foreground" />
      <Allowed label={t("eachItemOneOf")} values={item?.enum} />
    </>
  );
}

/** A schema's type in words, with its format and limits. */
const typeLine = (schema: ApiSchema, t: Translate) => [schema.type, schema.format, schema.nullable && t("nullable"), schema.constraints];

/** A body's or a response's schema: what it says of itself, then its fields. */
function Root({ schema, graphql, spec }: { schema: ApiSchema; graphql?: boolean; spec: SpecWords }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Details schema={schema} spec={spec} />
      <Fields schema={schema} graphql={graphql} spec={spec} />
    </div>
  );
}

/** A schema's fields, or its shapes each as a row. */
async function Fields({ schema, graphql, spec }: { schema: ApiSchema; graphql?: boolean; spec: SpecWords }) {
  const { t } = await pageTranslator("apiReference");
  const within = inside(schema);
  if (!within) {
    return null;
  }
  return (
    <ul className="flex flex-col">
      {"properties" in within
        ? within.properties.map((property) => <Field key={property.name} name={property.name} required={property.required} schema={property} graphql={graphql} spec={spec} />)
        : within.oneOf.map((option, i) => <Field key={i} name={t("option", { number: i + 1 })} schema={option} graphql={graphql} spec={spec} />)}
    </ul>
  );
}

/**
 * A parameter or a field: its name, type, limits and whether it's required, its description, default and
 * allowed values, and what's in it behind "Show properties" (as deep as the spec was read: two levels).
 * A named type is only named: types have no pages yet. GraphQL's types have fields, not properties.
 */
async function Field({
  name,
  required = false,
  description,
  schema,
  graphql,
  spec,
}: {
  name: string;
  required?: boolean;
  description?: string;
  schema: ApiSchema;
  graphql?: boolean;
  spec: SpecWords;
}) {
  const { t } = await pageTranslator("apiReference");
  const within = inside(schema);
  const count = within ? ("properties" in within ? within.properties.length : within.oneOf.length) : 0;
  const what = within && ("properties" in within ? (graphql ? "Fields" : "Properties") : "Options");
  return (
    <li className="flex flex-col gap-1.5 border-t border-divider py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <code className={cn("font-mono text-sm font-medium break-all", schema.deprecated && "line-through")}>{name}</code>
        <span className="text-[0.8125rem] break-words text-muted-foreground">
          {typeLine(schema, t).filter(Boolean).join(" · ")}
        </span>
        {required && <span className="text-xs font-medium text-muted-foreground">{t("required")}</span>}
        {schema.deprecated && <span className="text-xs font-medium text-muted-foreground">{t("deprecated")}</span>}
      </div>
      <Details schema={schema} description={description} spec={spec} />
      {what && (
        // Its own toggle only ([open]>summary>): a named group would follow any open field it's in.
        <details>
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-sm font-medium text-primary hover:underline [&::-webkit-details-marker]:hidden">
            <span className="[[open]>summary>&]:hidden">{t(`show${what}`, { count })}</span>
            <span className="hidden [[open]>summary>&]:inline">{t(`hide${what}`, { count })}</span>
            <ChevronRightIcon aria-hidden className="size-3.5 transition-transform [[open]>summary>&]:rotate-90" />
          </summary>
          <div className="mt-2 ml-1 border-l border-divider pl-4">
            <Fields schema={schema} graphql={graphql} spec={spec} />
          </div>
        </details>
      )}
    </li>
  );
}

function Value({ children }: { children: ReactNode }) {
  return <code className="rounded-sm bg-secondary px-1.5 py-px font-mono text-xs break-all text-foreground">{children}</code>;
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      <h2 className="font-sans text-lg font-[650] tracking-[-0.01em]">{title}</h2>
      {note && <p className="mt-1 mb-2 text-[0.8125rem] text-muted-foreground">{note}</p>}
      {children}
    </section>
  );
}

/** Where parameters go, in the order they're listed, and what each kind is called. */
const PLACES: [ApiParam["in"], "pathParameters" | "queryParameters" | "headers" | "cookies" | "arguments"][] = [
  ["path", "pathParameters"],
  ["query", "queryParameters"],
  ["header", "headers"],
  ["cookie", "cookies"],
  ["argument", "arguments"],
];

/** A status's dot: the Completed status's green for success, orange for the caller's mistakes, red for the server's. */
const statusColour = (status: string) =>
  status.startsWith("2") ? "bg-status-completed" : status.startsWith("4") ? "bg-status-in-progress" : status.startsWith("5") ? "bg-destructive" : "bg-muted-foreground";

/** Code blocks as RichText shows an article's (tabs without scripts, and CodeCopyButtons' Copy): `tabs`, or one labelled block. */
function codeDoc(tabs: { name: string; code: string }[]): Doc {
  const blocks = tabs.map(({ name, code }) => ({ type: "codeBlock", attrs: { filename: name }, content: code ? [{ type: "text", text: code }] : [] }));
  return { type: "doc", content: blocks.length > 1 ? [{ type: "codeTabs", content: blocks }] : blocks };
}

/**
 * A response's example as it's sent: JSON under a JSON content type (a string in its quotes), else text as it is.
 * JSON is application/json and the "+json" types: lines of JSON (application/x-ndjson, jsonl) are text, a line each.
 */
const exampleText = (example: unknown, contentType: string | null) =>
  typeof example === "string" && !/^application\/json\s*(;|$)|\+json\s*(;|$)/i.test(contentType ?? "") ? example : JSON.stringify(example, null, 2);

/**
 * Beside the page: the request as cURL, JavaScript and Python, and each response's example by status. GraphQL's: the
 * query first among them, its variables, and what it answers under `data`.
 */
async function Examples({ page, operation }: { page: Reference; operation: ApiOperation }) {
  const { t } = await pageTranslator("apiReference");
  const request = requestExamples(page.doc, operation, { base: page.reference.baseUrl ?? undefined });
  const requests = [
    ...(operation.query ? [{ name: t("query"), code: operation.query.text }] : []),
    { name: "cURL", code: request.curl },
    { name: "JavaScript", code: request.javascript },
    { name: "Python", code: request.python },
  ];
  const responses = operation.query
    ? [{ name: t("response"), code: JSON.stringify(graphqlResponse(operation), null, 2) }]
    : operation.responses
        .filter((response) => response.example !== undefined)
        // ponytail: the tabs' styles show eight (MAX_CODE_TABS); a ninth status's example is in no tab, its fields still under Responses.
        .slice(0, MAX_CODE_TABS)
        .map((response) => ({ name: response.status, code: exampleText(response.example, response.contentType) }));
  const variables = operation.query && Object.keys(operation.query.variables).length > 0 ? JSON.stringify(operation.query.variables, null, 2) : null;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4">
        <section aria-label={t("requestExample")}>
          <RichText doc={codeDoc(requests)} className="rich-text article-text" />
        </section>
        {variables && (
          <section aria-label={t("variables")}>
            <RichText doc={codeDoc([{ name: t("variables"), code: variables }])} className="rich-text article-text" />
          </section>
        )}
        {responses.length > 0 && (
          <section aria-label={t("responseExample")}>
            <RichText doc={codeDoc(responses)} className="rich-text article-text" />
          </section>
        )}
      </div>
      <CodeCopyButtons />
    </>
  );
}

/**
 * A response: its status and description, opening to its schema when it has one. The description is Markdown. A row
 * that opens has it as words alone in its summary (a link inside a control that toggles couldn't be followed by
 * itself), and whole, links and all, once it's open, when it has a link.
 */
async function ResponseRow({ response, spec }: { response: ApiResponse; spec: SpecWords }) {
  const { t } = await pageTranslator("apiReference");
  const description = response.description.trim() ? await markdownDoc(response.description) : null;
  const lang = langOf(spec, response.description);
  const text = "gap-2 text-[0.9375rem]";
  const status = (
    <>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", statusColour(response.status))} />
      <code className="font-mono text-sm font-semibold">{response.status}</code>
    </>
  );
  return (
    <li className="border-t border-divider">
      {response.schema ? (
        <details className="group/response">
          <summary className="flex cursor-pointer list-none items-center gap-2.5 py-3 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open/response:rotate-90" />
            {status}
            {description && (
              <span lang={lang} className="min-w-0 text-[0.9375rem] break-words">
                {toPlainText(description)}
              </span>
            )}
          </summary>
          <div className="flex flex-col gap-2 pb-3 pl-6.5">
            {description && JSON.stringify(description).includes('"type":"link"') && <RichText doc={description} lang={lang} className={cn("rich-text break-words", text)} />}
            <p className="text-[0.8125rem] text-muted-foreground">{[response.contentType, ...typeLine(response.schema, t)].filter(Boolean).join(" · ")}</p>
            <Root schema={response.schema} spec={spec} />
          </div>
        </details>
      ) : (
        <div className="flex items-baseline gap-2.5 py-3 pl-6.5">
          {status}
          {description && <RichText doc={description} lang={lang} className={cn("rich-text min-w-0 break-words", text)} />}
        </div>
      )}
    </li>
  );
}

/** The path with each parameter marked. */
function Path({ path }: { path: string }) {
  return (
    <code className="min-w-0 font-mono text-sm font-medium break-all">
      {path.split(/(\{[^{}]+\})/).map((part, i) =>
        i % 2 ? (
          <span key={i} className="rounded-sm bg-secondary px-1 py-px">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </code>
  );
}

/** The reference's tab's tree: its collections (in no tab: the first tab's, or all of the docs without tabs); never another tab's. */
function tabTree(docs: DocsContents, page: Reference) {
  const tab = page.tab ?? docs.home;
  return tab === null || docs.tabs.some((t) => t.slug === tab) ? docsTree(docs, tab, null) : { collections: [], uncollected: [], references: [] };
}

/**
 * An operation's page (/docs/<reference>/<operation>): the tab's tree with the reference's operations,
 * what the operation is and takes and answers, and beside it (under it below desktop width) its
 * examples. GraphQL's: its arguments and the type it returns, and beside them the query, its variables and an answer.
 */
export async function ApiOperationPage({ docs, site, page, operation }: { docs: DocsContents; site: { address: string }; page: Reference; operation: ApiOperation }) {
  const at = await portalLinks();
  // Its Markdown at the page's own address (/de/docs/…/<operation>.md, in the words it shows), as an article's is.
  const { prefix } = await portalLanguage();
  const { t } = await pageTranslator("apiReference");
  const team = await teamLanguage();
  const tree = tabTree(docs, page);
  const group = page.groups.find((g) => g.key === operation.group);
  const openapi = page.doc.format === "openapi";
  /** GraphQL: the type the field returns. */
  const returned = operation.responses[0]?.schema;
  // Copy page and its menu, as an article's (Customize → Content actions): its Markdown, and its .md for AI tools.
  const actions = (
    <ArticleActions
      markdown={operationMarkdown(page.doc, operation, { base: page.reference.baseUrl ?? undefined })}
      markdownUrl={`${site.address}${prefix}/docs/${page.reference.slug}/${operation.slug}.md`}
    />
  );
  return (
    <DocsLayout tree={tree} current={null} wide extra={<ReferenceTree page={page} references={tree.references} current={operation.slug} />}>
      <div className="grid min-w-0 gap-8 xl:grid-cols-[minmax(0,1fr)_26rem] xl:items-start 2xl:grid-cols-[minmax(0,1fr)_minmax(26rem,0.75fr)]">
        <article className="flex min-w-0 flex-col gap-8" aria-labelledby={ARTICLE_TITLE_ID}>
          <div className="flex flex-col gap-3">
            {/* The way up, and the page's actions at the row's end on wide screens, under the title on phones (as an article's). */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <Link href={at(`/docs/${page.reference.slug}`)} lang={team} className="truncate hover:text-foreground">
                  {page.reference.name}
                </Link>
                {group && (
                  <>
                    <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                    <span lang={langOf(page.words, group.name)} className="truncate font-medium text-foreground">
                      {group.name}
                    </span>
                  </>
                )}
              </p>
              <div className="max-sm:hidden">{actions}</div>
            </div>
            <h1 id={ARTICLE_TITLE_ID} lang={langOf(page.words, operation.title)} className="font-heading text-[1.75rem] leading-[1.15] font-[650] tracking-[-0.025em] break-words sm:text-[2.25rem]">
              {operation.title}
            </h1>
            <div className="w-fit sm:hidden">{actions}</div>
            {operation.deprecated && <span className="w-fit rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">{t("deprecatedBadge")}</span>}
            <Markdown text={operation.description} spec={page.words} className="article-text gap-4 text-foreground" />
            <div className="mt-1 flex items-center gap-3 rounded-xl bg-card px-4 py-3 shadow-card ring-1 ring-card-edge">
              <Method kind={operation.kind} />
              <Path path={openapi ? operation.path : graphqlSignature(operation)} />
              {/* Only while the team lets readers try requests (Settings' Try it; the proxy refuses them too), and where there's
                  somewhere to send it: never servers without a host and no base address, nor a subscription. */}
              {page.reference.tryIt && tryable(page.doc, operation, page.reference.baseUrl) && (
                <TryIt
                  // One per operation. Next.js already mounts each operation's page afresh (it keys a page by its route's
                  // params); this keeps a console's fields, answer and request on its way to its own operation should that change.
                  key={`${page.reference.slug}/${operation.slug}`}
                  reference={page.reference.slug}
                  operationSlug={operation.slug}
                  // What the console reads, not the whole spec: its servers, its ways of signing, this operation.
                  doc={{ ...page.doc, groups: [], operations: [], types: [], warnings: [], description: "" }}
                  operation={{ ...operation, responses: [], description: "" }}
                  base={page.reference.baseUrl}
                />
              )}
            </div>
            {openapi && <Signing operation={operation} schemes={page.doc.auth} />}
            {/* Only where its queries and mutations can be tried: elsewhere nothing is, and the note would single it out. */}
            {operation.kind === "subscription" && page.reference.tryIt && tryServers(page.doc, operation, page.reference.baseUrl).length > 0 && <p className="text-[0.8125rem] text-muted-foreground">{t("subscription")}</p>}
          </div>
          {PLACES.map(([place, title]) => {
            const params = operation.params.filter((param) => param.in === place);
            return (
              params.length > 0 && (
                <Section key={place} title={t(title)}>
                  <ul className="mt-2 flex flex-col">
                    {params.map((param) => (
                      <Field key={param.name} name={param.name} required={param.required} description={param.description} schema={param.schema} graphql={!openapi} spec={page.words} />
                    ))}
                  </ul>
                </Section>
              )
            );
          })}
          {operation.body && (
            <Section title={t("body")} note={[operation.body.contentType, ...typeLine(operation.body.schema, t), operation.body.required && t("required")].filter(Boolean).join(" · ")}>
              <Root schema={operation.body.schema} spec={page.words} />
            </Section>
          )}
          {!openapi && returned && (
            <Section title={t("returns")}>
              <div className="mt-2 flex flex-col gap-1.5">
                <code className="font-mono text-sm font-medium break-all">{returned.type}</code>
                <Root schema={returned} graphql spec={page.words} />
              </div>
            </Section>
          )}
          {openapi && operation.responses.length > 0 && (
            <Section title={t("responses")}>
              <ul className="mt-2 flex flex-col">
                {operation.responses.map((response) => (
                  <ResponseRow key={response.status} response={response} spec={page.words} />
                ))}
              </ul>
            </Section>
          )}
        </article>
        <div className="flex min-w-0 flex-col xl:sticky xl:top-[calc(var(--portal-header-height,0px)+1.5rem)] xl:max-h-[calc(100dvh-var(--portal-header-height,0px)-3rem)] xl:overflow-y-auto">
          <Examples page={page} operation={operation} />
        </div>
      </div>
    </DocsLayout>
  );
}

/**
 * An operation (`title`), or without one the reference itself, in a tab this reader may not read but sees with a lock:
 * its title, and what to do, as a locked article's page.
 */
export async function LockedOperation({ page, title }: { page: Extract<ApiReferencePage, { kind: "locked" }>; title?: string }) {
  const { t } = await pageTranslator("apiReference");
  const team = await teamLanguage();
  return (
    <DocsLayout tree={null} current={null}>
      <article className="flex flex-col gap-6" aria-labelledby={ARTICLE_TITLE_ID}>
        <div className="flex flex-col gap-3">
          {title === undefined ? (
            <p className="text-sm text-muted-foreground">{t("apiReference")}</p>
          ) : (
            <p lang={team} className="text-sm text-muted-foreground">
              {page.reference.name}
            </p>
          )}
          <h1
            id={ARTICLE_TITLE_ID}
            lang={title === undefined ? team : langOf(page.words, title)}
            className="font-heading text-[1.75rem] leading-[1.15] font-[650] tracking-[-0.025em] break-words sm:text-[2.25rem]"
          >
            {title ?? page.reference.name}
          </h1>
        </div>
        <LockedMessage signedIn={page.signedIn} />
      </article>
    </DocsLayout>
  );
}

/** How many operations a group's card names before "+ N more". */
const CARD_OPERATIONS = 3;

/** One of the overview's two boxes: a small label over a list. */
function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3 rounded-xl bg-card p-5 shadow-card ring-1 ring-card-edge">
      <h2 className="font-sans text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h2>
      <ul className="flex flex-col gap-4">{children}</ul>
    </section>
  );
}

/**
 * A reference's own page (/docs/<reference>, or a tab's address when it holds the reference alone): its name, version
 * and description, where requests go, how they're signed, and a card per group in the team's order with a few of its
 * operations. Only what's on the help center: the groups and operations `onHelpCenter` gives, and the ways of signing
 * they use.
 */
export async function ApiReferenceOverview({ docs, page }: { docs: DocsContents; page: Reference }) {
  const at = await portalLinks();
  const { t } = await pageTranslator("apiReference");
  const team = await teamLanguage();
  const tree = tabTree(docs, page);
  const { doc, reference, groups, operations, words: spec } = page;
  const openapi = doc.format === "openapi";
  const byGroup = Map.groupBy(operations, (operation) => operation.group);
  const used = new Set(operations.flatMap((operation) => operation.auth.flat()));
  const schemes = doc.auth.filter((scheme) => used.has(scheme.key));
  // The spec's servers and the shown operations' own, each address once; with none for the whole spec, the base or the
  // examples' placeholder (`undefined`) too where an operation goes without one of its own.
  const listed = [...new Map([...doc.servers, ...operations.flatMap((operation) => operation.servers ?? [])].map((server) => [server.url, server])).values()];
  const servers = [...listed, ...(doc.servers.length === 0 && operations.some((operation) => !operation.servers?.length) ? [undefined] : [])];
  const descriptions = new Map(await Promise.all(groups.map(async (group) => [group.key, await firstLine(group.description)] as const)));
  return (
    <DocsLayout tree={tree} current={null} wide extra={<ReferenceTree page={page} references={tree.references} current={null} />}>
      <article className="flex min-w-0 flex-col gap-8" aria-labelledby={ARTICLE_TITLE_ID}>
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {t("apiReference")}
            <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              {[doc.version && t("version", { version: doc.version }), openapi ? "OpenAPI" : "GraphQL"].filter(Boolean).join(" · ")}
            </span>
          </p>
          <h1 id={ARTICLE_TITLE_ID} lang={team} className="font-heading text-[1.75rem] leading-[1.15] font-[650] tracking-[-0.025em] break-words sm:text-[2.25rem]">
            {reference.name}
          </h1>
          {/* An article's measure, as the page widens on big screens. */}
          <Markdown text={doc.description} spec={spec} className="article-text max-w-[46rem] gap-4 text-muted-foreground" />
        </div>
        <div className={cn("grid gap-4", schemes.length > 0 && "lg:grid-cols-2")}>
          <Box title={t("whereRequestsGo")}>
            {servers.map((server, i) => {
              const address = serverAddress(server, reference.baseUrl ?? undefined);
              return (
                <li key={i} className="flex min-w-0 flex-col gap-1.5">
                  <code className="font-mono text-sm break-all">{address.url}</code>
                  <Markdown text={server?.description} spec={spec} className="gap-2 text-sm text-muted-foreground" />
                  {Object.entries(server?.variables ?? {}).map(([name, variable]) => (
                    <div key={name} className="flex flex-col gap-1 text-[0.8125rem] text-muted-foreground">
                      <p className="flex flex-wrap items-center gap-1.5">
                        <Value>{`{${name}}`}</Value>
                        {t("serverDefault")} <Value>{variable.default}</Value>
                      </p>
                      <Allowed label={t("oneOf")} values={variable.enum} />
                      <Markdown text={variable.description} spec={spec} className="gap-2" />
                    </div>
                  ))}
                  {address.placeholder && <p className="text-[0.8125rem] text-muted-foreground">{t("placeholder")}</p>}
                </li>
              );
            })}
          </Box>
          {schemes.length > 0 && (
            <Box title={t("howSigned")}>
              {schemes.map((scheme) => (
                <li key={scheme.key} className="flex min-w-0 flex-col gap-1.5">
                  <p className="text-sm text-foreground">
                    {scheme.kind !== "header" && scheme.kind !== "query" && scheme.kind !== "cookie"
                      ? t.rich("inHeader", { what: String(authLabel(scheme, t)), name: scheme.name, code: (name) => <code className="font-mono text-[0.9em]">{name}</code> })
                      : authLabel(scheme, t)}
                  </p>
                  <Markdown text={scheme.description} spec={spec} className="gap-2 text-sm text-muted-foreground" />
                </li>
              ))}
            </Box>
          )}
        </div>
        <section aria-labelledby="reference-groups" className="flex flex-col gap-4">
          <h2 id="reference-groups" className="font-sans text-lg font-[650] tracking-[-0.01em]">
            {openapi ? t("endpoints") : t("operations")}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {groups.map((group) => {
              const inGroup = byGroup.get(group.key) ?? [];
              const more = inGroup.length - CARD_OPERATIONS;
              return (
                <li key={group.key} className="flex min-w-0 flex-col gap-1 rounded-xl bg-card p-5 shadow-card ring-1 ring-card-edge">
                  <h3 lang={langOf(spec, group.name)} className="font-sans text-[1.0625rem] font-semibold break-words">
                    {group.name}
                  </h3>
                  {descriptions.get(group.key) && <p lang={langOf(spec, wordBlocks(group.description).find((block) => block.words)?.text)} className="line-clamp-2 text-[0.9375rem] break-words text-muted-foreground">{descriptions.get(group.key)}</p>}
                  <ul className="mt-2 flex flex-col gap-1">
                    {inGroup.slice(0, CARD_OPERATIONS).map((operation) => (
                      <li key={operation.slug}>
                        <Link href={at(`/docs/${reference.slug}/${operation.slug}`)} className="flex min-w-0 items-baseline gap-2 text-[0.9375rem] hover:underline">
                          {openapi && <Method kind={operation.kind} />}
                          <span className={cn("min-w-0 break-words", operation.deprecated && "line-through")}>
                            <span lang={langOf(spec, operation.title)}>{operation.title}</span>
                            {operation.deprecated && <span className="sr-only"> {t("deprecatedNote")}</span>}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {more > 0 && <p className="mt-1 text-sm text-muted-foreground">{t("more", { count: more })}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      </article>
    </DocsLayout>
  );
}

/** A reference's page for this reader (docs.portalPage's): its overview, or its name with a lock. */
export async function ApiReferenceLanding({ page, view }: { page: PortalDocsPage; view: { reference: ApiReferencePage } }) {
  return view.reference.kind === "locked" ? <LockedOperation page={view.reference} /> : <ApiReferenceOverview docs={page.docs} page={view.reference} />;
}

/** A reference's search listing and link card (shellPageMetadata: the caller adds its path): its name; one for some readers only, or locked for this one, isn't for search engines. */
export async function referenceListing(page: ApiReferencePage) {
  return page.kind === "locked"
    ? { title: page.reference.name, noindex: true }
    : { title: page.reference.name, description: await firstLine(page.doc.description), noindex: page.restricted };
}
