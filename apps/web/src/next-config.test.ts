import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import { afterEach, expect, test, vi } from "vitest";

import nextConfig from "../next.config";

afterEach(() => vi.unstubAllEnvs());

test("browsers get the pages' metadata in the head as sent, not streamed after the page (where it could be added twice)", () => {
  const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  expect(nextConfig(PHASE_PRODUCTION_SERVER).htmlLimitedBots?.test(chrome)).toBe(true);
});

test("a build checks the app's types, unless it's told they're checked elsewhere (CI's journeys)", () => {
  const skipped = (value: string | undefined) => {
    vi.stubEnv("TYPES_CHECKED_ELSEWHERE", value);
    return nextConfig(PHASE_PRODUCTION_BUILD).typescript?.ignoreBuildErrors;
  };
  expect({ unset: skipped(undefined), empty: skipped(""), false: skipped("false"), true: skipped("true") }).toEqual({ unset: false, empty: false, false: false, true: true });
});
