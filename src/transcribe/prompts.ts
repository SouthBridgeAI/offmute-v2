/**
 * LLM transcription prompt + response schema. Asks Gemini for diarized segments with
 * relative `mm:ss` timestamps (ipgu-style — coarse but good enough to validate span
 * and gate alignment), speaker labels, verbatim text with [notes] for what isn't words
 * (laughs, sounds, trailing off), and tone tags.
 */

/** The speaker label the model gives a sound no one in particular made (typing, a door). */
export const SOUND_SPEAKER = "Sound";

export interface LlmSegmentRaw {
  speaker: string;
  start: string; // mm:ss, relative to chunk start
  end: string; // mm:ss, relative to chunk start
  text: string;
  tone?: string[];
}

export interface LlmTranscriptJson {
  segments: LlmSegmentRaw[];
}

/** JSON schema for Gemini structured output. String-typed enum values match `Type`. */
export const TRANSCRIPT_SCHEMA = {
  type: "OBJECT",
  properties: {
    segments: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          speaker: {
            type: "STRING",
            description:
              "Speaker label. Use an identified name from the roster if confident, else 'Speaker A', 'Speaker B', etc.",
          },
          start: {
            type: "STRING",
            description:
              "Relative start time as mm:ss (00:00 = start of this audio chunk)",
          },
          end: { type: "STRING", description: "Relative end time as mm:ss" },
          text: {
            type: "STRING",
            description:
              "Verbatim words, including fillers and false starts, with [notes] in square brackets where they happen: [laughs], [sighs], [trails off], [pause], [typing], [door closes], [inaudible]",
          },
          tone: {
            type: "ARRAY",
            items: { type: "STRING" },
            description:
              "How the line is said, as someone in the room would hear it (hesitant, joking, sarcastic, frustrated, excited, tired, amused, laughing): any segment whose delivery has some colour. Empty only for flat delivery. Never a note such as cut off or trails off: those go in the text.",
          },
        },
        required: ["speaker", "start", "end", "text"],
      },
    },
  },
  required: ["segments"],
} as const;

export interface ChunkContext {
  /** Meeting description (from describe pass). */
  description?: string;
  /** Speaker roster / hints. */
  roster?: string;
  // No previous-chunk tail: chunks overlap by design, so "continue from here, don't repeat
  // this" contradicts the audio the model hears. It only ever arrived from a stale cache
  // (re-runs, or a concurrently finished chunk), and with it 3.1 Pro looped on 2 of 4
  // attempts at a chunk where it looped on 0 of 4 without it (docs/field-report-2, §8).
  /** Chunk index (1-based) and total. */
  index: number;
  total: number;
  /** Free-form user instructions. */
  instructions?: string;
}

export function transcriptionPrompt(ctx: ChunkContext): string {
  const parts: string[] = [];
  parts.push(
    `You are an expert speech transcription engine. Below is audio chunk ${ctx.index} of ${ctx.total} from a recording. Transcribe ALL speech verbatim and diarize it.`,
  );
  parts.push("");
  parts.push(
    'Start a NEW segment on EVERY voice change — this is the single most important rule. That includes one-word interjections, backchannels ("yeah", "right", "oh my god"), and replies inside someone else\'s story. If a different voice says even a single word, it gets its own segment with its own speaker label. Never fold another person\'s words into the current speaker\'s segment. Also break on long pauses and interruptions.',
  );
  parts.push("");
  parts.push("For each segment provide:");
  parts.push(
    "- speaker: a label. Use an identified name/role from the roster if you are confident who is speaking; otherwise use 'Speaker A', 'Speaker B', etc. Keep labels CONSISTENT across the chunk.",
  );
  parts.push(
    "- start, end: relative timestamps as mm:ss, where 00:00 is the START of this audio chunk. They must be monotonic and span the full chunk.",
  );
  parts.push(
    "- text: the verbatim words, including fillers (um, uh), false starts, and corrections. Do not paraphrase. Inside the text, add notes in square brackets for what isn't words, at the point where it happens:",
  );
  parts.push(
    "    • sounds a person makes: [laughs], [chuckles], [sighs], [coughs], [clears throat]",
  );
  parts.push(
    "    • how speech breaks off: [trails off] when a sentence is left unfinished, [cut off] when someone is interrupted mid-sentence, [pause] for a noticeable pause mid-sentence",
  );
  parts.push(
    "    • sounds around the speech: [typing], [clicking], [door closes], [phone buzzes], [music], [dishes clatter], [background chatter]",
  );
  parts.push(
    "    • [inaudible] for words you can't make out; [crosstalk] where people talk over each other and words are lost",
  );
  parts.push(
    "  Notes are a few lowercase words. Never put spoken words inside brackets.",
  );
  parts.push(
    `- A sound while nobody is speaking (typing, a door, the room laughing) gets its own segment whose text is only the note. Its speaker is the person who made it when you can tell (someone laughing at a joke), otherwise '${SOUND_SPEAKER}'. Silence needs no segment: offmute measures silences itself.`,
  );
  parts.push(
    "- tone: how the line is said, as someone in the room would hear it: hesitant, unsure, thinking aloud, joking, teasing, sarcastic, deadpan, excited, frustrated, annoyed, impatient, tired, serious, emphatic, defensive, apologetic, warm, surprised, amused, whispering, laughing. Tag every segment whose delivery has some colour, which in a lively conversation is most of them. Leave it empty for flat delivery: never tag neutral, calm, explaining, casual or confident speech, or a question asked plainly. Tone is never a note: [cut off], [trails off] and [laughs] go in the text, where they happen.",
  );
  parts.push("");
  parts.push("Rules:");
  parts.push(
    "- Cover the ENTIRE audio: every word from the first second to the last, with no skipped stretches. Timestamps must be monotonic non-decreasing.",
  );
  parts.push(
    "- Capture interruptions and overlapping talk as separate, adjacent segments even if times overlap.",
  );
  parts.push(
    "- Listen for voice characteristics (pitch, accent, mic distance), not just content. Two people agreeing with each other are still two segments.",
  );
  parts.push("- Do not invent content not present in the audio.");
  parts.push(
    "- Keep speaker labels consistent within this chunk; the same voice = same label.",
  );
  if (ctx.description) {
    parts.push("");
    parts.push("MEETING CONTEXT:");
    parts.push(ctx.description);
  }
  if (ctx.roster) {
    parts.push("");
    parts.push(
      "SPEAKER ROSTER (context about who is present — but its name-to-voice binding may be wrong):",
    );
    parts.push(ctx.roster);
    parts.push("");
    parts.push(
      "Use a roster name ONLY when the voice itself tells you it's that person (they self-identify, are addressed by name, or the voice description clearly matches). If two speakers sound similar and you are not sure which name belongs to which voice, use 'Speaker A' / 'Speaker B' instead — a WRONG name is much worse than a generic label; a later pass verifies names.",
    );
  }
  if (ctx.instructions) {
    parts.push("");
    parts.push("ADDITIONAL INSTRUCTIONS:");
    parts.push(ctx.instructions);
  }
  parts.push("");
  parts.push(
    "Return JSON matching the schema: { segments: [ {speaker, start, end, text, tone} ] }",
  );
  return parts.join("\n");
}
