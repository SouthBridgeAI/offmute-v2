/**
 * The files one `offmute-v2` call transcribes: each file it's given, and each folder's media
 * files. Shared with `watch`, which picks files up from a folder the same way.
 */
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

/** Extensions offmute takes from a folder (lower-case, with the dot). A file named on the
 * command line is transcribed whatever its extension. */
export const MEDIA_EXTS = new Set([
  ".mp4",
  ".mov",
  ".mkv",
  ".webm",
  ".avi",
  ".m4a",
  ".mp3",
  ".wav",
  ".aac",
  ".flac",
  ".ogg",
  ".opus",
  ".wma",
]);

export interface ExpandedInputs {
  /** What to transcribe, in order, each file once: files as given, folders' media files
   * joined to the folder's path as given. */
  files: string[];
  /** Paths given that don't exist. */
  missing: string[];
  /** Folders given that hold no media files. */
  empty: string[];
}

/** "meeting 2" before "meeting 10", and case doesn't split the order. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  .compare;

/**
 * The files `paths` name, in the order given. A folder contributes its media files, sorted by
 * name; not its subfolders, nor hidden files. A file reached twice (named, and inside a folder
 * also named) is transcribed once.
 */
export function expandInputs(paths: string[]): ExpandedInputs {
  const files: string[] = [];
  const missing: string[] = [];
  const empty: string[] = [];
  const seen = new Set<string>();
  const add = (file: string) => {
    const key = resolve(file);
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };
  for (const path of paths) {
    let isDir: boolean;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      missing.push(path);
      continue;
    }
    if (!isDir) {
      add(path);
      continue;
    }
    const media = readdirSync(path, { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          !e.name.startsWith(".") &&
          MEDIA_EXTS.has(extname(e.name).toLowerCase()),
      )
      .map((e) => e.name)
      .sort(byName);
    if (media.length === 0) empty.push(path);
    for (const name of media) add(join(path, name));
  }
  return { files, missing, empty };
}

/**
 * Pairs of files that would write the same transcript. Outputs are named after the input
 * without its extension, so `call.mp4` and `call.m4a` in one folder, or two `meeting.mp4`
 * from different folders written to one `-o` folder, would overwrite each other. Compared
 * without case: on macOS's default disk `Call.md` and `call.md` are one file.
 */
export function outputClashes(files: string[], outputDir?: string): [string, string][] {
  const byOutput = new Map<string, string>();
  const clashes: [string, string][] = [];
  for (const file of files) {
    const dir = resolve(outputDir ?? dirname(file));
    const key = join(dir, basename(file, extname(file))).toLowerCase();
    const first = byOutput.get(key);
    if (first) clashes.push([first, file]);
    else byOutput.set(key, file);
  }
  return clashes;
}
