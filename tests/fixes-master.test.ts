import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import {
  configSignature,
  deriveIntermediatesDir,
  resolveOptions,
} from "../src/core/config.js";
import {
  resolveThinking,
  isThinkingConfigError,
} from "../src/providers/gemini-models.js";
import { transcribe } from "../src/core/pipeline.js";

describe("configSignature (cache invalidation on option change)", () => {
  const base = { input: "a.mp4", outputDir: "out" } as const;

  it("changes when the model changes (the stale-cache bug)", () => {
    const a = configSignature({ ...base, model: "gemini-2.5-flash" });
    const b = configSignature({ ...base, model: "gemini-3.1-pro-preview" });
    expect(a).not.toBe(b);
  });

  it("changes for instructions / chunking / provider / level", () => {
    const ref = configSignature(base);
    expect(configSignature({ ...base, instructions: "label the host" })).not.toBe(ref);
    expect(configSignature({ ...base, chunkDurationSec: 300 })).not.toBe(ref);
    expect(configSignature({ ...base, chunkOverlapSec: 30 })).not.toBe(ref);
    expect(configSignature({ ...base, timestampedProvider: "whisper-groq" })).not.toBe(
      ref,
    );
    expect(configSignature({ ...base, diarizationLevel: 2 })).not.toBe(ref);
  });

  it("is stable for options that don't affect intermediates", () => {
    const ref = configSignature(base);
    expect(
      configSignature({
        ...base,
        outputDir: "other",
        formats: ["srt"],
        concurrency: 1,
        logLevel: "debug",
      }),
    ).toBe(ref);
  });

  it("is stable when only identify options change (they have their own cache)", () => {
    // A naming-only change must not discard the transcription + ASR intermediates —
    // field report 1: `--reasoner` alone re-transcribed three 1–1.5h recordings.
    const ref = configSignature(base);
    expect(configSignature({ ...base, reasoner: "claude-sonnet-4-5" })).toBe(ref);
    expect(configSignature({ ...base, knownSpeakers: ["Priya", "Jay"] })).toBe(ref);
    expect(configSignature({ ...base, identifyMode: "single" })).toBe(ref);
  });
});

describe("deriveIntermediatesDir (defaults to OS temp dir)", () => {
  it("places the cache under the OS tmp dir, not next to the input", () => {
    const d = deriveIntermediatesDir("/some/where/meeting.mp4");
    expect(d.startsWith(tmpdir())).toBe(true);
    expect(d).not.toContain("/some/where/.offmute");
    expect(d).toContain("offmute-v2-meeting-");
  });
  it("is stable per input path and distinct across inputs", () => {
    expect(deriveIntermediatesDir("/a/x.mp4")).toBe(deriveIntermediatesDir("/a/x.mp4"));
    expect(deriveIntermediatesDir("/a/x.mp4")).not.toBe(
      deriveIntermediatesDir("/b/x.mp4"),
    );
  });
});

describe("resolveThinking (per-model thinking config)", () => {
  it("disables/limits thinking for 2.5 via thinkingBudget", () => {
    expect(resolveThinking("gemini-2.5-flash")).toEqual({ thinkingBudget: 0 });
    expect(resolveThinking("gemini-2.5-pro")).toEqual({ thinkingBudget: 128 });
  });
  it("floors 3.x pro to LOW (MINIMAL unsupported), flash to MINIMAL", () => {
    expect(resolveThinking("gemini-3.1-pro-preview")).toEqual({ thinkingLevel: "LOW" });
    expect(resolveThinking("gemini-3.8-flash")).toEqual({ thinkingLevel: "MINIMAL" });
  });
  it("asks moving aliases for LOW, which their newest targets accept", () => {
    // gemini-flash-latest rejected MINIMAL live (Nov 2026): every naming call paid a retry.
    expect(resolveThinking("gemini-flash-latest")).toEqual({ thinkingLevel: "LOW" });
    expect(resolveThinking("gemini-pro-latest")).toEqual({ thinkingLevel: "LOW" });
  });
  it("asks Helium, whose name has no version number, for LOW like the Gemini 4 models", () => {
    // Without this, --model gemini-helium ran at Google's default, HIGH.
    expect(resolveThinking("gemini-helium")).toEqual({ thinkingLevel: "LOW" });
    expect(resolveThinking("gemini-4-carbon")).toEqual({ thinkingLevel: "LOW" });
  });
  it("returns nothing for 2.0 (no thinking control)", () => {
    expect(resolveThinking("gemini-2.0-flash")).toBeUndefined();
  });
  it("recognizes thinking-config rejection messages", () => {
    expect(
      isThinkingConfigError("Thinking level MINIMAL is not supported for this model."),
    ).toBe(true);
    expect(isThinkingConfigError('Unknown name "thinkingConfig"')).toBe(true);
    expect(isThinkingConfigError("rate limit exceeded")).toBe(false);
  });
});

describe("transcribe() option validation (clear errors, not cryptic crashes)", () => {
  it("rejects a missing input", async () => {
    // @ts-expect-error intentionally bad
    await expect(transcribe({ outputDir: "out" })).rejects.toThrow(/'input'.*required/);
  });
  it("defaults outputDir to the input's folder and format to markdown", () => {
    const o = resolveOptions({ input: "/a/b/meeting.mp4" });
    expect(o.outputDir).toBe("/a/b");
    expect(o.formats).toEqual(["md"]);
  });
  it("still honors an explicit outputDir / formats", () => {
    const o = resolveOptions({
      input: "/a/b/meeting.mp4",
      outputDir: "/out",
      formats: ["srt", "json"],
    });
    expect(o.outputDir).toBe("/out");
    expect(o.formats).toEqual(["srt", "json"]);
  });
});
