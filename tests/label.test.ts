import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  askNames,
  nameUnnamedSpeakers,
  speakerSamples,
  type Asker,
} from "../src/commands/label.js";
import { saveRenamed } from "../src/commands/rename.js";
import type { Segment, TranscriptResult } from "../src/core/types.js";

// A meeting where offmute named one voice (Maya) and not the other two.
function meeting(): TranscriptResult {
  const seg = (
    id: number,
    speaker: string,
    start: number,
    end: number,
    text: string,
  ): Segment => ({
    id,
    speaker,
    speakerName: speaker === "Speaker B" ? "Maya" : speaker,
    start,
    end,
    text,
  });
  return {
    segments: [
      seg(1, "Speaker A", 0, 2, "Hi."),
      seg(2, "Speaker B", 5, 8, "Morning, everyone."),
      seg(
        3,
        "Speaker A",
        10,
        15,
        "Thanks. Today we're going through the roadmap and the release dates.",
      ),
      seg(4, "Speaker A", 15, 17, "Short one."),
      seg(5, "Speaker B", 35, 38, "Sounds good to me."),
      seg(6, "Speaker A", 40, 44, "Then the second part is the hiring plan."),
      seg(7, "Speaker B", 45, 46, "Okay."),
      seg(
        8,
        "Speaker A",
        100,
        110,
        "And finally the onboarding flow, the longest thing I'll say in this meeting.",
      ),
      seg(9, "Speaker C", 200, 201, "Bye."),
    ],
    speakers: [
      { id: "Speaker A", talkTime: 25 },
      { id: "Speaker B", name: "Maya", talkTime: 7 },
      { id: "Speaker C", talkTime: 1 },
    ],
    metadata: {
      sourceFile: "standup.m4a",
      duration: 201,
      processedAt: "",
      models: {},
      passes: [],
    },
  };
}

/** Answers questions from a script; null is Ctrl-C. Keeps what was printed and asked. */
function scripted(
  answers: (string | null)[],
): Asker & { printed: string[]; asked: string[] } {
  const printed: string[] = [];
  const asked: string[] = [];
  return {
    printed,
    asked,
    print: (line) => printed.push(stripVTControlCharacters(line)),
    ask: async (q) => {
      asked.push(stripVTControlCharacters(q));
      return answers.shift() ?? null;
    },
  };
}

describe("speakerSamples", () => {
  it("shows the three longest things a voice said, in the order they were said", () => {
    const samples = speakerSamples(meeting(), "Speaker A");
    expect(samples.map((s) => s.line.start)).toEqual([10, 40, 100]);
  });

  it("gives each the nearest line another voice said around it, skipping the same voice", () => {
    const [roadmap, hiring] = speakerSamples(meeting(), "Speaker A");
    expect(roadmap!.before?.text).toBe("Morning, everyone.");
    // Speaker A's own "Short one." comes next; the answer is Maya's, 20 s later.
    expect(roadmap!.after?.text).toBe("Sounds good to me.");
    expect(hiring!.after?.text).toBe("Okay.");
  });

  it("leaves out context more than 30 s away, which says nothing about this line", () => {
    const onboarding = speakerSamples(meeting(), "Speaker A")[2]!;
    expect(onboarding.before).toBeUndefined();
    expect(onboarding.after).toBeUndefined();
  });
});

describe("askNames", () => {
  it("asks only about unnamed voices, most talkative first; Enter keeps the label", async () => {
    const io = scripted(["  Priya ", ""]);
    const { names, stopped } = await askNames(meeting(), io);
    expect(io.asked.map((q) => q.match(/Who is (Speaker \w)\?/)![1])).toEqual([
      "Speaker A",
      "Speaker C",
    ]);
    expect([...names]).toEqual([["Speaker A", "Priya"]]);
    expect(stopped).toBe(false);
    // Context lines name the voices already known, and later questions show earlier answers.
    expect(io.printed.some((l) => l.includes("Maya: Morning, everyone."))).toBe(true);
    expect(io.printed).toContain("  named so far: Speaker A → Priya · Speaker B → Maya");
  });

  it("stops asking on Ctrl-C and keeps the answers already given", async () => {
    const io = scripted(["Priya", null]);
    const { names, stopped } = await askNames(meeting(), io);
    expect(stopped).toBe(true);
    expect([...names]).toEqual([["Speaker A", "Priya"]]);
  });

  it("prints each line once and in transcript order when samples share a reply", async () => {
    const io = scripted([null]);
    await askNames(meeting(), io);
    const lines = io.printed.filter((l) => /^\s+(▸ )?\d\d:\d\d/.test(l));
    // Maya's "Sounds good to me." follows one of Speaker A's samples and precedes the next.
    expect(lines.filter((l) => l.includes("Sounds good to me."))).toHaveLength(1);
    const times = lines
      .map((l) => l.match(/(\d\d):(\d\d)/)!)
      .map((m) => +m[1]! * 60 + +m[2]!);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe("naming saves like rename", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "offmute-label-"));
    mkdirSync(join(dir, "cache"));
    mkdirSync(join(dir, "out"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const target = (result: TranscriptResult) => ({
    label: "standup.m4a",
    result,
    outDir: join(dir, "out"),
    base: "standup",
    jsonPath: join(dir, "cache", "result.json"),
    unplaced: [],
    formats: ["md"],
  });

  it("rewrites the transcript, the summary and the run's cache with the answers", async () => {
    writeFileSync(
      join(dir, "cache", "identified.json"),
      JSON.stringify({ nameMap: { "Speaker B": "Maya" }, config: { mode: "dual" } }),
    );
    writeFileSync(
      join(dir, "out", "standup.summary.md"),
      "**Speaker A** opened, Maya agreed, and Speaker C said bye.\n",
    );
    await nameUnnamedSpeakers([target(meeting())], scripted(["Priya", "Sam"]));

    const md = readFileSync(join(dir, "out", "standup.md"), "utf-8");
    expect(md).toContain("**Priya:**");
    expect(md).not.toContain("Speaker A");
    expect(readFileSync(join(dir, "out", "standup.summary.md"), "utf-8")).toBe(
      "**Priya** opened, Maya agreed, and Sam said bye.\n",
    );
    // A re-run reuses the identify cache, so the names have to be in it.
    const cache = JSON.parse(
      readFileSync(join(dir, "cache", "identified.json"), "utf-8"),
    );
    expect(cache.nameMap).toEqual({
      "Speaker A": "Priya",
      "Speaker B": "Maya",
      "Speaker C": "Sam",
    });
    expect(cache.config).toEqual({ mode: "dual" });
  });

  it("writes nothing when every answer keeps the label", async () => {
    await nameUnnamedSpeakers([target(meeting())], scripted(["", ""]));
    expect(existsSync(join(dir, "cache", "result.json"))).toBe(false);
    expect(existsSync(join(dir, "out", "standup.md"))).toBe(false);
  });

  it("swaps two names in the summary without turning both into one, whole words only", () => {
    writeFileSync(
      join(dir, "out", "standup.summary.md"),
      "Jay asked Priya; Jayden left.\n",
    );
    saveRenamed(
      target(meeting()),
      [
        { from: "Jay", to: "Priya" },
        { from: "Priya", to: "Jay" },
      ],
      { formats: [] },
    );
    expect(readFileSync(join(dir, "out", "standup.summary.md"), "utf-8")).toBe(
      "Priya asked Jay; Jayden left.\n",
    );
  });
});
