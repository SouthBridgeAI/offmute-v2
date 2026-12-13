import { describe, it, expect } from "vitest";
import { alignSegments } from "../src/align/aligner.js";
import type { AlignedSegment, AlignedWord } from "../src/align/aligner.js";
import { fillAsrGaps } from "../src/align/fill-gaps.js";
import { assignGlobalSpeakers } from "../src/diarize/consistency.js";
import {
  finalizeSegments,
  trimSeamOverlaps,
  withoutNotes,
} from "../src/finalize/finalize.js";
import { formatMarkdown, formatSrt } from "../src/finalize/format.js";
import { speakerSamples } from "../src/commands/label.js";
import type { ParsedLlmSegment } from "../src/transcribe/llm-transcribe.js";
import type {
  Segment,
  TimestampedUtterance,
  TimestampedWord,
  TranscriptResult,
} from "../src/core/types.js";

const asrWord = (text: string, start: number, end: number): TimestampedWord => ({
  text,
  start,
  end,
});
const utt = (start: number, end: number, speaker: string): TimestampedUtterance => ({
  start,
  end,
  speaker,
  text: "",
});
const llm = (text: string, startSec: number, endSec: number): ParsedLlmSegment => ({
  speaker: "Speaker A",
  startSec,
  endSec,
  text,
  tone: [],
  rawStart: "",
  rawEnd: "",
});
/** An aligned segment whose words are spread evenly over it (a "[...]" word is a note). */
const aligned = (
  speaker: string,
  start: number,
  end: number,
  text: string,
  chunkIndex = 0,
): AlignedSegment => {
  const toks = text.split(" ");
  const step = (end - start) / toks.length;
  const words: AlignedWord[] = toks.map((t, i) =>
    t.startsWith("[")
      ? {
          text: t,
          start: start + step * i,
          end: start + step * i,
          matched: false,
          note: true,
        }
      : { text: t, start: start + step * i, end: start + step * (i + 1), matched: true },
  );
  return {
    speaker,
    start,
    end,
    text,
    tone: [],
    confidence: 1,
    timingSource: "aligned",
    words,
    sourceIndex: 0,
    chunkIndex,
  };
};
const seg = (partial: Partial<Segment> & { id: number; text: string }): Segment => ({
  start: 0,
  end: 1,
  speaker: "Speaker A",
  speakerName: "Karen",
  ...partial,
});
const result = (segments: Segment[], duration = 30): TranscriptResult => ({
  segments,
  speakers: [{ id: "Speaker A", name: "Karen", talkTime: 10 }],
  metadata: { sourceFile: "x.m4a", duration, processedAt: "", models: {}, passes: [] },
});

describe("notes in alignment", () => {
  it("never aligns a note as words, and keeps it in its place among the timed words", () => {
    // The ASR heard "door closes" said aloud 20 s later; the model's [door closes] note must
    // not take those words' time and stretch the line over everything between.
    const asr = [
      asrWord("so", 0, 0.3),
      asrWord("we", 0.3, 0.5),
      asrWord("ship", 0.5, 1),
      asrWord("it", 1, 1.2),
      asrWord("then", 9, 9.3),
      asrWord("the", 20, 20.2),
      asrWord("door", 20.2, 20.5),
      asrWord("closes", 20.5, 21),
    ];
    const [line] = alignSegments([llm("so we ship [door closes] it", 0, 2)], asr);
    expect(line!.words.map((w) => w.text)).toEqual([
      "so",
      "we",
      "ship",
      "[door closes]",
      "it",
    ]);
    expect(line!.words[3]).toMatchObject({ note: true, start: 1, end: 1 });
    expect(line!.end).toBeCloseTo(1.2);
  });

  it("keeps a note when a chunk seam trims the words after it", () => {
    const earlier = aligned(
      "Speaker A",
      0,
      10,
      "okay [laughs] so the plan is to ship on friday",
    );
    const later = aligned(
      "Speaker A",
      9,
      20,
      "the plan is to ship on friday and then rest",
    );
    const [trimmed] = trimSeamOverlaps([earlier, later]);
    expect(trimmed!.text).toBe("okay [laughs] so");
  });
});

describe("lines that are only a note", () => {
  it("give a sound no one made no speaker, and don't vote on voices", () => {
    const segs = [
      aligned("Speaker A", 0, 5, "hello there how are you"),
      { ...aligned("Sound", 5, 8, "[typing]"), words: [] },
      aligned("Speaker B", 8, 12, "fine thanks a lot"),
    ];
    const utts = [utt(0, 5, "spk1"), utt(5.5, 12, "spk2")];
    const { segments, speakers } = assignGlobalSpeakers(segs, utts);
    const typing = segments.find((s) => s.text === "[typing]")!;
    expect(typing.speaker).toBe("");
    expect(speakers).toHaveLength(2);
    expect(speakers.find((s) => s.id === "Speaker A")!.talkTime).toBeCloseTo(5);
    expect(speakers.find((s) => s.id === "Speaker B")!.talkTime).toBeCloseTo(4);
  });

  it("give a listener's laugh to the person the model labelled, not the voice talking over it", () => {
    const segs = [
      aligned("Speaker A", 0, 6, "and that is why the build broke again"),
      { ...aligned("Speaker B", 3, 4, "[laughs]"), words: [] },
      aligned("Speaker B", 8, 12, "I knew it would happen"),
    ];
    const utts = [utt(0, 6, "spk1"), utt(8, 12, "spk2")];
    const { segments } = assignGlobalSpeakers(segs, utts);
    const laugh = segments.find((s) => s.text === "[laughs]")!;
    const reply = segments.find((s) => s.text.startsWith("I knew"))!;
    expect(laugh.speaker).toBe(reply.speaker);
  });

  it("can't hide words the ASR heard from gap-fill", () => {
    const segs = [
      aligned("Speaker A", 0, 2, "hello there"),
      { ...aligned("Sound", 2, 10, "[typing]"), words: [] },
      aligned("Speaker A", 10, 12, "okay then"),
    ];
    const asr = [
      asrWord("hello", 0, 1),
      asrWord("there", 1, 2),
      asrWord("did", 4, 4.4),
      asrWord("you", 4.4, 4.6),
      asrWord("send", 4.6, 5),
      asrWord("it", 5, 5.2),
      asrWord("okay", 10, 11),
      asrWord("then", 11, 12),
    ];
    const out = fillAsrGaps(segs, asr, [utt(0, 12, "spk1")]);
    expect(out.some((s) => s.text === "did you send it")).toBe(true);
  });

  it("don't move anyone's words, and the model's own [silence] lines go", () => {
    const out = finalizeSegments([
      { ...aligned("", 3, 8, "[silence]"), words: [] },
      { ...aligned("", 9.8, 9.9, "[door closes]"), words: [] },
      aligned("Speaker A", 10, 12, "we start now"),
    ]);
    expect(out.map((s) => s.text)).toEqual(["[door closes]", "we start now"]);
    expect(out[1]!.start).toBe(10);
    expect(out[0]!.end - out[0]!.start).toBeGreaterThanOrEqual(0.5);
  });

  it("carry no tone: a line with no words has no delivery to describe", () => {
    const [laugh] = finalizeSegments([
      { ...aligned("Speaker A", 3, 4, "[laughs]"), tone: ["laughing"], words: [] },
    ]);
    expect(laugh!.tone).toEqual([]);
  });
});

describe("readable transcripts", () => {
  const segments = [
    seg({ id: 1, start: 0, end: 4, text: "Okay, let's start." }),
    seg({ id: 2, start: 4.5, end: 9.5, speaker: "", speakerName: "", text: "[typing]" }),
    seg({ id: 3, start: 10, end: 14, text: "Sales are [laughs] up.", tone: ["amused"] }),
    seg({ id: 4, start: 26, end: 28, text: "Where were we?" }),
    seg({ id: 5, start: 30, end: 31, text: "Right." }),
  ];

  it("Markdown: notes in italics, a sound on its own line, measured silences that break a turn", () => {
    const md = formatMarkdown(result(segments, 32));
    const body = md.slice(md.indexOf("## Transcript")).split("\n").filter(Boolean);
    // Nobody speaks from 4 s to 10 s, but the typing fills it: no silence line there.
    expect(body.slice(1)).toEqual([
      "`[00:00]` **Karen:** Okay, let's start.",
      "`[00:04]` *[typing]*",
      "`[00:10]` **Karen:** *(amused)* Sales are *[laughs]* up.",
      "`[00:14]` *[silence, 12 s]*",
      "`[00:26]` **Karen:** Where were we? Right.",
    ]);
  });

  it("Markdown: a long quiet end gets its silence too", () => {
    const md = formatMarkdown(result(segments, 120));
    expect(md.trimEnd().endsWith("`[00:31]` *[silence, 1 min 29 s]*")).toBe(true);
  });

  it("--no-notes: only what was said, turns merged as before, no silences", () => {
    const plain = withoutNotes(result(segments, 120));
    const md = formatMarkdown(plain);
    const body = md.slice(md.indexOf("## Transcript")).split("\n").filter(Boolean);
    expect(body.slice(1)).toEqual([
      "`[00:00]` **Karen:** Okay, let's start. Sales are up. Where were we? Right.",
    ]);
    expect(formatSrt(plain)).not.toMatch(/[[(]/);
    expect(plain.segments.map((s) => s.id)).toEqual([1, 2, 3, 4]);
    const [said] = withoutNotes(
      result([seg({ id: 1, text: "That's insane [laughs]." })]),
    ).segments;
    expect(said!.text).toBe("That's insane.");
  });

  it("SRT: a sound gets its own cue with no name and a real length; notes stay in place", () => {
    const words = [
      { text: "so", start: 0, end: 0.3, matched: true },
      { text: "we", start: 0.3, end: 0.5, matched: true },
      { text: "[laughs]", start: 0.5, end: 0.5, matched: false, note: true },
      { text: "ship", start: 0.6, end: 1, matched: true },
    ];
    const srt = formatSrt(
      result([
        seg({ id: 1, start: 0, end: 1, text: "so we [laughs] ship", words }),
        seg({
          id: 2,
          start: 9,
          end: 9.5,
          speaker: "",
          speakerName: "",
          text: "[door closes]",
          words: [
            { text: "[door closes]", start: 9, end: 9, matched: false, note: true },
          ],
        }),
      ]),
    );
    expect(srt).toContain("Karen: so we [laughs] ship");
    expect(srt).toContain("00:00:09,000 --> 00:00:09,500\n[door closes]\n");
  });
});

describe("naming questions", () => {
  it("show what people said around a voice's lines, not a sound between them", () => {
    const r = result([
      seg({
        id: 1,
        start: 0,
        end: 5,
        speaker: "Speaker B",
        speakerName: "Speaker B",
        text: "So what do you think about the plan we made?",
      }),
      seg({ id: 2, start: 5.5, end: 6, speaker: "", speakerName: "", text: "[typing]" }),
      seg({
        id: 3,
        start: 6.5,
        end: 9,
        speaker: "Speaker A",
        speakerName: "Speaker A",
        text: "I think it works if we move the launch.",
      }),
    ]);
    const [sample] = speakerSamples(r, "Speaker A", 1);
    expect(sample!.before?.text).toBe("So what do you think about the plan we made?");
  });
});
