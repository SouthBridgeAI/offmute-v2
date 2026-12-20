<!-- prettier-ignore-start -->
<div align="center">

<img src="https://raw.githubusercontent.com/SouthBridgeAI/offmute-v2/master/docs/assets/mascot.png" alt="offmute — a frog that listens carefully" width="460">

# offmute-v2

**State-of-the-art meeting transcription.**<br>
Every word on the right millisecond. Every speaker told apart — and named.

<br>

```bash
npx offmute-v2 meeting.mp4
```

[![npm](https://img.shields.io/npm/v/offmute-v2?color=cb3837&logo=npm)](https://www.npmjs.com/package/offmute-v2)&nbsp;
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)&nbsp;
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white)](#requirements)&nbsp;
[![built by three frontier models](https://img.shields.io/badge/built%20by-GLM%20%C3%97%20Opus%20%C3%97%20Fable-8A2BE2)](#the-story)

**[Quick start](#quick-start)** · **[What you get](#what-you-get)** · **[Why it's accurate](#why-its-accurate)** · **[Zero storage](#zero-storage)** · **[Daemon](#daemon-mode)** · **[Costs](#costs-you-can-see)** · **[CLI](#cli-reference)** · **[Library](#library)** · **[The story](#the-story)**

</div>
<!-- prettier-ignore-end -->

---

<div align="center">

<img src="https://raw.githubusercontent.com/SouthBridgeAI/offmute-v2/master/docs/assets/whos-speaking.png" alt='Iron Man: "Who&apos;s speaking?" — Ant-Man, inside the suit: "It&apos;s your conscience. We don&apos;t talk a lot these days."' width="440">

_the eternal diarization problem — Tony had **one** unknown speaker and an AI in his helmet, and still needed help_

</div>

Speech-to-text is a solved problem. _Meetings_ are not: who said what, through interruptions,
across an hour, with names attached and timestamps you can trust. Every tool picks one half —
ASR services nail the clock but garble the people; LLMs understand the people but
[hallucinate the clock](#why-its-accurate). offmute-v2 runs both and fuses them, word by word.

The result: **best-in-class WER, ~99% speaker attribution, sub-second turn boundaries** on
hand-checked real recordings — with speakers identified _by name_ from context alone, and every
name verified by a second model before it ships.

## Quick start

```bash
export GEMINI_API_KEY=...        # the ears  (aistudio.google.com/apikey)
export ASSEMBLYAI_API_KEY=...    # the clock (assemblyai.com — $0.15/hr)

npx offmute-v2 meeting.mp4
# → meeting.md, right next to meeting.mp4
```

That's the whole thing. First run checks your setup and tells you what any missing keys would
unlock. Every run shows you what it will cost before spending, works through the meeting in
front of you (one cell per ten-minute chunk, with the word clock running alongside), and says
what it spent after:

```text
offmute-v2 0.2.0  design-review.m4a
  cache /var/folders/…/offmute-v2-design-review-5d2e81c0
✓ prepared the media  1s
  16 min of audio · gemini-4-hydrogen · timed by AssemblyAI · ~$0.25 estimated
  zero storage

✓ timed every word · AssemblyAI · 2,549 words · 2 voices · English  13s
✓ listened for who's there  17s
  A product design review: two engineers walk through the onboarding flow and agree what…
✓ transcribed  ▰▰  2 chunks  46s
✓ matched lines to the word times  0s
✓ told the voices apart  0s
  ◆ Speaker A → Priya · Speaker B → Jay
✓ named the speakers · gemini-flash-latest  3s
✓ finished  0s

  receipt 4 LLM calls · 53k in / 21k out · ~$0.27 · 1m12s
     gemini-4-hydrogen: 3 calls · 47.1k in / 20.4k out · $0.22
     gemini-flash-latest: 1 call · 5.6k in / 157 out · $0.01
     assemblyai: 16min · $0.04

✓ 212 segments · 2 speakers · 15m 38s of audio · ~$0.27 · 1m 12s

  → /Users/you/design-review.md
```

Stop it whenever you like (Ctrl-C, a closed laptop): run the same command again and it carries
on from what finished, AssemblyAI's job included.

Several recordings at once? Name them all, or a folder:

```bash
npx offmute-v2 standup.m4a design-review.mp4
npx offmute-v2 ~/Recordings        # every audio and video file in it (not its subfolders)
```

They run one after another, each with its own transcript next to it. The first line says how
much audio there is and what it should cost; a file that fails is reported and the rest carry
on; the last lines list what each file became. Stopped halfway, the same command picks up where
it left off: the finished files come straight from the cache.

## What you get

A transcript that reads like a person took minutes, timed like a machine kept the clock:

```markdown
## Speakers

- **Hanjun Kim** — 4m 37s
- **Ang Li** — 6m 30s
- **Moderator** — 5m 30s

## Transcript

`[00:32]` **Hayden Salmon:** I said 25%. I was wrong.

`[00:35]` **Ang Li:** I said 5%.

`[00:46]` **Hanjun Kim:** Hey everybody. I'm Hanjun Kim. I'm a strategy professor at INSEAD,
and I study how the economics of building, scaling, and designing companies are changing with AI.
```

Same-speaker runs merge into readable paragraphs, and tone shows up when it matters (_(amused)_,
_(sarcastic)_). Notes in square brackets mark what isn't words, where it happens: a laugh, a sigh,
someone trailing off or cut off, typing, a door, a phone. Five seconds or more with nothing heard
gets a line of its own, measured from the clock:

```markdown
`[00:21]` **Speaker A:** I think so, but the timing overlaps with the launch, and if we wanted to
know for sure we would have _[trails off]_

`[00:26]` _[silence, 13 s]_

`[00:39]` _[door closes]_

`[00:46]` **Speaker B:** _(apologetic)_ Sorry, someone just came in. Where were we?
```

They're on by default; `--no-notes` leaves only what was said. One file by default; five formats
when you want them:

| format           | what it's for                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `md` _(default)_ | the transcript you actually read — merged paragraphs, `[mm:ss]` anchors                  |
| `srt`            | subtitles — cue width capped, timing word-accurate, drop straight onto the video         |
| `html`           | one self-contained shareable page — speaker colors, click-to-copy timestamps, no JS deps |
| `txt`            | plain text for grepping and piping                                                       |
| `json`           | every segment with `start`/`end`, speaker, tone, confidence, word-level timings, notes   |

Add `--summary` for a `meeting.summary.md` with the TL;DR, decisions, and action items.

## Why it's accurate

Multimodal LLMs are the best diarizers in the world — they follow speakers through
interruptions, infer names from "hey everybody, I'm Hanjun", and hear tone. They are also
_hopeless_ at time: left alone, Gemini's timestamps drift **minutes** over a long recording.
ASR services are the mirror image: word timings accurate to centiseconds, but speakers as
anonymous clusters and text that keeps every "um".

So each does the half it's the best in the world at:

```mermaid
flowchart LR
  IN["🎬 audio / video"] --> PRE["preprocess<br/>16kHz mono + keyframes"]
  PRE --> LLM["multimodal LLM<br/>words · speakers · tone<br/><i>(chunked, concurrent)</i>"]
  PRE --> ASR["ASR<br/>word-level clock<br/><i>(whole file)</i>"]
  LLM --> AL["alignment<br/>one edit-distance pass"]
  ASR --> AL
  AL --> POST["gap-fill · merged and mixed voices split<br/>speaker resolution"]
  POST --> ID["name verification<br/><i>(two models + evidence checks)</i>"]
  ID --> OUT["md · srt · html · txt · json"]
```

The fuse is a [Needleman–Wunsch](https://en.wikipedia.org/wiki/Needleman%E2%80%93Wunsch_algorithm)
alignment over the two word streams — the LLM's text inherits the ASR's clock. Around that core,
the seams that actually determine day-to-day quality:

- **Names shown are names verified.** Two different reasoner models read the full transcript and
  name the speakers independently. They must agree — or produce an evidence quote that actually
  appears in the transcript. A stated self-introduction outranks both; an unresolvable
  disagreement stays an honest `Speaker A` rather than becoming a confident guess. One person
  can never be two voices.
- **Conversation partners never merge.** ASR diarizers over-split one voice into two clusters;
  naive fixes merge them back by label — and fuse two _real people_ when the LLM mislabels.
  offmute-v2 checks the turn-taking pattern: clusters that alternate like a conversation are
  different humans, whatever the labels say.
- **Two people heard as one voice get split back.** The opposite failure: a diarizer that hears
  two similar voices as one cluster puts both on one speaker. When the LLM's labels inside one
  ASR voice keep handing the turn back and forth, the voice is split into its people, and the
  parts are joined across chunks by the minute neighbouring chunks both transcribe.
- **Mega-segments get split at voice boundaries.** When the LLM folds someone's interjection
  into another speaker's turn, word-level timing exposes the foreign voice and the segment is
  split at the exact word.
- **Chunk seams never double-print.** Segments are ownership-partitioned across chunk overlaps,
  and boundary-spanning duplicates are trimmed word-by-word. Each chunk's own timestamps are
  moved onto the ASR's clock first, so a chunk whose clock runs early keeps its opening lines.
- **A chunk that comes back short is redone.** Every chunk's word count is checked against what
  the ASR heard in the same stretch. A reply that stopped early, a `[silence]` placeholder over
  real talk, or a repetition loop leaves too few words; the chunk is transcribed again in two
  halves and the fuller version kept.
- **Nothing silently goes stale.** Every stage caches to disk, keyed on the input file _and_ the
  config — change the model and the cache invalidates itself. Re-run for a new format and it's
  ~2 seconds and $0.00. Kill it mid-run and it resumes where it stopped.

Measured on a hand-checked 32-minute talk with audience Q&A: **≈8% WER, ~99% word-level speaker
attribution, first cue within 40ms of reference.** Receipts, methodology, and an independent
re-score live in `[docs/](https://github.com/SouthBridgeAI/offmute-v2/tree/fable/docs)` and the
[write-up](https://southbridge.ai/blog/offmute-v2-glm-vs-opus).

## Daemon mode

Point it at the folder your recorder drops files into, and stop thinking about it:

```bash
offmute-v2 watch ~/Recordings --summary
```

- waits for files to finish copying before starting (size-stability check)
- never reprocesses a finished file, across restarts — killed jobs resume from cache
- OS notification when each transcript lands
- `--jobs N` to run several at once, `--no-backlog` to skip what's already there

## Costs you can see

An honest tool tells you what it's about to spend:

- **estimate before any paid call** — duration-based, per provider, printed up front
- **itemized receipt after** — real token counts, per model, embedded in the JSON metadata too
- **lifetime accounting** — `offmute-v2 stats` shows hours processed, characters produced, and
  cost by model, accumulated in `~/.offmute`

Typical numbers: a 30-minute meeting on the default model, `gemini-helium`, runs
≈ **$0.30–0.45**, AssemblyAI and thinking tokens included; `gemini-4-hydrogen`, the default
before 0.6.0, thinks more and came to about half as much again on a long meeting. `--pro`
uses `gemini-4-carbon`, which marked the
most laughs and notes in our tests, at about twice the time and 2.4× the price (Google retired
`gemini-4-argon`, the `--pro` before 0.6.0, on 15 December 2026). `--model gemini-3.8-flash`
costs about a third as much (until 1 January 2027) but dropped more speech on hard audio.

## Zero storage

Google's Gemini API now keeps the requests of new paid projects for 55 days by default (from
26 October 2026), unless a request asks it not to. offmute asks, on every call, unless you turn
it off:

- **Gemini** — every request carries `store: false`, and each uploaded audio file is deleted as
  soon as its call returns. Speaker naming on Gemini goes through Gemini's own API, where the
  ask is honoured (its OpenAI-compatible endpoint rejects it).
- **AssemblyAI** — the transcript is deleted from AssemblyAI the moment offmute has its own copy
  (AssemblyAI deletes uploaded audio within 48 hours either way).
- **Everyone else** — DeepSeek, OpenAI, Groq, ElevenLabs and the rest have no way to be asked
  per request, so each run's plan line names the ones it will use:
  `zero storage · deepseek-chat can't be asked to keep nothing`. For a run that stays on
  providers that can be asked: `--reasoner gemini-flash-latest --identify single`, with the
  default `--timestamped assemblyai`.

`--no-zero-storage` turns the asks off and leaves each provider to its own retention.

## Fix a name in two seconds

The models only have the audio — if nobody says their own name, you'll get an honest
`Speaker A`. In a terminal, offmute asks you itself once the transcript is written: for each
voice it couldn't name, it shows the three longest things that voice said, each with the line
before and after it, and asks who it is. Type a name, or press Enter to keep the label; Ctrl-C
stops asking. With several files it asks after the last one, so a batch never waits halfway.
It doesn't ask when its output is piped, in `watch`, or from the library, and
`--no-interactive` turns it off.

Fixing a name later doesn't cost a re-run either:

```bash
offmute-v2 rename meeting.mp4 "Speaker A=Priya" "Speaker B=Jay"
```

Both find the run's cache, apply the names, rewrite the outputs (the summary too), and remember
the names for future re-runs. Or tell it who was in the room up front: `--speakers "Priya,Jay"` —
if one known name is left over and one voice unnamed, they bind by elimination.

## CLI reference

```bash
offmute-v2 <inputs...> [options]  # transcribe files, or every recording in a folder (default)
```

| option                                  | default               |                                                                                  |
| --------------------------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `-o, --output <dir>`                    | next to input         | where transcripts land                                                           |
| `--formats <list>`                      | `md`                  | any of `md,srt,txt,html,json`                                                    |
| `--summary`                             | off                   | also write TL;DR / decisions / action items                                      |
| `--instructions <text>`                 | –                     | guide the ear: _"the host is Alice; spell it Xiao, not Shao"_                    |
| `--speakers <names>`                    | –                     | who was in the room (helps naming; comma-separated)                              |
| `--no-interactive`                      | asks in a terminal    | don't ask who the voices offmute couldn't name are                               |
| `--model <name>`                        | `gemini-helium`       | any Gemini model id · `gemini-3.8-flash` ~⅓ the cost                             |
| `--pro`                                 | off                   | `gemini-4-carbon`: the most laughs and notes, ~2× the time and ~2.4× the price   |
| `--no-zero-storage`                     | asks for zero storage | let providers keep requests under their own retention                            |
| `--language <code>`                     | detected by the ASR   | the recording's language, e.g. `ko`, `ml`, `hi`                                  |
| `--timestamped <p>`                     | `assemblyai`          | `elevenlabs` (Scribe v2) · `whisper-groq` (free) · `none`                        |
| `--reasoner <name>`                     | `deepseek-chat`       | naming/summary model — DeepSeek, Gemini, GLM, Kimi, GPT, Claude                  |
| `--level <1\|2\|3>`                     | `3`                   | 1 separation · 2 anonymous-consistent · 3 **verified names**                     |
| `--identify <mode>`                     | `dual`                | two reasoners + adjudication · `single`                                          |
| `--md-style <s>`                        | `merged`              | merged paragraphs · `turns` for one block per turn                               |
| `--no-notes`                            | notes and tone on     | only what was said: no `[laughs]`, `[typing]`, silences or tone                  |
| `--chunk-seconds` / `--overlap-seconds` | `600` / `60`          | chunking                                                                         |
| `--force`                               | –                     | ignore caches and recompute                                                      |
| `-i <dir>`                              | OS temp, per input    | cache location (printed each run); with several files, one folder per file in it |

```bash
offmute-v2 watch <dir>       # daemon: transcribe files as they appear
offmute-v2 rename <file> "Old=New"   # retcon speaker names from the run cache
offmute-v2 models            # what each role can use + what your keys unlock
offmute-v2 doctor            # ffmpeg + keys + live API health check
offmute-v2 stats             # lifetime hours, characters, cost by model
```

## Library

```ts
import { transcribe } from "offmute-v2";

const { segments, speakers, metadata } = await transcribe({
  input: "meeting.mp4",
  formats: ["md", "json"],
  instructions: "Three-person panel; label by name.",
  apiKeys: { gemini: "...", assemblyai: "..." }, // optional — falls back to env
  // zeroStorage: false,                         // on by default, as in the CLI
  onProgress: (e) => {
    if (e.type === "chunk") console.log(`chunk ${e.index + 1}: ${e.state}`);
  },
});

console.log(segments[0]);
// { start: 0.16, end: 4.2, speaker: "Speaker A", speakerName: "Hanjun Kim",
//   text: "...", tone: ["laughing"], confidence: 0.97, words: [...] }
console.log(metadata.cost); // { estimatedUsd, actualUsd, lines, ... }
```

`onProgress` receives the same events the terminal display is drawn from: the plan (model,
estimate, which providers zero storage couldn't ask), each stage, each chunk, the ASR, the
coverage check redoing a chunk, the names, and the files written. Every pipeline stage
(`alignSegments`, `assignGlobalSpeakers`, `identifySpeakersV2`, the formatters) is exported
individually — bring your own pipeline if you like. A browser build of the pure fusion core
ships as `offmute-v2/browser` (fetch providers + optional ffmpeg.wasm).

Notes stay in `text` where they happen (`"so we [laughs] ship it"`) and sit among the `words`
with `note: true` and the time of the word before them. A sound no one in particular made is a
segment of its own with `speaker: ""`. Silences aren't segments: the Markdown, text and HTML
formatters measure them from the gaps.

## What can go wrong (honestly)

- **Two similar voices, nobody says a name** → you get correct turn-taking with `Speaker A/B`
  labels, not a confident wrong guess. That's by design; in a terminal offmute asks you who they
  are, and `rename` or `--speakers` closes the gap anywhere else.
- **Two people the timing ASR hears as one voice** → split back when the LLM's labels inside that
  voice take turns. On AMI meetings with two voices merged on purpose, that undid about 95% of
  the who-said-what errors. Someone who says only a few words inside another person's voice
  (under about 15) stays with them.
- **Heard names get spelled by ear** — "Hanjun" may render as "Hanjin" between runs. The
  recording's filename and your `--instructions` both feed the namer; `rename` fixes stragglers.
- **Network blips** → every upload retries with backoff for ~90s; if a run still dies, re-running
  resumes from cache and re-pays nothing that finished.
- **It costs money** — under a dollar an hour of audio on the default model, about two with
  `--pro`. The estimate prints before anything is spent.
- **A language the ASR mishears** → AssemblyAI now detects each file's language, but if the ASR
  still hears almost nothing, offmute says so and times the lines from the LLM alone;
  `--language ko` (or `ml`, `hi`, …) pins the language.
- **Notes are the model's ear** — on recorded meetings the default marked half to two thirds of
  the laughs on close microphones and a third in a loud room, and nearly every laugh it marked
  was real; `--pro` marked nearly nine in ten. Silences are measured, not heard: a gap of 5 s or
  more in what offmute transcribed, right to about a second, so a short mumble offmute couldn't
  place in time can sit inside one.

## Requirements

- **Node ≥ 20** and **ffmpeg** in PATH (`brew install ffmpeg` / `apt install ffmpeg`)
- `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) — required, the ears
- One clock, strongly recommended: `ASSEMBLYAI_API_KEY` (default) · `ELEVENLABS_API_KEY`
  (Scribe v2 — the sharpest diarization we've tested) · `GROQ_API_KEY` (free whisper timing)
- Nice-to-have: `DEEPSEEK_API_KEY` — makes speaker naming cost ~$0.003 a run (DeepSeek can't be
  asked for zero storage)

Keys can also be injected via the library API instead of the environment. Run
`offmute-v2 doctor` to see where you stand.

## The story

This repo is an experiment receipt as much as a tool. The same brief — fuse
[offmute](https://github.com/southbridgeai/offmute)'s LLM diarization,
[meeting-diary](https://github.com/hrishioa/meeting-diary)'s ASR timing, and
[ipgu](https://github.com/hrishioa/ipgu)'s alignment discipline — was given independently to two
frontier models working autonomously. Both built the whole thing; both landed on the same
architecture; the differences live in the seams. Their unedited process logs, self-reviews, and
my manual reviews are preserved on the
`[glm](https://github.com/SouthBridgeAI/offmute-v2/tree/glm)` and
`[opus](https://github.com/SouthBridgeAI/offmute-v2/tree/opus)` branches, published as
`offmute-v2@glm` and `offmute-v2@opus`. A third line — this one,
`offmute-v2@fable`, now the primary — took everything both learned and kept going.

Full write-up: **["The frontier is open-source today"](https://southbridge.ai/blog/offmute-v2-glm-vs-opus)**.

## Development

```bash
git clone https://github.com/SouthBridgeAI/offmute-v2 && cd offmute-v2
npm install
npm test          # vitest
npm run typecheck # strict tsc
npm run dev -- path/to/file.mp4
```

Releases ship via npm Trusted Publishing — see
[RELEASING.md](https://github.com/SouthBridgeAI/offmute-v2/blob/fable/RELEASING.md) for the
branch/dist-tag map.

---

Built by [Southbridge](https://southbridge.ai) · created by [Hrishi Olickel](https://twitter.com/hrishioa)

If offmute-v2 saved you an afternoon of "who said that?", **[a star](https://github.com/SouthBridgeAI/offmute-v2)** keeps the frog listening. 🐸
