import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandInputs, outputClashes } from "../src/commands/inputs.js";

// What `offmute-v2 <paths...>` transcribes: a mistake here either pays for files nobody
// asked about, skips a recording, or transcribes one twice.
let dir = "";
const touch = (...parts: string[]) => writeFileSync(join(dir, ...parts), "x");

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "offmute-inputs-"));
  mkdirSync(join(dir, "calls"));
  mkdirSync(join(dir, "calls", "older"));
  mkdirSync(join(dir, "empty"));
  for (const name of ["meeting 10.mp4", "meeting 2.mp4", "Standup.M4A"])
    touch("calls", name);
  touch("calls", "notes.txt");
  touch("calls", ".hidden.mp4");
  touch("calls", "older", "january.mp4");
  touch("empty", "readme.md");
  touch("voice.mka");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("expandInputs", () => {
  it("takes a folder's audio and video, sorted as people number them, and nothing else", () => {
    const { files } = expandInputs([join(dir, "calls")]);
    expect(files).toEqual([
      join(dir, "calls", "meeting 2.mp4"),
      join(dir, "calls", "meeting 10.mp4"),
      join(dir, "calls", "Standup.M4A"),
    ]);
  });

  it("transcribes a file it's named whatever its extension", () => {
    expect(expandInputs([join(dir, "voice.mka")]).files).toEqual([
      join(dir, "voice.mka"),
    ]);
  });

  it("transcribes a file once, however often it's reached", () => {
    const meeting = join(dir, "calls", "meeting 2.mp4");
    const { files } = expandInputs([
      meeting,
      join(dir, "calls"),
      `${dir}/./calls/meeting 2.mp4`,
    ]);
    expect(files.filter((f) => f.endsWith("meeting 2.mp4"))).toHaveLength(1);
    expect(files[0]).toBe(meeting);
    expect(files).toHaveLength(3);
  });

  it("reports paths that aren't there and folders without media, rather than skipping them", () => {
    const r = expandInputs([
      join(dir, "nope.mp4"),
      join(dir, "empty"),
      join(dir, "voice.mka"),
    ]);
    expect(r.missing).toEqual([join(dir, "nope.mp4")]);
    expect(r.empty).toEqual([join(dir, "empty")]);
    expect(r.files).toEqual([join(dir, "voice.mka")]);
  });
});

describe("outputClashes", () => {
  it("catches two recordings in one folder that would write the same transcript", () => {
    expect(outputClashes(["/m/call.mp4", "/m/call.m4a", "/m/other.mp4"])).toEqual([
      ["/m/call.mp4", "/m/call.m4a"],
    ]);
  });

  it("ignores case, as macOS's disk does", () => {
    expect(outputClashes(["/m/Call.mp4", "/m/call.m4a"])).toHaveLength(1);
  });

  it("lets same-named files from different folders through, unless -o sends both to one", () => {
    expect(outputClashes(["/a/meeting.mp4", "/b/meeting.mp4"])).toEqual([]);
    expect(outputClashes(["/a/meeting.mp4", "/b/meeting.mp4"], "/out")).toHaveLength(1);
  });
});
