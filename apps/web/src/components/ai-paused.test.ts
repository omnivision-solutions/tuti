import { creditFeatures } from "@tuti/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { AiPaused } from "./ai-paused";

const text = (emails: boolean, admin = true) =>
  renderToStaticMarkup(createElement(AiPaused, { projectSlug: "acme", stops: `${creditFeatures(emails)} are paused`, admin })).replaceAll("&#x27;", "'");

test("the strip names emails as held where they spend credits, and leaves them out where they don't", () => {
  expect(text(true)).toContain("AI features, translation and emails past the plan's allowance are paused.");
  expect(text(false)).toContain("AI features and translation are paused.");
  expect(text(false)).not.toContain("emails past");
});

test("owners and admins get Add credits to Billing; a member is told who can add them", () => {
  expect(text(false, true)).toContain('href="/app/acme/settings/billing"');
  expect(text(false, false)).not.toContain("settings/billing");
  expect(text(false, false)).toContain("An owner or admin can add credits.");
});
