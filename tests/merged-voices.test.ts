import { describe, it, expect } from "vitest";
import {
  linkLabelsAcrossChunks,
  separateMergedVoices,
} from "../src/diarize/merged-voices.js";
import { assignGlobalSpeakers } from "../src/diarize/consistency.js";
import type { AlignedSegment } from "../src/align/aligner.js";
import type { TimestampedUtterance } from "../src/core/types.js";
import type { ParsedLlmSegment } from "../src/transcribe/llm-transcribe.js";

/** One of the transcript's lines, aligned: `n` words spread over [start, end]. */
const line = (
  chunk: number,
  start: number,
  end: number,
  speaker: string,
  n = 16,
): AlignedSegment => {
  const words = Array.from({ length: n }, (_, i) => ({
    text: `${speaker.replace(/\W/g, "")}${start}w${i}`,
    start: start + ((end - start) * i) / n,
    end: start + ((end - start) * (i + 1)) / n,
    matched: true,
  }));
  return {
    speaker,
    start,
    end,
    text: words.map((w) => w.text).join(" "),
    tone: [],
    confidence: 1,
    timingSource: "aligned",
    words,
    sourceIndex: 0,
    chunkIndex: chunk,
  };
};

/** One ASR utterance holding every word of the given lines, under one voice. */
const heard = (speaker: string, lines: AlignedSegment[]): TimestampedUtterance => {
  const words = lines.flatMap((l) =>
    l.words.map(({ text, start, end }) => ({ text, start, end })),
  );
  return {
    speaker,
    start: words[0]!.start,
    end: words[words.length - 1]!.end,
    text: words.map((w) => w.text).join(" "),
    words,
  };
};

/** The global speaker each line ended with, after the merged voices are split. */
const speakersOf = (
  lines: AlignedSegment[],
  utterances: TimestampedUtterance[],
): string[] => {
  const { utterances: voices } = separateMergedVoices(lines, utterances, []);
  const { segments } = assignGlobalSpeakers(lines, voices);
  return lines.map((l) => segments.find((s) => s.start === l.start)!.speaker);
};

describe("separateMergedVoices", () => {
  it("gives two people back their own lines when the ASR heard them as one voice", () => {
    // The standup: AssemblyAI returned one utterance for Priya and Jay, whom Gemini
    // labelled line by line; every line used to go to one "Speaker A".
    const lines = [
      line(0, 0, 5, "Priya"),
      line(0, 5, 10, "Jay"),
      line(0, 10, 15, "Priya"),
      line(0, 15, 20, "Jay"),
      line(0, 20, 25, "Priya"),
    ];
    const got = speakersOf(lines, [heard("speaker_A", lines)]);
    expect(new Set(got).size).toBe(2);
    expect(got[0]).toBe(got[2]);
    expect(got[0]).toBe(got[4]);
    expect(got[1]).toBe(got[3]);
    expect(got[0]).not.toBe(got[1]);
  });

  it("keeps one person whose label changed once (a name learned mid-call) as one speaker", () => {
    const lines = [
      line(0, 0, 5, "Speaker B"),
      line(0, 5, 10, "Speaker B"),
      line(0, 10, 15, "Speaker B"),
      line(0, 15, 20, "Maria"),
      line(0, 20, 25, "Maria"),
      line(0, 25, 30, "Maria"),
    ];
    const utterances = [heard("speaker_A", lines)];
    expect(separateMergedVoices(lines, utterances, []).utterances).toBe(utterances);
    expect(new Set(speakersOf(lines, utterances)).size).toBe(1);
  });

  it("keeps the ASR's voices when a label that alternates in one voice lives mostly in another", () => {
    // Gemini put Q's label on two of P's lines; Q's own lines are in Q's voice, so the
    // label isn't evidence of a second person inside P's voice.
    const p = [
      line(0, 0, 5, "Speaker A"),
      line(0, 5, 10, "Speaker B"),
      line(0, 10, 15, "Speaker A"),
      line(0, 15, 20, "Speaker B"),
      line(0, 20, 25, "Speaker A"),
    ];
    const q = [
      line(0, 30, 35, "Speaker B"),
      line(0, 35, 40, "Speaker B"),
      line(0, 40, 45, "Speaker B"),
      line(0, 45, 50, "Speaker B"),
    ];
    const utterances = [heard("speaker_A", p), heard("speaker_B", q)];
    expect(separateMergedVoices([...p, ...q], utterances, []).utterances).toBe(
      utterances,
    );
  });

  it("keeps each person across chunks by the minute both chunks heard, when the labels swap", () => {
    // P is "Speaker A" in the first chunk and "Speaker B" in the second; the shared minute
    // says so. Going by the labels alone would give P's second-chunk lines to Q.
    const first = [
      line(0, 0, 5, "Speaker A"),
      line(0, 5, 10, "Speaker B"),
      line(0, 10, 15, "Speaker A"),
      line(0, 15, 20, "Speaker B"),
    ];
    const second = [
      line(1, 600, 605, "Speaker B"),
      line(1, 605, 610, "Speaker A"),
      line(1, 610, 615, "Speaker B"),
      line(1, 615, 620, "Speaker A"),
    ];
    const lines = [...first, ...second];
    const links = [
      {
        earlier: { chunk: 0, label: "Speaker A" },
        later: { chunk: 1, label: "Speaker B" },
        words: 30,
      },
      {
        earlier: { chunk: 0, label: "Speaker B" },
        later: { chunk: 1, label: "Speaker A" },
        words: 30,
      },
    ];
    const { utterances } = separateMergedVoices(
      lines,
      [heard("speaker_A", first), heard("speaker_A", second)],
      links,
    );
    const { segments } = assignGlobalSpeakers(lines, utterances);
    const who = lines.map((l) => segments.find((s) => s.start === l.start)!.speaker);
    // P's lines: 0 and 2 in the first chunk, 4 and 6 in the second.
    expect(new Set([who[0], who[2], who[4], who[6]]).size).toBe(1);
    expect(new Set([who[1], who[3], who[5], who[7]]).size).toBe(1);
    expect(who[0]).not.toBe(who[1]);
  });

  it("joins a split voice's people across chunks by their labels when no minute links them", () => {
    const first = [
      line(0, 0, 5, "Speaker A"),
      line(0, 5, 10, "Speaker B"),
      line(0, 10, 15, "Speaker A"),
      line(0, 15, 20, "Speaker B"),
    ];
    const second = [
      line(1, 600, 605, "Speaker A"),
      line(1, 605, 610, "Speaker B"),
      line(1, 610, 615, "Speaker A"),
      line(1, 615, 620, "Speaker B"),
    ];
    const lines = [...first, ...second];
    const who = speakersOf(lines, [
      heard("speaker_A", first),
      heard("speaker_A", second),
    ]);
    expect(new Set(who).size).toBe(2);
    expect(who[0]).toBe(who[4]);
    expect(who[1]).toBe(who[5]);
  });
});

describe("linkLabelsAcrossChunks", () => {
  const seg = (
    chunk: number,
    startSec: number,
    endSec: number,
    speaker: string,
    text: string,
  ): ParsedLlmSegment => ({
    speaker,
    startSec,
    endSec,
    text,
    tone: [],
    rawStart: "",
    rawEnd: "",
    chunkIndex: chunk,
    chunkStart: chunk === 0 ? 0 : 540,
    chunkEnd: chunk === 0 ? 600 : 1140,
    trustedStart: chunk === 0 ? 0 : 600,
  });

  it("links the labels two chunks gave the same words in the minute both heard", () => {
    const links = linkLabelsAcrossChunks([
      seg(0, 548, 556, "Speaker A", "so the budget for the remote is twelve euros fifty"),
      seg(0, 556, 562, "Speaker B", "that seems low for a titanium casing to be honest"),
      seg(
        1,
        547,
        555,
        "Speaker B",
        "So the budget for the remote is twelve euros, fifty.",
      ),
      seg(
        1,
        557,
        563,
        "Speaker A",
        "That seems low for a titanium casing, to be honest.",
      ),
      seg(1, 640, 650, "Speaker C", "after the shared minute nothing links"),
    ]);
    const pairs = links.map((l) => `${l.earlier.label}→${l.later.label}`).sort();
    expect(pairs).toEqual(["Speaker A→Speaker B", "Speaker B→Speaker A"]);
  });

  it("links nothing when the shared minute's words differ", () => {
    const links = linkLabelsAcrossChunks([
      seg(0, 548, 556, "Speaker A", "so the budget for the remote is twelve euros fifty"),
      seg(1, 547, 555, "Speaker B", "we should decide on the colours before lunch today"),
    ]);
    expect(links).toEqual([]);
  });
});
