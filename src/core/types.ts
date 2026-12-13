/**
 * Core domain types for offmute-v2.
 *
 * The pipeline produces a timeline of {@link Segment}s, each carrying a speaker,
 * accurate start/end times, the transcribed text, and optional tone/emotion
 * annotations. Segments are the common currency between every stage.
 */

/** A single diarized, timestamped, tone-annotated span of speech. */
export interface Segment {
  /** Stable id within the final transcript (assigned at finalize time). */
  id: number;
  /** Start time in seconds (absolute, from the start of the source media). */
  start: number;
  /** End time in seconds (absolute). */
  end: number;
  /** Global, consistent speaker label, e.g. "speaker_0" or "Hrishi". Empty for a line that is
   * only a sound no one in particular made, such as "[typing]" or "[door closes]". */
  speaker: string;
  /** Display name for the speaker (may equal `speaker` until identification). */
  speakerName?: string;
  /** The transcribed words, with notes in square brackets where they happen: "[laughs]",
   * "[trails off]", "[typing]", "[inaudible]". */
  text: string;
  /** How the line is said, when it matters, e.g. "hesitant", "joking", "laughing". */
  tone?: string[];
  /** Where the timing came from — useful for debugging alignment. */
  timingSource?: "llm" | "aligned" | "timestamped" | "interpolated" | "coarse";
  /** Where the text came from. */
  textSource?: "llm" | "timestamped";
  /** Which chunk produced this segment (pre-merge). */
  sourceChunk?: number;
  /** Alignment confidence in [0,1] when produced by the aligner. */
  confidence?: number;
  /** Per-word timing (for SRT sub-splitting of long turns). A note from the text sits among
   * the words in its place, with `note: true` and the time of the word before it. */
  words?: {
    text: string;
    start: number;
    end: number;
    matched?: boolean;
    note?: boolean;
  }[];
}

/** A planned audio chunk with overlap metadata for clean deduplication. */
export interface ChunkPlan {
  index: number;
  /** Absolute start time (seconds). */
  start: number;
  /** Absolute end time (seconds). */
  end: number;
  /** The portion of this chunk that overlaps the previous chunk. */
  overlapWithPrevious: number;
  /**
   * Absolute time after which this chunk's content is "trusted" (i.e. not
   * covered by the previous chunk). Content before this point may be dropped
   * during merge to avoid double-transcription. Equals `start + overlap`.
   */
  trustedStart: number;
  /** Path to the extracted audio chunk file. */
  path?: string;
}

/** A single word with accurate timing (from a timestamped transcriber). */
export interface TimestampedWord {
  text: string;
  start: number; // seconds
  end: number; // seconds
  confidence?: number;
}

/** A speaker as understood by a timestamped diarizer (AssemblyAI/Whisper). */
export interface TimestampedUtterance {
  start: number;
  end: number;
  speaker: string;
  text: string;
  confidence?: number;
  words?: TimestampedWord[];
}

/** The full result of running the pipeline. */
export interface TranscriptResult {
  segments: Segment[];
  speakers: SpeakerInfo[];
  metadata: TranscriptMetadata;
}

export interface SpeakerInfo {
  /** Global consistent id, e.g. "speaker_0". */
  id: string;
  /** Identified name if known, else undefined. */
  name?: string;
  /** Human-readable description from the LLM description pass. */
  description?: string;
  /** Number of segments attributed to this speaker. */
  segmentCount?: number;
  /** Total speaking time in seconds. */
  talkTime?: number;
  /** ASR voice cluster(s) this speaker maps to (voice-anchored evidence for identify). */
  asrVoices?: string[];
}

export interface TranscriptMetadata {
  sourceFile: string;
  duration: number;
  processedAt: string;
  models: Record<string, string>;
  passes: string[];
  /** Wall-clock processing time (ms). */
  wallMs?: number;
  /** Cost accounting for this run (list-price estimates, see pricing.ts). */
  cost?: {
    estimatedUsd: number;
    actualUsd: number;
    pricesAsOf: string;
    lines: string[];
    llmCalls: number;
    inputTokens: number;
    outputTokens: number;
  };
  /** How much of the recording the LLM transcript covered, chunk by chunk, and what was
   * done where it didn't. "Every run reported success" was true of runs that silently
   * lost minutes; this says where text came from the ASR instead. */
  quality?: TranscriptQuality;
  /** Whether this run asked providers to keep nothing (PipelineOptions.zeroStorage). */
  zeroStorage?: boolean;
  /** false when the run left out notes, tone and silences (PipelineOptions.notes); the
   * formatters then measure no silences either. */
  notes?: boolean;
}

/** One LLM chunk's coverage against the ASR. */
export interface ChunkQuality {
  chunk: number;
  start: number;
  end: number;
  /** ok · retried (re-transcribed in halves, now fine) · low-coverage (still short after any
   * retry; the ASR filled what it could) · dropped-loop (a repetition loop, replaced by ASR) */
  status: "ok" | "retried" | "low-coverage" | "dropped-loop";
  /** Transcript words per ASR word (null when the ASR heard nothing here). */
  coverage: number | null;
  llmWords: number;
  asrWords: number;
  /** Few of its content words were also heard by the ASR (flagged, kept as transcribed). */
  ungrounded?: boolean;
}

export interface TranscriptQuality {
  chunks: ChunkQuality[];
  /** Words inserted from the ASR where no transcript segment covered its speech. */
  gapFilledWords: number;
  /** The ASR heard far fewer words than the transcript holds (often: another language). */
  asrMissedSpeech: boolean;
}
