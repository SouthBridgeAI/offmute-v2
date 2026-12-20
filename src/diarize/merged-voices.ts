/**
 * Voices the ASR merged: two people its diarizer heard as one voice.
 *
 * offmute takes who-is-who across a recording from the ASR's voices (consistency.ts),
 * because the LLM's speaker labels only hold within one chunk. When the diarizer hears
 * two people as one (similar voices, a short call, a loud room), every line of both went
 * to one speaker, though the LLM had told them apart: in a two-person synthetic standup
 * AssemblyAI returned one 23-second utterance for Priya and Jay, whom Gemini labelled
 * line by line (offmute 0.3.0 testing, Nov 2026).
 *
 * The sign: inside one ASR voice, two of a chunk's labels that each live almost only in
 * that voice take turns like a conversation. Such a voice is split back into the LLM's
 * people before speakers are assigned, so every later step (mixed-line splitting,
 * consistency, naming) sees one voice per person. The parts are joined across chunks by
 * the minute neighbouring chunks share: both transcribe it, so the same words under
 * "Speaker A" in one chunk and "Speaker B" in the next make the two labels one person.
 * Where nothing joins a part, the largest part keeps the voice, as before.
 *
 * Calibrated on cached runs (Dec 2026): it fired on the standup and on one AMI meeting in
 * loud noise, where AssemblyAI folded part of one speaker into another's voice and the
 * LLM's second label was that speaker in 97% of its words; on 84 other runs of AMI
 * meetings and three real ones, nothing. Shared-minute links joined the same AMI speaker
 * in 28 of 29 label pairs across 11 chunk boundaries, including labels the LLM swapped.
 */
import type { AlignedSegment } from "../align/aligner.js";
import { tokenize } from "../align/normalize.js";
import type { TimestampedUtterance, TimestampedWord } from "../core/types.js";
import type { ParsedLlmSegment } from "../transcribe/llm-transcribe.js";
import { SOUND_SPEAKER } from "../transcribe/prompts.js";
import { isGenericLabel } from "./consistency.js";

/** A label within one chunk: the LLM's labels only name one person within one chunk. */
export interface ChunkLabel {
  chunk: number;
  label: string;
}

/** Two chunks' labels for one person, shown by the minute the chunks share. */
export interface LabelLink {
  earlier: ChunkLabel;
  later: ChunkLabel;
  /** Words of the shared minute the two labels' lines have in common. */
  words: number;
}

/** An ASR voice that held several people, and the voices it was split into. */
export interface SeparatedVoice {
  voice: string;
  /** Voice id → words of the transcript's lines it took; the largest keeps the original id. */
  parts: Record<string, number>;
}

export interface SeparationResult {
  utterances: TimestampedUtterance[];
  separated: SeparatedVoice[];
}

/** Lines of the shared minute pair up when their times come this close (seconds)… */
const LINK_TOLERANCE_SEC = 5;
/** …and at least this share of the shorter line's words is in the other. */
const LINK_MATCH = 0.5;
/** A later label links to the earlier label with at least this share of its matched words… */
const LINK_CLEAR = 0.7;
/** …and at least this many. */
const LINK_MIN_WORDS = 8;
/** Words a chunk's label needs inside a voice to count as one of the voice's people. */
const MIN_PERSON_WORDS = 15;
/** Share of a chunk label's words that must fall in one voice for the label to live there. */
const HOME_SHARE = 0.8;
/** Changes of label, among a voice's lines in one chunk, that make two labels two people:
 * the LLM came back to a label it had left. One person relabelled once (a name learned
 * mid-chunk) makes one change. On the cached runs, two labels living in one correct voice
 * never happened at all; two people merged into one voice made 2 changes or more, 2–3
 * when they spoke in blocks rather than to each other. */
const MIN_LABEL_CHANGES = 2;

interface SharedLine {
  label: string;
  start: number;
  end: number;
  words: string[];
}

/** Link each chunk's labels to the previous chunk's, from the minute both transcribed. Takes
 * every chunk's lines before the later chunk's copy of the shared minute is dropped. */
export function linkLabelsAcrossChunks(segments: ParsedLlmSegment[]): LabelLink[] {
  const byChunk: Record<number, ParsedLlmSegment[]> = {};
  for (const s of segments) {
    if (s.chunkIndex !== undefined) (byChunk[s.chunkIndex] ??= []).push(s);
  }
  const shared = (lines: ParsedLlmSegment[], from: number, to: number): SharedLine[] =>
    lines
      .filter((s) => s.endSec > from && s.startSec < to)
      .map((s) => ({
        label: s.speaker,
        start: s.startSec,
        end: s.endSec,
        words: tokenize(s.text).map((t) => t.norm),
      }))
      .filter((l) => l.words.length > 0);
  const links: LabelLink[] = [];
  for (const [key, later] of Object.entries(byChunk)) {
    const chunk = Number(key);
    const earlier = byChunk[chunk - 1];
    if (!earlier) continue;
    // The minute both chunks heard: from the later chunk's audio start to the earlier's end.
    const from = later[0]!.chunkStart ?? Math.min(...later.map((s) => s.startSec));
    const to = earlier[0]!.chunkEnd ?? Math.max(...earlier.map((s) => s.endSec));
    const theirs = shared(earlier, from, to);
    const votes: Record<string, Record<string, number>> = {};
    for (const b of shared(later, from, to)) {
      for (const a of theirs) {
        if (a.end + LINK_TOLERANCE_SEC < b.start || b.end + LINK_TOLERANCE_SEC < a.start)
          continue;
        const left: Record<string, number> = {};
        for (const w of a.words) left[w] = (left[w] ?? 0) + 1;
        let common = 0;
        for (const w of b.words) {
          if (left[w]) {
            left[w]--;
            common++;
          }
        }
        if (common < LINK_MATCH * Math.min(a.words.length, b.words.length)) continue;
        const tally = (votes[b.label] ??= {});
        tally[a.label] = (tally[a.label] ?? 0) + common;
      }
    }
    for (const [label, tally] of Object.entries(votes)) {
      const ranked = Object.entries(tally).sort((x, y) => y[1] - x[1]);
      const [match, words] = ranked[0]!;
      const total = ranked.reduce((n, [, w]) => n + w, 0);
      if (words >= LINK_MIN_WORDS && words / total >= LINK_CLEAR) {
        links.push({
          earlier: { chunk: chunk - 1, label: match },
          later: { chunk, label },
          words,
        });
      }
    }
  }
  return links;
}

interface Line {
  seg: AlignedSegment;
  /** `${chunk}|${label}`: one of the LLM's people in one chunk. */
  key: string;
  chunk: number;
  voice: string;
  words: number;
}

/** A line of a split voice and the voice it now belongs to. */
interface RoutedLine {
  start: number;
  end: number;
  voice: string;
  to: string;
}

/** Consecutive words of one utterance that belong to the same voice. */
interface VoiceRun {
  speaker: string;
  words: TimestampedWord[];
}

/** Split ASR voices that hold several of the LLM's people (see the top of this file).
 * Returns the utterances to assign speakers by: unchanged when no voice was merged. */
export function separateMergedVoices(
  segments: AlignedSegment[],
  utterances: TimestampedUtterance[],
  links: LabelLink[],
): SeparationResult {
  // The LLM's spoken lines, each in the voice it overlaps most (as consistency assigns
  // them). Gap-filled lines carry the ASR's own voice ids, sounds belong to no one, and
  // "Unknown" is the LLM saying it can't tell: none of them is evidence of a person.
  const lines: Line[] = [];
  for (const seg of segments) {
    if (
      seg.chunkIndex === undefined ||
      seg.timingSource === "timestamped" ||
      seg.speaker === SOUND_SPEAKER ||
      /^unknown$/i.test(seg.speaker.trim())
    )
      continue;
    const words = tokenize(seg.text).length;
    if (!words) continue;
    let voice = "";
    let best = 0;
    for (const u of utterances) {
      const ov = Math.min(seg.end, u.end) - Math.max(seg.start, u.start);
      if (ov > best) {
        best = ov;
        voice = u.speaker;
      }
    }
    if (voice) {
      lines.push({
        seg,
        key: `${seg.chunkIndex}|${seg.speaker}`,
        chunk: seg.chunkIndex,
        voice,
        words,
      });
    }
  }

  // Where each chunk label lives: the voice holding most of its words, if enough of them.
  const wordsIn: Record<string, Record<string, number>> = {};
  const chunkOf: Record<string, number> = {};
  for (const l of lines) {
    const t = (wordsIn[l.key] ??= {});
    t[l.voice] = (t[l.voice] ?? 0) + l.words;
    chunkOf[l.key] = l.chunk;
  }
  const home: Record<string, string> = {};
  for (const [key, byVoice] of Object.entries(wordsIn)) {
    const total = Object.values(byVoice).reduce((n, w) => n + w, 0);
    for (const [voice, w] of Object.entries(byVoice)) {
      if (w >= MIN_PERSON_WORDS && w / total >= HOME_SHARE) home[key] = voice;
    }
  }

  // A voice is merged in a chunk when two or more labels living in it take turns.
  const turns: Record<string, Line[]> = {};
  for (const l of lines) {
    if (home[l.key] === l.voice) (turns[`${l.voice}|${l.chunk}`] ??= []).push(l);
  }
  const splitChunks: Record<string, Set<number>> = {};
  for (const group of Object.values(turns)) {
    if (new Set(group.map((l) => l.key)).size < 2) continue;
    group.sort((x, y) => x.seg.start - y.seg.start);
    let changes = 0;
    for (let i = 1; i < group.length; i++) {
      if (group[i]!.key !== group[i - 1]!.key) changes++;
    }
    if (changes >= MIN_LABEL_CHANGES) {
      (splitChunks[group[0]!.voice] ??= new Set()).add(group[0]!.chunk);
    }
  }
  if (Object.keys(splitChunks).length === 0) return { utterances, separated: [] };

  const routed: RoutedLine[] = [];
  const separated: SeparatedVoice[] = [];
  for (const [voice, split] of Object.entries(splitChunks)) {
    // This voice's people, joined into persons by the evidence, without ever joining two
    // labels of a chunk where they took turns: the LLM told those two apart.
    const units = Object.keys(home).filter((k) => home[k] === voice);
    const size: Record<string, number> = {};
    const members: Record<string, string[]> = {};
    const personOf: Record<string, string> = {};
    for (const k of units) {
      size[k] = wordsIn[k]![voice]!;
      members[k] = [k];
      personOf[k] = k;
    }
    const join = (a: string, b: string): void => {
      const pa = personOf[a]!;
      const pb = personOf[b]!;
      if (pa === pb) return;
      const clash = members[pa]!.some(
        (x) =>
          split.has(chunkOf[x]!) && members[pb]!.some((y) => chunkOf[y] === chunkOf[x]),
      );
      if (clash) return;
      for (const y of members[pb]!) personOf[y] = pa;
      members[pa]!.push(...members[pb]!);
      delete members[pb];
    };
    // 1. The minute neighbouring chunks share, the strongest evidence.
    for (const l of [...links].sort((x, y) => y.words - x.words)) {
      const a = `${l.earlier.chunk}|${l.earlier.label}`;
      const b = `${l.later.chunk}|${l.later.label}`;
      if (personOf[a] && personOf[b]) join(a, b);
    }
    // 2. A name the LLM gave in several chunks.
    const byName: Record<string, string> = {};
    for (const k of units) {
      const name = k.slice(k.indexOf("|") + 1);
      if (isGenericLabel(name)) continue;
      if (byName[name]) join(byName[name]!, k);
      else byName[name] = k;
    }
    // 3. The LLM's labels, generic ones too, where no minute was shared by both people (they
    // didn't speak in it): the same label in two chunks is more often one person than two
    // (on AMI meetings Gemini swapped labels at 1 of 13 chunk boundaries). Most words first.
    const labelWords = (p: string): Record<string, number> => {
      const t: Record<string, number> = {};
      for (const k of members[p]!) {
        const label = k.slice(k.indexOf("|") + 1);
        t[label] = (t[label] ?? 0) + size[k]!;
      }
      return t;
    };
    const people = Object.keys(members);
    const pairs: { a: string; b: string; shared: number }[] = [];
    for (let i = 0; i < people.length; i++) {
      const a = labelWords(people[i]!);
      for (let j = i + 1; j < people.length; j++) {
        const b = labelWords(people[j]!);
        let shared = 0;
        for (const [label, n] of Object.entries(a)) shared += Math.min(n, b[label] ?? 0);
        if (shared > 0) pairs.push({ a: people[i]!, b: people[j]!, shared });
      }
    }
    for (const p of pairs.sort((x, y) => y.shared - x.shared)) join(p.a, p.b);
    // 4. What's left from chunks where nobody took turns goes with the voice's largest person,
    // as all of the voice's lines did before. What's left from a chunk where they did stays a
    // person of its own, rather than a guess at who it is.
    const wordsOf = (p: string): number => members[p]!.reduce((n, k) => n + size[k]!, 0);
    for (const p of Object.keys(members).sort((x, y) => wordsOf(y) - wordsOf(x))) {
      if (!members[p] || members[p]!.some((k) => split.has(chunkOf[k]!))) continue;
      const largest = Object.keys(members)
        .filter((q) => q !== p)
        .sort((x, y) => wordsOf(y) - wordsOf(x))[0];
      if (largest) join(largest, p);
    }
    const persons = Object.keys(members).sort((x, y) => wordsOf(y) - wordsOf(x));
    if (persons.length < 2) continue;
    const idOf: Record<string, string> = {};
    const parts: Record<string, number> = {};
    persons.forEach((p, i) => {
      idOf[p] = i === 0 ? voice : `${voice}#${i + 1}`;
      parts[idOf[p]!] = wordsOf(p);
    });
    for (const l of lines) {
      if (l.voice !== voice) continue;
      // A label that doesn't live here (a line the voices disagree on) stays with the voice.
      const to = home[l.key] === voice ? idOf[personOf[l.key]!]! : voice;
      routed.push({ start: l.seg.start, end: l.seg.end, voice, to });
    }
    separated.push({ voice, parts });
  }
  if (separated.length === 0) return { utterances, separated: [] };

  // Cut each split voice's utterances where its words change person. A word takes the
  // person of the routed line it falls in; a word in no routed line (one the LLM didn't
  // transcribe) takes the person of the nearest word that is in one.
  const splitVoices = new Set(separated.map((s) => s.voice));
  const out: TimestampedUtterance[] = [];
  for (const u of utterances) {
    if (!splitVoices.has(u.speaker) || !u.words?.length) {
      out.push(u);
      continue;
    }
    const words = u.words;
    const mine = routed.filter(
      (r) => r.voice === u.speaker && r.end >= u.start && r.start <= u.end,
    );
    const owner = words.map((w) => {
      const mid = (w.start + w.end) / 2;
      return mine.find((r) => r.start <= mid && mid <= r.end)?.to;
    });
    const runs: VoiceRun[] = [];
    words.forEach((w, i) => {
      let speaker = owner[i];
      for (let d = 1; !speaker && d < words.length; d++) {
        const before = i - d >= 0 ? owner[i - d] : undefined;
        const after = i + d < words.length ? owner[i + d] : undefined;
        if (before && after) {
          // Both sides are this far in words: the nearer in time wins.
          speaker =
            w.start - words[i - d]!.end <= words[i + d]!.start - w.end ? before : after;
        } else speaker = before ?? after;
      }
      speaker ??= u.speaker;
      const last = runs[runs.length - 1];
      if (last && last.speaker === speaker) last.words.push(w);
      else runs.push({ speaker, words: [w] });
    });
    for (const r of runs) {
      out.push({
        start: r.words[0]!.start,
        end: r.words[r.words.length - 1]!.end,
        speaker: r.speaker,
        text: r.words.map((w) => w.text).join(" "),
        confidence: u.confidence,
        words: r.words,
      });
    }
  }
  return { utterances: out, separated };
}
