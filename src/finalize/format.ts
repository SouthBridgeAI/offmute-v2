/**
 * Output formatting: diarized SRT (with tone), Markdown transcript, plain text, and JSON.
 *
 * Markdown ships in two styles:
 *  - "merged" (default): consecutive same-speaker segments join into one paragraph —
 *    the formatting that reads best over long transcripts. Merging happens HERE, in the
 *    formatter only; the underlying segments are never merged (measured WER regression
 *    when segments were merged upstream — boundary words duplicate).
 *  - "turns": one block per segment (the previous default), useful when you want the
 *    fine-grained turn structure visible.
 *
 * Notes in square brackets ("[laughs]", "[trails off]") are in the text where they happen,
 * set in italics in Markdown. A sound no one in particular made ("[door closes]") is a line
 * of its own with no name, and a silence of SILENCE_SEC or more between speech gets a line
 * ("[silence, 12 s]") in Markdown, text and HTML; SRT and JSON keep only what was heard.
 *
 * SRT breaking (spec §5): each finalized segment is one speaker turn. Long turns are
 * split into readable blocks (≤ MAX_CHARS / ≤ MAX_BLOCK_SEC) using per-word timing when
 * available, or proportional timing otherwise — so no cue is ever "too thick to read".
 */
import type { Segment, TranscriptResult } from "../core/types.js";
import { formatSrtTiming, formatDuration } from "../utils/time.js";
import { hasSpeech, NOTE } from "../align/normalize.js";

const MAX_CHARS = 84; // ~2 lines of subtitles
const MAX_BLOCK_SEC = 7.0;

/** No one speaking for at least this long gets a "[silence, N s]" line in the readable
 * transcripts (Markdown, text, HTML): about 12 an hour in a talkative restaurant recording,
 * 0 to 12 an hour in meeting-room recordings. */
export const SILENCE_SEC = 5;

export interface FormatOptions {
  /** Prefix each SRT block with "Speaker: ". Default true. */
  labelSpeakers?: boolean;
  /** Show "(tone)" annotations. Default true. */
  showTone?: boolean;
  /** Title for the markdown transcript. */
  title?: string;
  /** Markdown layout: merged same-speaker paragraphs (default) or one block per turn. */
  mdStyle?: "merged" | "turns";
  /** Include [mm:ss] timestamps in markdown/text. Default true. */
  timestamps?: boolean;
}

/** Seconds → compact clock time: `03:24` or `1:02:45` (hours only when needed). */
export function compactTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = m.toString().padStart(2, "0");
  const rr = r.toString().padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
}

/** Split one segment's words into readable SRT blocks (word-timed path). */
function splitByWords(seg: Segment): { start: number; end: number; text: string }[] {
  const words = seg.words!;
  const blocks: { start: number; end: number; text: string }[] = [];
  let curWords: typeof words = [];
  let curLen = 0;
  const flush = () => {
    if (curWords.length === 0) return;
    const first = curWords[0]!;
    const last = curWords[curWords.length - 1]!;
    blocks.push({
      start: first.start,
      end: last.end,
      text: curWords.map((w) => w.text).join(" "),
    });
    curWords = [];
    curLen = 0;
  };
  for (const w of words) {
    const addLen = w.text.length + 1;
    const blockStart = curWords.length === 0 ? w.start : curWords[0]!.start;
    const wouldSec = w.end - blockStart;
    // A note stays with the words before it: a cue of only "[laughs]" would have no length.
    if (!w.note && (curLen + addLen > MAX_CHARS || wouldSec > MAX_BLOCK_SEC)) {
      flush();
    }
    curWords.push(w);
    curLen += addLen;
  }
  flush();
  return blocks;
}

/** Split a segment WITHOUT word timings: break text on the char budget, spread the
 * segment's time proportionally by character count. Guarantees the cue-width cap holds
 * on the fallback path too (previously long no-words segments shipped as one fat cue). */
function splitByChars(seg: Segment): { start: number; end: number; text: string }[] {
  const text = seg.text.trim();
  if (text.length <= MAX_CHARS) return [{ start: seg.start, end: seg.end, text }];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && cur.length + 1 + w.length > MAX_CHARS) {
      lines.push(cur);
      cur = w;
    } else {
      cur = cur ? `${cur} ${w}` : w;
    }
  }
  if (cur) lines.push(cur);
  const total = lines.reduce((n, l) => n + l.length, 0) || 1;
  const dur = Math.max(0, seg.end - seg.start);
  const blocks: { start: number; end: number; text: string }[] = [];
  let t = seg.start;
  for (const line of lines) {
    const span = (line.length / total) * dur;
    blocks.push({ start: t, end: Math.min(seg.end, t + span), text: line });
    t += span;
  }
  return blocks;
}

/** Split one segment into readable SRT blocks. A line that is only a note ("[door closes]")
 * keeps its own span: its note's time is a single moment. */
function splitIntoBlocks(seg: Segment): { start: number; end: number; text: string }[] {
  const blocks =
    seg.words && seg.words.length > 0 && hasSpeech(seg.text)
      ? splitByWords(seg)
      : splitByChars(seg);
  return blocks.length ? blocks : [{ start: seg.start, end: seg.end, text: seg.text }];
}

/** Format the transcript as a diarized SRT. */
export function formatSrt(result: TranscriptResult, opts: FormatOptions = {}): string {
  const labelSpeakers = opts.labelSpeakers ?? true;
  const showTone = opts.showTone ?? true;
  let idx = 1;
  const blocks: string[] = [];
  for (const seg of result.segments) {
    const tone =
      showTone && seg.tone && seg.tone.length ? ` (${seg.tone.join(", ")})` : "";
    // A sound no one in particular made has no speaker to name.
    const name = seg.speakerName || seg.speaker;
    const speaker = labelSpeakers && name ? `${name}: ` : "";
    const segBlocks = splitIntoBlocks(seg);
    for (let i = 0; i < segBlocks.length; i++) {
      const b = segBlocks[i]!;
      // Tone belongs to the turn, not every cue — annotate only the first block.
      const t = i === 0 ? tone : "";
      blocks.push(
        `${idx}\n${formatSrtTiming(b.start, b.end)}\n${speaker}${b.text}${t}\n`,
      );
      idx++;
    }
  }
  return blocks.join("\n");
}

/** A line of a readable transcript: one speaker's turn (several segments when merged), a
 * sound no one in particular made, or a silence. */
export type TranscriptLine =
  | { kind: "speech"; start: number; name: string; segments: Segment[] }
  | { kind: "sound"; start: number; text: string }
  | { kind: "silence"; start: number; seconds: number };

/** The transcript as readable lines, in time order. A silence is measured between everything
 * heard, speech and sounds alike, from the recording's start to its end; a run without notes
 * (--no-notes) has none. `merged` joins a speaker's consecutive segments into one turn
 * unless a silence or a sound falls between. */
export function transcriptLines(
  result: TranscriptResult,
  merged: boolean,
): TranscriptLine[] {
  const silences = result.metadata.notes !== false;
  const lines: TranscriptLine[] = [];
  let reach = 0; // where what was heard so far ends; the recording's start before anything
  for (const seg of result.segments) {
    if (silences && seg.start - reach >= SILENCE_SEC) {
      lines.push({ kind: "silence", start: reach, seconds: seg.start - reach });
    }
    reach = Math.max(reach, seg.end);
    const name = seg.speakerName || seg.speaker;
    const last = lines[lines.length - 1];
    if (!name) {
      lines.push({ kind: "sound", start: seg.start, text: seg.text });
    } else if (merged && last?.kind === "speech" && last.name === name) {
      last.segments.push(seg);
    } else {
      lines.push({ kind: "speech", start: seg.start, name, segments: [seg] });
    }
  }
  if (silences && lines.length && result.metadata.duration - reach >= SILENCE_SEC) {
    lines.push({
      kind: "silence",
      start: reach,
      seconds: result.metadata.duration - reach,
    });
  }
  return lines;
}

/** A measured silence as a note: "[silence, 12 s]", "[silence, 1 min 8 s]". */
export function silenceNote(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `[silence, ${s} s]`;
  return `[silence, ${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}]`;
}

/** Render one turn's text with tone markers (consecutive duplicates suppressed) and its
 * notes in italics. */
function groupText(group: Segment[], showTone: boolean): string {
  const parts: string[] = [];
  let lastTone = "";
  for (const s of group) {
    const toneStr = s.tone && s.tone.length ? s.tone.join(", ") : "";
    const text = s.text.replace(NOTE, "*$&*");
    if (showTone && toneStr && toneStr !== lastTone) {
      parts.push(`*(${toneStr})* ${text}`);
    } else {
      parts.push(text);
    }
    lastTone = toneStr;
  }
  return parts.join(" ");
}

function mdHeader(result: TranscriptResult, opts: FormatOptions): string[] {
  const parts: string[] = [];
  parts.push(`# ${opts.title || "Transcript"}\n`);
  parts.push(
    `*Duration: ${formatDuration(result.metadata.duration)} · ${result.speakers.length} speakers · ${result.segments.filter((s) => hasSpeech(s.text)).length} turns*\n`,
  );
  parts.push("\n## Speakers\n");
  for (const s of result.speakers) {
    const talk = s.talkTime ? ` — ${formatDuration(Math.round(s.talkTime))}` : "";
    const desc = s.description ? ` · ${s.description}` : "";
    parts.push(`- **${s.name || s.id}**${talk}${desc}`);
  }
  parts.push("\n## Transcript\n");
  return parts;
}

/** Format as a readable markdown transcript (merged paragraphs by default). */
export function formatMarkdown(
  result: TranscriptResult,
  opts: FormatOptions = {},
): string {
  const showTone = opts.showTone ?? true;
  const timestamps = opts.timestamps ?? true;
  const style = opts.mdStyle ?? "merged";
  const parts = mdHeader(result, opts);

  for (const line of transcriptLines(result, style === "merged")) {
    const ts = timestamps ? `\`[${compactTime(line.start)}]\` ` : "";
    if (line.kind === "speech") {
      parts.push(`${ts}**${line.name}:** ${groupText(line.segments, showTone)}\n`);
    } else {
      parts.push(
        `${ts}*${line.kind === "sound" ? line.text : silenceNote(line.seconds)}*\n`,
      );
    }
  }
  return parts.join("\n");
}

/** Format as compact plain text (no markdown syntax). */
export function formatText(result: TranscriptResult, opts: FormatOptions = {}): string {
  const timestamps = opts.timestamps ?? true;
  const showTone = opts.showTone ?? false; // plain text defaults to no tone noise
  const lines: string[] = [];
  for (const line of transcriptLines(result, true)) {
    const ts = timestamps ? `[${compactTime(line.start)}] ` : "";
    if (line.kind !== "speech") {
      lines.push(`${ts}${line.kind === "sound" ? line.text : silenceNote(line.seconds)}`);
      continue;
    }
    const text = line.segments
      .map((s) =>
        showTone && s.tone?.length ? `(${s.tone.join(", ")}) ${s.text}` : s.text,
      )
      .join(" ");
    lines.push(`${ts}${line.name}: ${text}`);
  }
  return lines.join("\n\n") + "\n";
}

/** Format as JSON (full structured result). */
export function formatJson(result: TranscriptResult): string {
  return JSON.stringify(result, null, 2);
}
