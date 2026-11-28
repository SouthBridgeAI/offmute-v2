import { describe, it, expect } from "vitest";
import { newsSince } from "../src/commands/first-run.js";

// The first run of a new version tells you what changed. 0.2.0 changed what providers are
// asked to keep, so someone going straight from 0.1.x to 0.3.0 has to hear that too.
const versions = (last: string | null, version: string) =>
  newsSince(last, version).map(([v]) => v);

describe("newsSince", () => {
  it("tells someone who skipped a release what that release changed too, newest first", () => {
    expect(versions("0.1.1", "0.3.0")).toEqual(["0.3.0", "0.2.0"]);
  });

  it("shows only what's new since the version run before", () => {
    expect(versions("0.2.0", "0.3.0")).toEqual(["0.3.0"]);
  });

  it("never shows a later release's news, and shows only this one's on a first ever run", () => {
    expect(versions("0.1.0", "0.2.0")).toEqual(["0.2.0"]);
    expect(versions(null, "0.3.0")).toEqual(["0.3.0"]);
  });
});
