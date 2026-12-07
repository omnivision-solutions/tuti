import { type Product, prisma } from "@tuti/db";

import type { OperationName } from "./index";

/**
 * Which product each operation belongs to (docs/plan.md, "Products on and off for real"): while a project has it off,
 * the operation refuses (define.ts: authorize), however it's reached (the app, the API, MCP, the widget, Slack's "Send
 * to Tuti"). By its group, so a new group doesn't compile until it says; null for what belongs to no single product
 * (the project, its team and billing, the portal and widget as a whole, Tuti AI, Code changes) and for a product's
 * general settings (feedback.settings, support, officeHours, spam, workflows, changelogStyle), which the team can still
 * set before switching it on. What's in a product (its boards, tags, collections, notification emails) goes off with it.
 */
const BY_GROUP: Record<Group, Product | null> = {
  account: null,
  aiFirst: null,
  aiModels: null,
  apiKeys: null,
  apiReferences: "HELP_CENTER",
  appWidget: null,
  articles: "HELP_CENTER",
  askAi: null,
  assistant: null,
  autopilot: null,
  boards: "FEEDBACK",
  branding: null,
  changelog: "CHANGELOG",
  changelogComments: "CHANGELOG",
  changelogStyle: null,
  changelogSubscribers: "CHANGELOG",
  codeChangeActions: null,
  codeChanges: null,
  codeChangesTuning: null,
  collections: "HELP_CENTER",
  commandMenu: null,
  comments: "FEEDBACK",
  companies: null,
  conversations: "INBOX",
  credits: null,
  customize: null,
  devices: null,
  docs: "HELP_CENTER",
  docsHome: null,
  domain: null,
  duplicates: "FEEDBACK",
  emailPreferences: null,
  feedback: "FEEDBACK",
  github: null,
  githubConnect: null,
  githubRepositories: null,
  glossary: null,
  groups: null,
  home: null,
  images: null,
  imports: null,
  inbox: "INBOX",
  invitations: null,
  knowledge: null,
  languages: null,
  license: null,
  licenseCheckout: null,
  links: "FEEDBACK",
  live: "INBOX",
  navigation: null,
  notifications: null,
  officeHours: null,
  passwordResets: null,
  plan: null,
  planLicenses: null,
  portal: null,
  portalFiles: null,
  portalHandoff: null,
  portalReaders: null,
  posts: "FEEDBACK",
  project: null,
  projects: null,
  propertyFormats: null,
  readerDocs: "HELP_CENTER",
  readerLanguage: null,
  redirects: null,
  reports: null,
  roadmap: "FEEDBACK",
  sampleContent: null,
  screenshotSettings: null,
  screenshots: null,
  settings: null,
  signInLinks: null,
  site: null,
  slack: null,
  spam: null,
  sso: null,
  subscriptions: "FEEDBACK",
  support: null,
  tabs: "HELP_CENTER",
  tags: "FEEDBACK",
  team: null,
  uploads: null,
  usage: null,
  users: null,
  verify: null,
  votes: "FEEDBACK",
  webhooks: null,
  widget: null,
  widgetIdeas: "FEEDBACK",
  widgetMessages: "INBOX",
  widgetSession: null,
  workflows: null,
};

/**
 * Operations whose products aren't just their group's: another group's, none, or two, where the operation is all about
 * a second product's content (Insert article searches the help center; Link a post finds and links posts), so it
 * refuses while either is off.
 */
const BY_NAME: Partial<Record<OperationName, Product[]>> = {
  "changelog.findPosts": ["CHANGELOG", "FEEDBACK"],
  "conversations.articles": ["INBOX", "HELP_CENTER"],
  "conversations.linkPost": ["INBOX", "FEEDBACK"],
  "conversations.unlinkPost": ["INBOX", "FEEDBACK"],
  // "Ask a person" under an answer starts a conversation.
  "docs.escalate": ["INBOX"],
  "feedback.settings": [],
  "inbox.findPosts": ["INBOX", "FEEDBACK"],
  // The team's live stream: every project page listens to it, so it stays open with Inbox off (nothing reaches an off Inbox to signal).
  "live.inbox": [],
  "portalFiles.article": ["HELP_CENTER"],
  "portalFiles.entry": ["CHANGELOG"],
  "portalFiles.llmsFull": ["HELP_CENTER"],
  "portalFiles.operation": ["HELP_CENTER"],
  "portalFiles.post": ["FEEDBACK"],
  "portalFiles.rss": ["CHANGELOG"],
  "readerDocs.escalate": ["INBOX"],
  "widget.docs": ["HELP_CENTER"],
  "widget.whatsNew": ["CHANGELOG"],
};

type Group = OperationName extends infer N ? (N extends `${infer G}.${string}` ? G : never) : never;

/** The products an operation belongs to: it refuses while any of them is off. */
export function productsOf(name: string): Product[] {
  const group = BY_GROUP[name.slice(0, name.indexOf(".")) as Group];
  return BY_NAME[name as OperationName] ?? (group ? [group] : []);
}

/** Every product, for an operation's output. */
export const PRODUCTS = ["FEEDBACK", "INBOX", "HELP_CENTER", "CHANGELOG"] as const satisfies readonly Product[];

/** How each product reads to the team. */
export const PRODUCT_NAMES: Record<Product, string> = { FEEDBACK: "Feedback", INBOX: "Inbox", HELP_CENTER: "Help center", CHANGELOG: "Changelog" };

/** Reads under way, by project: checks at once (MCP checks every tool) share one. */
const reading = new Map<string, Promise<Product[]>>();

/** The products a project has switched off (none for a project that doesn't exist). */
export function productsOff(projectId: string): Promise<Product[]> {
  let read = reading.get(projectId);
  if (!read) {
    read = prisma.project
      .findUnique({ where: { id: projectId }, select: { productsOff: true } })
      .then((project) => project?.productsOff ?? [])
      .finally(() => reading.delete(projectId));
    reading.set(projectId, read);
  }
  return read;
}
