/**
 * The models offmute uses when none is named. Plain constants, no Node imports: the
 * browser build reads them too.
 */

/** Transcription default. Gemini 4 Hydrogen: on nine hard chunks of real meetings it kept
 * 96.6% of the speech where Gemini 3.1 Pro (the 0.1.x default) kept 72.9%, at the same
 * $0.74 per audio hour (docs/field-report-2, §8). Its thinking runs at LOW
 * (providers/gemini-models.ts). */
export const DEFAULT_TRANSCRIBE_MODEL = "gemini-4-hydrogen";

/** `--pro`: Gemini 4 Carbon. Google retired Gemini 4 Argon, the 0.2.0–0.5.0 `--pro`, on
 * 15 Dec 2026: existing projects' Argon calls run on Carbon at Carbon's price, and new projects
 * can't call Argon at all. On four AMI recordings (Dec 2026) Carbon marked the most laughing
 * moments (54 of 62, against 38–43 for Hydrogen, Helium and Neon), at about twice their time
 * and 2.4 times the price. */
export const PRO_TRANSCRIBE_MODEL = "gemini-4-carbon";

/** Speaker naming and summaries. */
export const DEFAULT_REASONER_MODEL = "deepseek-chat";
