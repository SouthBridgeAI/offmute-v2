/**
 * First run of a new version: a fast, offline setup check (key presence only — no
 * network pings; `offmute-v2 doctor` does the live version) plus "what you'd unlock"
 * hints for the keys that are missing. Tracked via ~/.offmute/last-version.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import { resolveKeys } from "../core/config.js";
import { statsDir } from "../core/stats.js";
import { DEFAULT_TRANSCRIBE_MODEL, PRO_TRANSCRIBE_MODEL } from "../core/models.js";

/** What a version changed for someone upgrading, shown on its first run. */
const WHATS_NEW: Record<string, string> = {
  "0.6.1":
    "when the timing service hears two people as one voice, their lines go back to each of them, by who the transcript says is talking",
  "0.6.0":
    "transcribes with gemini-helium, Google's successor to Hydrogen: as accurate, a fifth faster, cheaper on long meetings; --pro runs gemini-4-carbon, as Google retired Argon",
  "0.5.0":
    "transcripts mark what isn't words again: laughs, sighs, people trailing off, typing, a door, and silences of 5 s or more (--no-notes leaves them out)",
  "0.4.0":
    "asks who the voices it couldn't name are, showing what each one said (Enter keeps the label; --no-interactive turns it off)",
  "0.3.0":
    "several files in one call: offmute-v2 a.mp4 b.m4a, or a folder (offmute-v2 ~/Recordings), one after another",
  "0.2.0": `transcribes with ${DEFAULT_TRANSCRIBE_MODEL} (--pro: ${PRO_TRANSCRIBE_MODEL}), asks providers to keep nothing (--no-zero-storage turns that off), and a stopped run picks up where it left off`,
};

/** Whether version `a` is later than `b` (a prerelease tag is ignored). */
function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split("-")[0]!.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const d = (x![i] ?? 0) - (y![i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** The news to show on the first run of `version`, newest first: every release since
 * `last`, the version run before (someone skipping 0.2.0 still hears zero storage is on),
 * or only this one's when there was none. */
export function newsSince(last: string | null, version: string): [string, string][] {
  return Object.entries(WHATS_NEW)
    .filter(([v]) => !isNewer(v, version) && (last ? isNewer(v, last) : v === version))
    .sort(([a], [b]) => (isNewer(a, b) ? -1 : 1));
}

export function maybeFirstRunCheck(version: string): boolean {
  let last: string | null = null;
  const dir = statsDir();
  const path = join(dir, "last-version");
  try {
    if (existsSync(path)) last = readFileSync(path, "utf-8").trim();
  } catch {
    /* treat as first run */
  }
  if (last === version) return false;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, version);
  } catch {
    /* still show the check */
  }

  const keys = resolveKeys();
  const have = (k: string | undefined) => (k ? chalk.green("✓") : chalk.dim("–"));
  const lines: string[] = [];
  lines.push(
    chalk.dim(
      `first run of ${chalk.reset.bold(version)}${chalk.dim(" — checking your setup (offline; `offmute-v2 doctor` pings live)")}`,
    ),
  );
  for (const [v, text] of newsSince(last, version)) {
    lines.push(`  ${chalk.cyan(`new in ${v}`)} ${chalk.dim(text)}`);
  }
  lines.push(
    `  ${have(keys.gemini)} GEMINI_API_KEY        ${chalk.dim("transcription — required")}`,
  );
  lines.push(
    `  ${have(keys.assemblyai)} ASSEMBLYAI_API_KEY    ${chalk.dim("word-accurate timestamps (default clock)")}`,
  );
  lines.push(
    `  ${have(keys.elevenlabs)} ELEVENLABS_API_KEY    ${chalk.dim("Scribe v2 — sharpest diarization (--timestamped elevenlabs)")}`,
  );
  lines.push(
    `  ${have(keys.deepseek)} DEEPSEEK_API_KEY      ${chalk.dim("cheapest speaker-naming reasoner")}`,
  );
  lines.push(
    `  ${have(keys.groq)} GROQ_API_KEY          ${chalk.dim("free/fast whisper timing fallback")}`,
  );

  const unlocks: string[] = [];
  if (!keys.gemini)
    unlocks.push(
      "set GEMINI_API_KEY (or GOOGLE_API_KEY) — nothing works without ears: https://aistudio.google.com/apikey",
    );
  if (!keys.assemblyai && !keys.elevenlabs && !keys.groq)
    unlocks.push(
      "add ASSEMBLYAI_API_KEY for word-accurate timestamps (timestamps are coarse without a clock)",
    );
  if (keys.assemblyai && !keys.elevenlabs)
    unlocks.push(
      "add ELEVENLABS_API_KEY to try Scribe v2 — the sharpest speaker separation we've tested on conversational audio",
    );
  if (!keys.deepseek)
    unlocks.push(
      "add DEEPSEEK_API_KEY so speaker naming costs ~$0.003 a run (DeepSeek can't be asked to keep nothing)",
    );
  for (const u of unlocks.slice(0, 2)) lines.push(chalk.dim(`  unlock: ${u}`));

  process.stdout.write(lines.join("\n") + "\n\n");
  return true;
}
