/**
 * Naming the voices offmute couldn't, the way meeting-diary does: for each, the longest
 * things it said, each with the line before and after, then "Who is Speaker A?". The CLI
 * asks only when someone is at the keyboard; answers are saved as `offmute-v2 rename` saves
 * them, so the transcripts are rewritten and a re-run keeps the names.
 */
import chalk from "chalk";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Segment, SpeakerInfo, TranscriptResult } from "../core/types.js";
import { compactTime } from "../finalize/format.js";
import { hasSpeech } from "../align/normalize.js";
import { formatDuration } from "../utils/time.js";
import { applyNames, saveRenamed, type RenameTarget } from "./rename.js";

/** The label offmute gives a voice it couldn't name. */
const GENERIC = /^Speaker [A-Z]$/;

/** A speaker still under the label offmute gave it ("Speaker A"). */
export const isUnnamed = (sp: SpeakerInfo) => !sp.name || GENERIC.test(sp.name);

/** A line of the transcript: where it is (its index in `segments`), who said it, when, and
 * what. */
export interface SampleLine {
  index: number;
  speaker: string;
  start: number;
  text: string;
}

/** One of the longest things a speaker said, with the nearest line another voice said just
 * before and after it. */
export interface SpeakerSample {
  line: SampleLine;
  before?: SampleLine;
  after?: SampleLine;
}

/** How far from a sample another voice's line can be and still be shown as its context. */
const CONTEXT_SEC = 30;

const lineOf = (s: Segment, index: number): SampleLine => ({
  index,
  speaker: s.speaker,
  start: s.start,
  text: s.text,
});

/**
 * The `n` longest things `speakerId` said (longest text, as meeting-diary picks them), in
 * the order they were said. Each comes with the nearest line another voice said within 30 s
 * before and after it: what it was answering, and who answered.
 */
export function speakerSamples(
  result: TranscriptResult,
  speakerId: string,
  n = 3,
): SpeakerSample[] {
  const segs = result.segments;
  // Samples and their context are things people said, not lines that are only a note.
  const picked = segs
    .map((seg, i) => ({ seg, i }))
    .filter(({ seg }) => seg.speaker === speakerId && hasSpeech(seg.text))
    .sort((a, b) => b.seg.text.length - a.seg.text.length)
    .slice(0, n)
    .sort((a, b) => a.i - b.i);
  return picked.map(({ seg, i }) => {
    let before: SampleLine | undefined;
    for (let j = i - 1; j >= 0 && seg.start - segs[j]!.end <= CONTEXT_SEC; j--) {
      if (segs[j]!.speaker !== speakerId && hasSpeech(segs[j]!.text)) {
        before = lineOf(segs[j]!, j);
        break;
      }
    }
    let after: SampleLine | undefined;
    for (let j = i + 1; j < segs.length && segs[j]!.start - seg.end <= CONTEXT_SEC; j++) {
      if (segs[j]!.speaker !== speakerId && hasSpeech(segs[j]!.text)) {
        after = lineOf(segs[j]!, j);
        break;
      }
    }
    return { line: lineOf(seg, i), before, after };
  });
}

/** What asking needs: somewhere to print, and a question that returns the answer, or null
 * when the person stops (Ctrl-C, Ctrl-D). `terminalAsker` is the terminal's. */
export interface Asker {
  print(line: string): void;
  ask(question: string): Promise<string | null>;
}

/** Words on one line, cut to `max` characters. */
function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/**
 * Ask who each unnamed speaker in `result` is, the one who talked most first: their longest
 * lines, the names known so far, then the question. Enter keeps the label. Stopping (Ctrl-C,
 * Ctrl-D) asks nothing more, and the answers so far stand. `unplaced`: names given with
 * `--speakers` that no voice has yet, shown as hints.
 */
export async function askNames(
  result: TranscriptResult,
  io: Asker,
  unplaced: string[] = [],
): Promise<{ names: Map<string, string>; stopped: boolean }> {
  const names = new Map<string, string>();
  const nameOf = (id: string) =>
    names.get(id) ?? result.speakers.find((sp) => sp.id === id)?.name ?? id;
  const show = (l: SampleLine, main: boolean) => {
    const at = compactTime(l.start);
    return main
      ? `  ${chalk.cyan("▸")} ${chalk.dim(at)}  ${chalk.bold(`${nameOf(l.speaker)}:`)} ${clip(l.text, 280)}`
      : chalk.dim(`    ${at}  ${nameOf(l.speaker)}: ${clip(l.text, 140)}`);
  };
  for (const sp of result.speakers.filter(isUnnamed)) {
    const lines = result.segments.filter((s) => s.speaker === sp.id);
    const talk =
      sp.talkTime ?? lines.reduce((sec, s) => sec + Math.max(0, s.end - s.start), 0);
    io.print("");
    io.print(
      `${chalk.bold(sp.id)}${chalk.dim(` · ${formatDuration(Math.round(talk))} of talk · ${lines.length} line${lines.length === 1 ? "" : "s"}`)}`,
    );
    const named = result.speakers
      .filter((o) => o.id !== sp.id)
      .map((o) => ({ id: o.id, name: names.get(o.id) ?? o.name }))
      .filter((o) => o.name && o.name !== o.id && !GENERIC.test(o.name))
      .map((o) => `${o.id} → ${o.name}`);
    if (named.length > 0) io.print(chalk.dim(`  named so far: ${named.join(" · ")}`));
    const given = new Set(names.values());
    const hints = unplaced.filter((n) => !given.has(n));
    if (hints.length > 0)
      io.print(chalk.dim(`  names you gave that no voice has yet: ${hints.join(", ")}`));
    // One excerpt in transcript order: samples close together share their context lines, so
    // each line shows once, and a gap marks where lines are left out.
    const shown = new Map<number, { line: SampleLine; main: boolean }>();
    for (const sample of speakerSamples(result, sp.id)) {
      for (const l of [sample.before, sample.after]) {
        if (l) shown.set(l.index, { line: l, main: false });
      }
      shown.set(sample.line.index, { line: sample.line, main: true });
    }
    let prev = -2;
    for (const [index, { line, main }] of [...shown].sort(([a], [b]) => a - b)) {
      if (index > prev + 1) io.print("");
      io.print(show(line, main));
      prev = index;
    }
    io.print("");
    const answer = await io.ask(
      `  ${chalk.bold(`Who is ${sp.id}?`)} ${chalk.dim("(Enter keeps the label)")} ${chalk.cyan("›")} `,
    );
    if (answer === null) return { names, stopped: true };
    const name = answer.replace(/\s+/g, " ").trim();
    if (name) names.set(sp.id, name);
  }
  return { names, stopped: false };
}

/** A file whose unnamed speakers to ask about, and where its transcript is saved. */
export interface NamingTarget extends RenameTarget {
  /** The file's name, shown above its questions when there are several. */
  label: string;
  /** Names given with --speakers that no voice has. */
  unplaced: string[];
  /** The formats its run wrote, rewritten with the names. */
  formats: string[];
  mdStyle?: "merged" | "turns";
}

/**
 * Ask who the voices offmute couldn't name are, file by file, and save each file's answers:
 * the transcripts rewritten and the names kept for re-runs, as `offmute-v2 rename` does.
 * Stopping keeps the answers given so far and asks nothing more.
 */
export async function nameUnnamedSpeakers(
  targets: NamingTarget[],
  io: Asker,
): Promise<void> {
  const pending = targets.filter((t) => t.result.speakers.some(isUnnamed));
  if (pending.length === 0) return;
  const voices = pending.reduce(
    (n, t) => n + t.result.speakers.filter(isUnnamed).length,
    0,
  );
  io.print("");
  io.print(
    `${chalk.magenta("◆")} ${chalk.bold(voices === 1 ? "1 voice has no name yet" : `${voices} voices have no name yet`)}${chalk.dim(" · each one's longest lines are below: type who it is, or press Enter to keep the label")}`,
  );
  for (const t of pending) {
    if (pending.length > 1) io.print(`\n${chalk.cyan("▌")} ${chalk.bold(t.label)}`);
    const { names, stopped } = await askNames(t.result, io, t.unplaced);
    if (names.size > 0) {
      const { renamed } = applyNames(t.result, names);
      const written = saveRenamed(t, renamed, { formats: t.formats, mdStyle: t.mdStyle });
      io.print("");
      for (const r of renamed)
        io.print(`  ${chalk.green("✓")} ${r.from} → ${chalk.bold(r.to)}`);
      const files = written.map((f) => basename(f)).join(" · ");
      io.print(chalk.dim(`    rewrote ${files}`));
    }
    if (stopped) {
      io.print(
        chalk.dim(
          "\n  stopped asking · the rest keep their labels; offmute-v2 rename names them any time",
        ),
      );
      return;
    }
  }
}

/** Questions in the terminal. Ctrl-C and Ctrl-D end the questions, not the program: the
 * transcripts are written already. `close` when done, so stdin lets the process exit. */
export function terminalAsker(): Asker & { close(): void } {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController();
  rl.on("SIGINT", () => stop.abort());
  rl.on("close", () => stop.abort());
  return {
    print: (line) => process.stdout.write(`${line}\n`),
    async ask(question) {
      if (stop.signal.aborted) return null;
      try {
        return await rl.question(question, { signal: stop.signal });
      } catch {
        process.stdout.write("\n");
        return null;
      }
    },
    close: () => rl.close(),
  };
}
