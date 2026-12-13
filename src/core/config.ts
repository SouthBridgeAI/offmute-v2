/**
 * Configuration: model presets, API-key resolution, pipeline options.
 *
 * Security model (instr. #11): keys are read from the environment by default, but
 * every key can also be injected via the options object. Injected keys always win.
 */
import type { ChunkPlan } from "./types.js";
import type { ProgressListener } from "./progress.js";
import { DEFAULT_TRANSCRIBE_MODEL } from "./models.js";
import { TRANSCRIPT_SCHEMA, transcriptionPrompt } from "../transcribe/prompts.js";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";

/** All supported provider keys. */
export interface ApiKeys {
  gemini?: string;
  google?: string; // alias for gemini
  openai?: string;
  deepseek?: string;
  groq?: string;
  assemblyai?: string;
  anthropic?: string;
  /** z.ai (GLM models). GLM_API_KEY is accepted as an env alias. */
  zai?: string;
  /** Moonshot (Kimi models). */
  kimi?: string;
  /** ElevenLabs (Scribe timestamped transcription). */
  elevenlabs?: string;
}

/** Which model fills each role. */
export interface ModelAssignment {
  /** Multimodal transcription (per chunk). Needs native audio. */
  transcribe: string;
  /** Timestamped whole-file transcription. */
  timestamped: TimestampedProvider;
  /** Text reasoning passes (description, speaker ID, refinement). */
  reasoner: string;
}

export interface PipelineOptions {
  /** Input file path. */
  input: string;
  /** Output directory. Defaults to the input file's own directory. */
  outputDir?: string;
  /** Directory for intermediates (resumable). If omitted, derived per-input so
   * different files never share a cache (see deriveIntermediatesDir). */
  intermediatesDir?: string;
  /** Free-form instructions forwarded to the LLM. */
  instructions?: string;
  /** Known speaker names (skip identification, map by best effort). */
  knownSpeakers?: string[];
  /** Which passes to run. */
  passes?: Pass[];
  /** Chunk duration in seconds (LLM transcription). */
  chunkDurationSec?: number;
  /** Overlap between chunks in seconds. */
  chunkOverlapSec?: number;
  /** Number of screenshots/keyframes to extract (video). */
  screenshotCount?: number;
  /** Max concurrent chunk requests. */
  concurrency?: number;
  /** Save intermediates (default true). */
  saveIntermediates?: boolean;
  /** Output formats. */
  formats?: OutputFormat[];
  /** Markdown layout: merged same-speaker paragraphs (default) or one block per turn. */
  mdStyle?: "merged" | "turns";
  /** Notes in the transcript ("[laughs]", "[typing]", "[silence, 12 s]") and tone. Default
   * true; false leaves only what was said. It changes what's shown, not what's transcribed. */
  notes?: boolean;
  /** Write a meeting summary (<name>.summary.md) via the reasoner. Default false. */
  summary?: boolean;
  /** Target diarization level. */
  diarizationLevel?: 1 | 2 | 3;
  /** Injected API keys (override env). */
  apiKeys?: ApiKeys;
  /** Override the multimodal transcription model. */
  model?: string;
  /** Override the text-reasoner model (identification pass). */
  reasoner?: string;
  /** Timestamped provider. */
  timestampedProvider?: TimestampedProvider;
  /** Spoken language for the ASR (e.g. "ko", "ml", "hi"). Omitted, each ASR detects one
   * language per file, which can fail on a meeting full of English loanwords. Changing it
   * re-runs only the ASR (its cache is keyed by language), not the transcription. */
  language?: string;
  /** Speaker identification mode: "dual" (two reasoners + adjudication, default) or
   * "single" (one reasoner; the self-introduction tripwire still applies). */
  identifyMode?: "dual" | "single";
  /** Force reprocessing of cached chunk outputs. */
  force?: boolean;
  /** Process only a specific chunk index (debugging). */
  onlyChunk?: number;
  /** Show progress. */
  showProgress?: boolean;
  /** Log every LLM call (prompt+response+usage+timing) to <intermediates>/llm-calls.jsonl. */
  llmLog?: boolean;
  /** Log level. */
  logLevel?: "debug" | "info" | "warn" | "error";
  /** Cooperative cancellation: checked at stage and chunk boundaries. Intermediates
   * written so far stay on disk, so an aborted run resumes where it stopped. */
  signal?: AbortSignal;
  /** Live progress for a display (see progress.ts). Never affects the output or cache. */
  onProgress?: ProgressListener;
  /** Ask providers to keep nothing (default true): every Gemini request carries
   * `store: false` (Google stores requests by default for paid projects created after
   * 26 Oct 2026) and uploaded audio is deleted after each call; AssemblyAI's transcript
   * is deleted once offmute has saved its own copy. False leaves providers' defaults. */
  zeroStorage?: boolean;
}

export type OutputFormat = "srt" | "md" | "json" | "txt" | "html";

export type TimestampedProvider = "assemblyai" | "elevenlabs" | "whisper-groq" | "none";

export type Pass =
  | "preprocess"
  | "describe"
  | "llm-transcribe"
  | "timestamped"
  | "align"
  | "consistency"
  | "identify"
  | "finalize";

export const DEFAULT_PASSES: Pass[] = [
  "preprocess",
  "describe",
  "llm-transcribe",
  "timestamped",
  "align",
  "consistency",
  "finalize",
];

/** Resolve API keys: injected > env. */
export function resolveKeys(injected?: ApiKeys): ApiKeys {
  const env = process.env;
  return {
    gemini:
      injected?.gemini || injected?.google || env.GEMINI_API_KEY || env.GOOGLE_API_KEY,
    google:
      injected?.google || injected?.gemini || env.GOOGLE_API_KEY || env.GEMINI_API_KEY,
    openai: injected?.openai || env.OPENAI_API_KEY,
    deepseek: injected?.deepseek || env.DEEPSEEK_API_KEY,
    groq: injected?.groq || env.GROQ_API_KEY,
    assemblyai: injected?.assemblyai || env.ASSEMBLYAI_API_KEY,
    anthropic: injected?.anthropic || env.ANTHROPIC_API_KEY,
    zai: injected?.zai || env.ZAI_API_KEY || env.GLM_API_KEY,
    kimi: injected?.kimi || env.KIMI_API_KEY || env.MOONSHOT_API_KEY,
    elevenlabs: injected?.elevenlabs || env.ELEVENLABS_API_KEY,
  };
}

/** Default options merged with user options. */
export function resolveOptions(
  opts: PipelineOptions,
): Required<
  Omit<
    PipelineOptions,
    | "instructions"
    | "knownSpeakers"
    | "onlyChunk"
    | "apiKeys"
    | "model"
    | "reasoner"
    | "timestampedProvider"
    | "language"
    | "signal"
    | "onProgress"
  >
> &
  Pick<
    PipelineOptions,
    | "instructions"
    | "knownSpeakers"
    | "onlyChunk"
    | "apiKeys"
    | "model"
    | "reasoner"
    | "timestampedProvider"
    | "language"
    | "signal"
    | "onProgress"
  > {
  return {
    input: opts.input,
    // Default: write next to the input file (e.g. meeting.md beside meeting.mp4) — no ./output folder.
    outputDir: opts.outputDir ?? dirname(resolve(opts.input)),
    intermediatesDir: opts.intermediatesDir ?? deriveIntermediatesDir(opts.input),
    instructions: opts.instructions,
    knownSpeakers: opts.knownSpeakers,
    passes: (() => {
      const p = opts.passes ?? DEFAULT_PASSES;
      // --level 3 implies the identify pass; --level <=2 strips it.
      if ((opts.diarizationLevel ?? 3) >= 3 && !p.includes("identify")) {
        // insert identify before finalize
        const out = [...p];
        const fi = out.indexOf("finalize");
        if (fi >= 0) out.splice(fi, 0, "identify");
        else out.push("identify");
        return out;
      }
      return p;
    })(),
    chunkDurationSec: opts.chunkDurationSec ?? 600,
    chunkOverlapSec: opts.chunkOverlapSec ?? 60,
    screenshotCount: opts.screenshotCount ?? 6,
    concurrency: opts.concurrency ?? 4,
    saveIntermediates: opts.saveIntermediates ?? true,
    formats: opts.formats ?? ["md"],
    mdStyle: opts.mdStyle ?? "merged",
    notes: opts.notes ?? true,
    summary: opts.summary ?? false,
    // Level 3 is the default: display names must come from the VERIFIED identify pass.
    // (A describe-pass roster once bound names to the wrong voices and level 2 shipped
    // them unchecked — the Jay-call flip. Level 2 now shows honest Speaker A/B labels.)
    diarizationLevel: opts.diarizationLevel ?? 3,
    identifyMode: opts.identifyMode ?? "dual",
    apiKeys: opts.apiKeys,
    model: opts.model,
    reasoner: opts.reasoner,
    timestampedProvider: opts.timestampedProvider,
    language: opts.language,
    force: opts.force ?? false,
    onlyChunk: opts.onlyChunk,
    showProgress: opts.showProgress ?? true,
    llmLog: opts.llmLog ?? true,
    logLevel: opts.logLevel ?? "info",
    signal: opts.signal,
    onProgress: opts.onProgress,
    zeroStorage: opts.zeroStorage ?? true,
  };
}

/**
 * Derive a per-input intermediates directory, in the OS temp dir unless `parent` is given, so
 * we never clutter the folder next to the user's media (and the OS reclaims the space). Keyed
 * by the input's absolute path so different files never share a cache — e.g.
 * `/var/folders/.../offmute-v2-vmeeting-a1b2c3d4`. The pipeline logs this path on every run
 * so it's easy to open; pass `-i` to override it, or, with several files, to choose the
 * folder their caches go in.
 */
export function deriveIntermediatesDir(input: string, parent = tmpdir()): string {
  const abs = resolve(input);
  const hash = createHash("sha1").update(abs).digest("hex").slice(0, 8);
  const base = basename(input, extOf(input)) || "input";
  return join(parent, `offmute-v2-${base}-${hash}`);
}

function extOf(p: string): string {
  const i = p.lastIndexOf(".");
  return i >= 0 ? p.slice(i) : "";
}

/**
 * A cheap, stable signature of the input file identity (absolute path + size + mtime).
 * Used to detect when the file at a given path has changed (or a different file now sits
 * there) so cached intermediates are invalidated automatically. Uses size+mtime rather
 * than a content hash to avoid hashing multi-GB files.
 */
export function inputSignature(input: string): string {
  let size = 0;
  let mtime = 0;
  try {
    const st = statSync(input);
    size = st.size;
    mtime = Math.floor(st.mtimeMs);
  } catch {
    /* missing file — signature still includes path */
  }
  return createHash("sha1")
    .update(`${resolve(input)}|${size}|${mtime}`)
    .digest("hex");
}

/**
 * Signature of the options that affect the *contents* of cached intermediates. If any of
 * these change between runs (e.g. a different `--model`, chunking, instructions, or
 * timestamped provider), the cache must be invalidated — otherwise a run would silently
 * serve the previous config's output (e.g. switching to a `pro` model but getting the
 * `flash` transcript back). Options that don't affect intermediates (formats, outputDir,
 * concurrency, logging) are deliberately excluded so they don't trigger needless reruns.
 *
 * Identify-only options (`reasoner`, `knownSpeakers`, `identifyMode`) are excluded too:
 * they never reach the describe / transcribe / ASR stages, and the identify stage keys
 * its own cache on them (`identified.json` → `config`). Including them here made a
 * naming-only change (e.g. `--reasoner claude-sonnet-4-5`) re-transcribe everything.
 *
 * What offmute asks the model is in it too: a new prompt (a new offmute version) transcribes
 * a cached file again rather than mixing chunks written for the old prompt with new ones.
 */
export function configSignature(o: PipelineOptions): string {
  const relevant = {
    model: o.model ?? DEFAULT_TRANSCRIBE_MODEL,
    instructions: o.instructions ?? "",
    chunkDurationSec: o.chunkDurationSec ?? 600,
    chunkOverlapSec: o.chunkOverlapSec ?? 60,
    screenshotCount: o.screenshotCount ?? 6,
    diarizationLevel: o.diarizationLevel ?? 3,
    timestampedProvider: o.timestampedProvider ?? "assemblyai",
    prompt: createHash("sha1")
      .update(transcriptionPrompt({ index: 1, total: 1 }))
      .update(JSON.stringify(TRANSCRIPT_SCHEMA))
      .digest("hex"),
  };
  return createHash("sha1").update(JSON.stringify(relevant)).digest("hex");
}

/** Build a chunk plan with overlap + trustedStart (for clean dedup). */
export function planChunks(
  totalDuration: number,
  chunkDuration: number,
  overlap: number,
): ChunkPlan[] {
  const chunks: ChunkPlan[] = [];
  const step = chunkDuration - overlap;
  if (step <= 0) throw new Error("chunkOverlap must be < chunkDuration");
  let start = 0;
  let index = 0;
  while (start < totalDuration) {
    const end = Math.min(start + chunkDuration, totalDuration);
    const overlapWithPrevious = index === 0 ? 0 : Math.min(overlap, end - start);
    // If the last chunk would be very short, merge into previous.
    if (end === totalDuration && end - start < chunkDuration / 3 && chunks.length > 0) {
      chunks[chunks.length - 1]!.end = end;
      break;
    }
    chunks.push({
      index,
      start,
      end,
      overlapWithPrevious,
      trustedStart: start + overlapWithPrevious,
    });
    start = end - overlap;
    if (start >= totalDuration) break;
    index++;
  }
  return chunks;
}
