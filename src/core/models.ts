/**
 * The models offmute uses when none is named. Plain constants, no Node imports: the
 * browser build reads them too.
 */

/** Transcription default. Gemini Helium (`gemini-helium`, 18 Dec 2026), Google's successor to
 * Gemini 4 Hydrogen (the 0.2.0–0.5.0 default) at the same price per token. On twelve AMI
 * recordings (Dec 2026) it got as many words and speakers right (29.9% WER against 30.4%), in
 * about a fifth less time; it barely thinks at LOW, where Hydrogen thinks for up to ~4,400
 * tokens a chunk, so a 28-minute meeting cost $0.25 against $0.40. It marked fewer laughing
 * moments (65 of 152 against 87). Its thinking runs at LOW (providers/gemini-models.ts). */
export const DEFAULT_TRANSCRIBE_MODEL = "gemini-helium";

/** `--pro`: Gemini 4 Carbon. Google retired Gemini 4 Argon, the 0.2.0–0.5.0 `--pro`, on
 * 15 Dec 2026: existing projects' Argon calls run on Carbon at Carbon's price, and new projects
 * can't call Argon at all. On four AMI recordings (Dec 2026) Carbon marked the most laughing
 * moments (54 of 62, against 38–43 for Hydrogen, Helium and Neon), at about twice their time
 * and 2.4 times the price. */
export const PRO_TRANSCRIBE_MODEL = "gemini-4-carbon";

/** Speaker naming and summaries. */
export const DEFAULT_REASONER_MODEL = "deepseek-chat";
