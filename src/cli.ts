#!/usr/bin/env node
/**
 * offmute-v2 CLI entry point.
 *
 * `offmute-v2 <inputs...> [options]` transcribes one or more files, or every media file in a
 * folder (default command); subcommands:
 *   models — the model matrix and what your keys unlock
 *   doctor — environment + key + API health check
 */
import { Command, Option } from "commander";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, basename, resolve } from "node:path";
import { transcribe, preflight, estimateRun } from "./core/pipeline.js";
import { DEFAULT_TRANSCRIBE_MODEL, PRO_TRANSCRIBE_MODEL } from "./core/models.js";
import type { DoneEvent, PlanEvent } from "./core/progress.js";
import {
  deriveIntermediatesDir,
  type Pass,
  type PipelineOptions,
} from "./core/config.js";
import { probe } from "./audio/ffmpeg.js";
import { expandInputs, outputClashes } from "./commands/inputs.js";
import { runModels } from "./commands/models.js";
import { runDoctor } from "./commands/doctor.js";
import { runStats } from "./commands/stats.js";
import { runRename } from "./commands/rename.js";
import { runWatch } from "./commands/watch.js";
import { notify } from "./utils/notify.js";
import { formatDuration } from "./utils/time.js";
import {
  configureUi,
  uiActive,
  finishUi,
  onProgress,
  banner,
  batchPlan,
  fileHeader,
  batchSummary,
  outputsBlock,
  tipsBlock,
  starFooter,
  errorBlock,
  type BatchEntry,
} from "./utils/ui.js";
import { maybeFirstRunCheck } from "./commands/first-run.js";
import {
  isUnnamed,
  nameUnnamedSpeakers,
  terminalAsker,
  type NamingTarget,
} from "./commands/label.js";
import type { TranscriptResult } from "./core/types.js";

let packageVersion = "0.0.0";
try {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf-8"));
  packageVersion = pkg.version;
} catch {
  // ignore — dev mode
}

const program = new Command();

program
  .name("offmute-v2")
  .description(
    "Diarized meeting transcription with multimodal LLMs + timestamped alignment.",
  )
  .version(packageVersion);

interface TranscribeCliOpts {
  output?: string;
  intermediates?: string;
  instructions?: string;
  passes?: string;
  chunkSeconds: string;
  overlapSeconds: string;
  concurrency: string;
  screenshots: string;
  formats?: string;
  mdStyle?: "merged" | "turns";
  summary: boolean;
  speakers?: string;
  level: string;
  identify?: "dual" | "single";
  model?: string;
  pro: boolean;
  reasoner?: string;
  timestamped?: "assemblyai" | "elevenlabs" | "whisper-groq" | "none";
  language?: string;
  force: boolean;
  zeroStorage: boolean;
  onlyChunk?: string;
  saveIntermediates: boolean;
  progress: boolean;
  llmLog: boolean;
  logLevel: string;
  notify: boolean;
  interactive: boolean;
  notes: boolean;
}

/** A file this call transcribed, with what came of it. */
interface Transcribed {
  input: string;
  result: TranscriptResult;
}

/** Contextual next-step suggestions based on how THIS call actually went. */
function buildTips(
  runs: Transcribed[],
  opts: TranscribeCliOpts,
  plan: PlanEvent | undefined,
): string[] {
  const tips: string[] = [];
  const unnamed = runs.filter((r) => r.result.speakers.some(isUnnamed));
  if (unnamed.length > 0 && !opts.speakers) {
    const first = unnamed[0]!;
    const generic = first.result.speakers.filter(isUnnamed);
    const retcon = `offmute-v2 rename "${first.input}" "${generic[0]!.id}=Name"`;
    tips.push(
      runs.length === 1
        ? `${generic.length} speaker(s) stayed generic — retcon instantly: ${retcon}, or pass --speakers "Alice,Bob" next time`
        : `${unnamed.length} of ${runs.length} files kept generic speaker names — retcon one instantly: ${retcon}`,
    );
  }
  const unasked = plan?.notAsked ?? [];
  if (unasked.length > 0) {
    const fixes = [
      unasked.some((p) => p.role === "timing") && "--timestamped assemblyai",
      unasked.some((p) => p.role === "text") &&
        "--reasoner gemini-flash-latest --identify single",
    ].filter(Boolean);
    tips.push(
      `zero storage can't ask ${unasked.map((p) => p.name).join(" or ")} to keep nothing; ${fixes.join(" ")} keeps the whole run on providers it can ask`,
    );
  }
  if (!opts.formats && !opts.summary) {
    tips.push("want a shareable page and action items? --formats md,html --summary");
  }
  if (!opts.instructions) {
    tips.push(
      'nudge the ear with --instructions, e.g. "the host is Alice; spell it Xiao, not Shao"',
    );
  }
  return tips.slice(0, 2);
}

/** A friendlier hint for the most common failure shapes. */
function errorHint(msg: string): string | undefined {
  if (/Invalid data found|ffprobe exited/.test(msg))
    return "that file doesn't look like readable media — is it actually audio/video?";
  if (/not found in PATH|ffmpeg\/ffprobe/.test(msg))
    return "install ffmpeg first: brew install ffmpeg (macOS) or apt install ffmpeg";
  if (/API_KEY/.test(msg))
    return "run `offmute-v2 doctor` to see which keys are set and working";
  if (/fetch failed|ENOTFOUND|ECONNRESET/.test(msg))
    return "network hiccup — just re-run; everything finished so far is cached";
  if (/Input file not found/.test(msg))
    return "check the path (tab-completion is your friend)";
  if (/no media files in/.test(msg))
    return "a folder gives offmute its audio and video files (.mp4, .mov, .m4a, .mp3, .wav…); name other files directly";
  if (/write over each other's transcript/.test(msg))
    return "transcribe one of them on its own, or give it another name";
  return undefined;
}

/** The files `paths` name. Anything wrong with them stops the call before anything runs: a
 * path that isn't there, a folder with no media, or two files that would write the same
 * transcript. */
function filesToTranscribe(paths: string[], outputDir: string | undefined): string[] {
  const { files, missing, empty } = expandInputs(paths);
  const problems = [
    ...(missing.length > 0 ? [`Input file not found: ${missing.join(", ")}`] : []),
    ...empty.map((dir) => `no media files in ${dir}`),
    ...outputClashes(files, outputDir).map(
      ([a, b]) =>
        `${a} and ${b} would write over each other's transcript (both are named ${basename(a, extname(a))})`,
    ),
  ];
  if (problems.length > 0) throw new Error(problems.join("\n  "));
  return files;
}

/** The pipeline's options for one file of this call. With several files, `-i` names the
 * folder their caches go in, one each: a shared cache would make each file throw away the
 * last one's work, and could hand a video's keyframes to the next file. */
function pipelineOptions(
  input: string,
  opts: TranscribeCliOpts,
  many: boolean,
): PipelineOptions {
  let level = parseInt(opts.level, 10) as 1 | 2 | 3;
  // Providing known speakers means the user wants names — implies the identify pass.
  if (opts.speakers && level < 3) level = 3;
  return {
    input,
    outputDir: opts.output, // undefined → defaults to the input file's directory
    intermediatesDir:
      many && opts.intermediates
        ? deriveIntermediatesDir(input, opts.intermediates)
        : opts.intermediates,
    instructions: opts.instructions,
    passes: opts.passes?.split(",") as Pass[] | undefined,
    chunkDurationSec: parseInt(opts.chunkSeconds, 10),
    chunkOverlapSec: parseInt(opts.overlapSeconds, 10),
    concurrency: parseInt(opts.concurrency, 10),
    screenshotCount: parseInt(opts.screenshots, 10),
    formats: opts.formats
      ? (opts.formats.split(",") as ("srt" | "md" | "json" | "txt" | "html")[])
      : undefined, // undefined → defaults to ["md"]
    mdStyle: opts.mdStyle,
    notes: opts.notes,
    summary: opts.summary,
    knownSpeakers: opts.speakers
      ? opts.speakers
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined,
    diarizationLevel: level,
    identifyMode: opts.identify,
    model: opts.pro ? PRO_TRANSCRIBE_MODEL : opts.model,
    reasoner: opts.reasoner,
    timestampedProvider: opts.timestamped,
    language: opts.language,
    zeroStorage: opts.zeroStorage,
    force: opts.force,
    onlyChunk: opts.onlyChunk ? parseInt(opts.onlyChunk, 10) : undefined,
    saveIntermediates: opts.saveIntermediates,
    showProgress: opts.progress,
    llmLog: opts.llmLog,
    logLevel: opts.logLevel as "debug" | "info" | "warn" | "error",
  };
}

/** Whether to ask who the voices offmute couldn't name are: someone is at the keyboard, the
 * run names speakers (level 3, the default), and --no-interactive wasn't given. */
function canAsk(opts: TranscribeCliOpts): boolean {
  const level = opts.speakers ? 3 : parseInt(opts.level, 10);
  return (
    opts.interactive &&
    level >= 3 &&
    process.stdin.isTTY === true &&
    process.stdout.isTTY === true
  );
}

/** Voices in `runs` offmute couldn't name, when it will ask about them. */
function voicesToName(runs: Transcribed[], opts: TranscribeCliOpts): number {
  if (!canAsk(opts)) return 0;
  return runs.reduce((n, r) => n + r.result.speakers.filter(isUnnamed).length, 0);
}

/** Ask who the voices offmute couldn't name are, and rewrite each file's transcript with the
 * answers, as `offmute-v2 rename` would. Asked once every file has run, so a batch never
 * stops halfway to wait for someone. */
async function askForNames(
  runs: Transcribed[],
  opts: TranscribeCliOpts,
  many: boolean,
): Promise<void> {
  const targets: NamingTarget[] = runs.map(({ input, result }) => {
    const o = pipelineOptions(input, opts, many);
    const placed = new Set(result.speakers.map((sp) => sp.name));
    return {
      label: basename(input),
      result,
      outDir: o.outputDir ?? dirname(resolve(input)),
      base: basename(input, extname(input)),
      jsonPath: join(o.intermediatesDir ?? deriveIntermediatesDir(input), "result.json"),
      unplaced: (o.knownSpeakers ?? []).filter((name) => !placed.has(name)),
      formats: o.formats ?? ["md"],
      mdStyle: o.mdStyle,
    };
  });
  const io = terminalAsker();
  try {
    await nameUnnamedSpeakers(targets, io);
  } finally {
    io.close();
  }
}

interface FileRun extends Transcribed {
  plan?: PlanEvent;
  done?: DoneEvent;
}

/** Transcribe one file, drawing its progress and keeping its plan and done events. Events
 * that arrive after it settles (a failed file's ASR finishing in the background) are
 * dropped, so they can't land in the next file's display. */
async function runFile(options: PipelineOptions): Promise<FileRun> {
  let open = true;
  let plan: PlanEvent | undefined;
  let done: DoneEvent | undefined;
  try {
    const result = await transcribe({
      ...options,
      onProgress: (e) => {
        if (!open) return;
        if (e.type === "plan") plan = e;
        if (e.type === "done") done = e;
        onProgress(e);
      },
    });
    return { input: options.input, result, plan, done };
  } finally {
    open = false;
  }
}

/** "3 segments", "1 speaker" */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "212 segments · 2 speakers · 15m 38s of audio · ~$0.28 · 1m 15s" */
function resultLine(run: FileRun): string {
  const cost =
    run.done?.costUsd !== undefined ? ` · ~$${run.done.costUsd.toFixed(2)}` : "";
  const wall = run.done ? ` · ${formatDuration(Math.round(run.done.wallMs / 1000))}` : "";
  return `${plural(run.result.segments.length, "segment")} · ${plural(run.result.speakers.length, "speaker")} · ${formatDuration(Math.round(run.result.metadata.duration))} of audio${cost}${wall}`;
}

/** Transcribe everything `paths` names. Returns how many files failed. */
async function runTranscribe(paths: string[], opts: TranscribeCliOpts): Promise<number> {
  const files = filesToTranscribe(paths, opts.output);
  // Pretty renderer: TTY runs only; debug logs and piped output stay plain.
  const pretty =
    process.stdout.isTTY === true && opts.progress && opts.logLevel !== "debug";
  configureUi({ enabled: pretty, many: files.length > 1 });
  if (files.length > 1) return runMany(files, opts, pretty);
  await runOne(files[0]!, opts, pretty);
  return 0;
}

async function runOne(
  file: string,
  opts: TranscribeCliOpts,
  pretty: boolean,
): Promise<void> {
  banner(packageVersion, basename(file));
  if (pretty) maybeFirstRunCheck(packageVersion);
  const t0 = Date.now();
  const run = await runFile(pipelineOptions(file, opts, false));
  finishUi();
  const toName = voicesToName([run], opts);
  // A run long enough to walk away from earns a ping when it's back, before any question
  // waits for an answer.
  if (opts.notify && Date.now() - t0 > 120_000) {
    const cost =
      run.done?.costUsd !== undefined ? ` · ~$${run.done.costUsd.toFixed(2)}` : "";
    notify(
      "offmute-v2",
      `${basename(file)} transcribed — ${run.result.segments.length} segments${cost}${toName > 0 ? ` · ${plural(toName, "voice")} to name` : ""}`,
    );
  }
  if (toName > 0) await askForNames([run], opts, false);
  if (pretty) {
    outputsBlock(run.done?.outputs ?? [], resultLine(run));
    tipsBlock(buildTips([run], opts, run.plan));
    starFooter();
    process.stdout.write("\n");
  } else {
    console.log(`Done. ${run.result.segments.length} segments.`);
  }
}

/** Each file's length in seconds, or null when it has no audio offmute can read (ffprobe
 * can't open it, or it has no audio stream). Eight at a time. */
async function audioLengths(files: string[]): Promise<(number | null)[]> {
  const lengths: (number | null)[] = [];
  for (let i = 0; i < files.length; i += 8) {
    const batch = files.slice(i, i + 8).map((f) =>
      probe(f).then(
        (p) => (p.hasAudio && p.duration > 0 ? p.duration : null),
        () => null,
      ),
    );
    lengths.push(...(await Promise.all(batch)));
  }
  return lengths;
}

/**
 * Several files, one after another: each already sends its chunks several at a time, and
 * runs in one process share offmute's cost receipt, so two at once would mix their costs.
 * A file that fails is reported and the rest go on. Returns how many failed.
 */
async function runMany(
  files: string[],
  opts: TranscribeCliOpts,
  pretty: boolean,
): Promise<number> {
  const t0 = Date.now();
  // A missing key or ffmpeg would fail every file the same way: stop before the first.
  await preflight(pipelineOptions(files[0]!, opts, true));
  const lengths = await audioLengths(files);
  const unreadable = files.filter((_, i) => lengths[i] === null).map((f) => basename(f));
  let estimateUsd = 0;
  let audioSec = 0;
  files.forEach((file, i) => {
    const sec = lengths[i];
    if (sec == null) return;
    audioSec += sec;
    estimateUsd += estimateRun(pipelineOptions(file, opts, true), sec).totalUsd;
  });
  banner(packageVersion, `${files.length} files`);
  if (pretty) maybeFirstRunCheck(packageVersion);
  batchPlan(audioSec, estimateUsd, unreadable);
  if (!pretty) {
    console.log(
      `${files.length} files · ${formatDuration(Math.round(audioSec))} of audio · ~$${estimateUsd.toFixed(2)} estimated${unreadable.length > 0 ? ` · no audio offmute can read, left out: ${unreadable.join(", ")}` : ""}`,
    );
  }

  const entries: BatchEntry[] = [];
  const transcribed: Transcribed[] = [];
  let plan: PlanEvent | undefined;
  let spentUsd = 0;
  let transcribedSec = 0;
  // Files are numbered among those that run: the unreadable ones were left out above.
  const runnable = files.length - unreadable.length;
  let n = 0;
  for (const [i, file] of files.entries()) {
    const name = basename(file);
    if (lengths[i] == null) {
      entries.push({ name, error: "has no audio offmute can read" });
      continue;
    }
    n++;
    if (pretty) fileHeader(n, runnable, name);
    else console.log(`\n[${n}/${runnable}] ${file}`);
    try {
      const run = await runFile(pipelineOptions(file, opts, true));
      plan ??= run.plan;
      spentUsd += run.done?.costUsd ?? 0;
      transcribedSec += run.result.metadata.duration;
      transcribed.push(run);
      entries.push({ name, outputs: run.done?.outputs ?? [] });
      if (pretty) outputsBlock(run.done?.outputs ?? [], resultLine(run));
      else console.log(`Done. ${run.result.segments.length} segments.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      entries.push({ name, error: msg });
      if (pretty) errorBlock(msg, errorHint(msg));
      else console.error(`✗ ${msg}`);
    }
  }
  finishUi();

  const failed = entries.filter((e) => e.error);
  const totals = `${formatDuration(Math.round(transcribedSec))} of audio · ~$${spentUsd.toFixed(2)} · ${formatDuration(Math.round((Date.now() - t0) / 1000))}`;
  const toName = voicesToName(transcribed, opts);
  if (opts.notify && Date.now() - t0 > 120_000) {
    notify(
      "offmute-v2",
      `${files.length - failed.length} of ${files.length} files transcribed${failed.length > 0 ? `, ${failed.length} failed` : ""} · ~$${spentUsd.toFixed(2)}${toName > 0 ? ` · ${plural(toName, "voice")} to name` : ""}`,
    );
  }
  if (toName > 0) await askForNames(transcribed, opts, true);
  if (pretty) {
    batchSummary(entries, totals);
    if (transcribed.length > 0) tipsBlock(buildTips(transcribed, opts, plan));
    starFooter();
    process.stdout.write("\n");
  } else {
    console.log(
      `\nDone: ${files.length - failed.length} of ${files.length} files transcribed (${totals})${failed.length > 0 ? `; failed: ${failed.map((e) => `${e.name} (${e.error!.split("\n")[0]})`).join(", ")}` : ""}`,
    );
  }
  return failed.length;
}

function addTranscribeOptions(cmd: Command): Command {
  return cmd
    .option("-o, --output <dir>", "output directory (default: next to the input file)")
    .option(
      "-i, --intermediates <dir>",
      "intermediates directory (default: one per input in the OS temp dir; with several files, one per file inside this folder)",
    )
    .option("--instructions <text>", "custom instructions for the LLM")
    .option("--passes <list>", "comma-separated passes to run")
    .option("--chunk-seconds <n>", "chunk duration in seconds", "600")
    .option("--overlap-seconds <n>", "chunk overlap in seconds", "60")
    .option("--concurrency <n>", "max concurrent chunk requests", "4")
    .option("--screenshots <n>", "number of keyframes to extract (video)", "6")
    .option("--formats <list>", "output formats: srt,md,txt,html,json (default: md)")
    .option(
      "--md-style <style>",
      "markdown layout: merged (paragraphs) | turns",
      "merged",
    )
    .option(
      "--no-notes",
      "leave out notes ([laughs], [typing], [silence, 12 s]) and tone: only what was said",
    )
    .option(
      "--summary",
      "also write <name>.summary.md (TL;DR, decisions, action items)",
      false,
    )
    .option(
      "--speakers <names>",
      "known speaker names, comma-separated (implies --level 3)",
    )
    .option(
      "--level <1|2|3>",
      "diarization level (1=separation, 2=anonymous consistent, 3=verified names)",
      "3",
    )
    .option(
      "--identify <mode>",
      "speaker naming: dual (two reasoners, default) | single",
      "dual",
    )
    .option(
      "--model <name>",
      `override transcription model (default ${DEFAULT_TRANSCRIBE_MODEL})`,
    )
    .addOption(
      new Option(
        "--pro",
        `transcribe with the pro model, ${PRO_TRANSCRIBE_MODEL}: marks more laughs and notes, about twice as slow and 2.4× the price`,
      ).conflicts("model"),
    )
    .option("--reasoner <name>", "override text-reasoner model (default deepseek-chat)")
    .option(
      "--timestamped <provider>",
      "timestamped provider (assemblyai|elevenlabs|whisper-groq|none)",
    )
    .option(
      "--language <code>",
      "spoken language for the timing ASR, e.g. ko, ml, hi (default: the ASR detects one)",
    )
    .option("--force", "force reprocess cached chunk outputs", false)
    .option(
      "--no-zero-storage",
      "let providers keep requests under their own retention (by default offmute asks Gemini and AssemblyAI to keep nothing)",
    )
    .option("--only-chunk <n>", "process only a specific chunk index (debug)")
    .option("--save-intermediates", "save intermediates (default true)", true)
    .option("--no-progress", "hide progress output")
    .option(
      "--no-llm-log",
      "disable per-call LLM logging to <intermediates>/llm-calls.jsonl",
    )
    .option("--no-notify", "skip the OS notification after long runs")
    .option(
      "--no-interactive",
      "don't ask who the voices offmute couldn't name are (it only asks in a terminal)",
    )
    .option("--log-level <level>", "debug | info | warn | error", "info");
}

addTranscribeOptions(
  program
    .command("transcribe <inputs...>", { isDefault: true })
    .description(
      "transcribe one or more video/audio files, or every one in a folder, one after another (default command)",
    ),
).action(async (inputs: string[], opts: TranscribeCliOpts) => {
  try {
    const failed = await runTranscribe(inputs, opts);
    // A failed file can leave its ASR polling in the background: exit once the output's out.
    if (failed > 0) process.stdout.write("", () => process.exit(1));
  } catch (err) {
    // Print a clean, single-line message for expected errors (missing keys/ffmpeg/input,
    // bad model, network) plus a targeted hint. Full stack only in debug/OFFMUTE_DEBUG.
    const msg = err instanceof Error ? err.message : String(err);
    if (uiActive()) {
      errorBlock(msg, errorHint(msg));
      finishUi();
    } else {
      console.error(`\n✗ ${msg}`);
      const hint = errorHint(msg);
      if (hint) console.error(`  ${hint}`);
    }
    if (opts.logLevel === "debug" || process.env.OFFMUTE_DEBUG) {
      console.error(err instanceof Error ? err.stack : err);
    }
    process.exit(1);
  }
});

program
  .command("models")
  .description("list model presets per role and what your keys unlock")
  .action(runModels);

program
  .command("doctor")
  .description("check ffmpeg, API keys, and provider reachability")
  .action(runDoctor);

program
  .command("stats")
  .description("lifetime stats: hours processed, characters, cost by model")
  .action(runStats);

program
  .command("watch <dir>")
  .description("daemon mode: watch a folder, transcribe media files as they appear")
  .option("--match <exts>", "comma-separated extensions to watch (default: common media)")
  .option("--jobs <n>", "max concurrent transcription jobs", "1")
  .option("--no-backlog", "skip files already in the folder at startup")
  .option("-o, --output <dir>", "write transcripts here (default: next to each input)")
  .option("--formats <list>", "output formats: srt,md,txt,html,json (default: md)")
  .option("--md-style <style>", "markdown layout: merged | turns", "merged")
  .option("--no-notes", "leave out notes ([laughs], [typing], silences) and tone")
  .option("--summary", "also write a summary per file", false)
  .option("--instructions <text>", "custom instructions for the LLM")
  .option(
    "--speakers <names>",
    "known speaker names, comma-separated (implies --level 3)",
  )
  .option("--level <1|2|3>", "diarization level", "3")
  .option("--identify <mode>", "speaker naming: dual | single", "dual")
  .option(
    "--model <name>",
    `override transcription model (default ${DEFAULT_TRANSCRIBE_MODEL})`,
  )
  .addOption(
    new Option(
      "--pro",
      `transcribe with the pro model, ${PRO_TRANSCRIBE_MODEL}`,
    ).conflicts("model"),
  )
  .option("--reasoner <name>", "override text-reasoner model")
  .option("--timestamped <provider>", "assemblyai|elevenlabs|whisper-groq|none")
  .option("--language <code>", "spoken language for the timing ASR, e.g. ko, ml, hi")
  .option(
    "--no-zero-storage",
    "let providers keep requests under their own retention (by default offmute asks them to keep nothing)",
  )
  .action(
    async (
      dir: string,
      opts: {
        match?: string;
        jobs: string;
        backlog: boolean;
        output?: string;
        formats?: string;
        mdStyle?: "merged" | "turns";
        summary: boolean;
        instructions?: string;
        speakers?: string;
        level: string;
        identify?: "dual" | "single";
        model?: string;
        pro: boolean;
        reasoner?: string;
        timestamped?: "assemblyai" | "elevenlabs" | "whisper-groq" | "none";
        language?: string;
        zeroStorage: boolean;
        notes: boolean;
      },
    ) => {
      let level = parseInt(opts.level, 10) as 1 | 2 | 3;
      if (opts.speakers && level < 3) level = 3;
      await runWatch(dir, {
        match: opts.match,
        jobs: opts.jobs,
        backlog: opts.backlog,
        output: opts.output,
        pipeline: {
          formats: opts.formats
            ? (opts.formats.split(",") as ("srt" | "md" | "json" | "txt" | "html")[])
            : undefined,
          mdStyle: opts.mdStyle,
          notes: opts.notes,
          summary: opts.summary,
          instructions: opts.instructions,
          knownSpeakers: opts.speakers
            ? opts.speakers
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
          diarizationLevel: level,
          identifyMode: opts.identify,
          model: opts.pro ? PRO_TRANSCRIBE_MODEL : opts.model,
          reasoner: opts.reasoner,
          timestampedProvider: opts.timestamped,
          language: opts.language,
          zeroStorage: opts.zeroStorage,
        },
      });
    },
  );

program
  .command("rename <media-or-json> <mappings...>")
  .description(
    'retcon speaker names without reprocessing, e.g. rename meeting.mp4 "Speaker B=Ang Li" (uses the run cache)',
  )
  .option("--formats <list>", "formats to regenerate", "md")
  .option("--md-style <style>", "markdown layout: merged | turns", "merged")
  .option(
    "-o, --output <dir>",
    "where to write regenerated files (default: next to the input)",
  )
  .option("-i, --intermediates <dir>", "cache dir override (if the run used -i)")
  .action(
    (
      path: string,
      mappings: string[],
      opts: {
        formats: string;
        mdStyle?: "merged" | "turns";
        output?: string;
        intermediates?: string;
      },
    ) => {
      runRename(path, mappings, opts);
    },
  );

program.parse();
