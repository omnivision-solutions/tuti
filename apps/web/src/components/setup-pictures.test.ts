import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { SetupPicture } from "./setup-pictures";

const picture = (step: string, can: { answers: boolean; autopilot: boolean }) => renderToStaticMarkup(createElement(SetupPicture, { step, projectName: "Acme", can }));

test("Get set up's pictures show the AI's part only where the server and the plan can do it", () => {
  expect(picture("support", { answers: true, autopilot: false })).toContain("AI answered");
  expect(picture("support", { answers: false, autopilot: true })).not.toContain("AI answered");
  expect(picture("github", { answers: true, autopilot: true })).toContain("Autopilot");
  // Without Autopilot, the merged pull request and its post, nothing promised.
  const plain = picture("github", { answers: true, autopilot: false });
  expect(plain).not.toContain("Autopilot");
  expect(plain).not.toContain("drafted");
  expect(plain).toContain("Sync with my calendar");
});
