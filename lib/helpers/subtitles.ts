import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { FFmpegBuilder } from '../FFmpeg.ts';
import { runFFmpeg } from '../process/spawn.ts';
import { resolveBinary } from '../utils/binary.ts';
import { escapeFilterValue } from '../utils/filter.ts';

export interface BurnSubtitlesOptions {
  /** Input video */
  input: string;
  /** Subtitle file (.srt, .ass, .vtt, etc.) */
  subtitleFile: string;
  /** Output file */
  output: string;
  /** Font size override */
  fontSize?: number;
  /** Font name override */
  fontName?: string;
  /** Primary color (ASS format, e.g. '&H00FFFFFF&') */
  primaryColor?: string;
  /** Video codec. Default: 'libx264' */
  videoCodec?: string;
  /** ffmpeg binary override */
  binary?: string;
}

/**
 * Burn (hardcode) subtitles into a video.
 *
 * @example
 * await burnSubtitles({
 *   input: 'video.mp4',
 *   subtitleFile: 'subs.srt',
 *   output: 'video-subbed.mp4',
 *   fontSize: 24,
 * });
 */
export async function burnSubtitles(opts: BurnSubtitlesOptions): Promise<void> {
  const {
    input,
    subtitleFile,
    output,
    fontSize,
    fontName,
    primaryColor,
    videoCodec = 'libx264',
    binary = resolveBinary(),
  } = opts;

  const escapedPath = escapeFilterValue(subtitleFile);
  let filter = `subtitles='${escapedPath}'`;

  const styles: string[] = [];
  if (fontSize)     styles.push(`FontSize=${fontSize}`);
  if (fontName)     styles.push(`FontName=${fontName}`);
  if (primaryColor) styles.push(`PrimaryColour=${primaryColor}`);
  if (styles.length > 0) filter += `:force_style='${styles.join(',')}'`;

  await new FFmpegBuilder(input)
    .output(output)
    .videoFilter(filter)
    .videoCodec(videoCodec)
    .audioCodec('copy')
    .setBinary(binary)
    .run();
}

export interface ExtractSubtitlesOptions {
  /** Input file */
  input: string;
  /** Output subtitle file (.srt, .ass, etc.) */
  output: string;
  /** Stream index. Default: 0 */
  streamIndex?: number;
  /** ffmpeg binary override */
  binary?: string;
}

/**
 * Extract a subtitle stream from a container to a file.
 *
 * @example
 * await extractSubtitles({ input: 'video.mkv', output: 'subs.srt' });
 */
export async function extractSubtitles(opts: ExtractSubtitlesOptions): Promise<void> {
  const { input, output, streamIndex = 0, binary = resolveBinary() } = opts;
  await runFFmpeg({
    binary,
    args: ['-y', '-i', input, '-map', `0:s:${streamIndex}`, output],
  });
}

// ─── Subtitle conversion ────────────────────────────────────────────────────

/**
 * Subtitle formats mediaforge can name.
 *
 * `text` is ffmpeg's raw-text subtitle codec: the srt muxer accepts it, but a
 * `.txt` extension selects no muxer, so text output is written as `.srt` (see
 * {@link subtitleExtensionFor}).
 */
export type SubtitleFormat = 'srt' | 'ass' | 'ssa' | 'vtt' | 'webvtt' | 'mov_text' | 'text' | 'subrip';

/**
 * Codec name for a target subtitle format.
 *
 * `mov_text` is the only subtitle codec MP4 supports; everything else in an
 * MP4 has to stay in a sidecar file. Returning the codec rather than the file
 * extension keeps `convertSubtitles` honest about that.
 */
export function subtitleCodecFor(format: SubtitleFormat): string {
  const map: Record<SubtitleFormat, string> = {
    srt: 'srt',
    subrip: 'srt',
    ass: 'ass',
    ssa: 'ssa',
    vtt: 'webvtt',
    webvtt: 'webvtt',
    mov_text: 'mov_text',
    text: 'text',
  };
  const codec = map[format];
  if (!codec) {
    throw new Error(`Unknown subtitle format "${format}". Valid: ${Object.keys(map).join(', ')}`);
  }
  return codec;
}

/** File extension ffmpeg expects for a subtitle format. */
export function subtitleExtensionFor(format: SubtitleFormat): string {
  switch (format) {
    case 'mov_text': return '.m4v';
    case 'webvtt':
    case 'vtt': return '.vtt';
    case 'ass':
    case 'ssa': return '.ass';
    // Raw text has no muxer of its own; the srt muxer accepts the codec.
    case 'text': return '.srt';
    default: return '.srt';
  }
}

export interface ConvertSubtitlesOptions {
  /** Input video or subtitle-bearing file. */
  input: string;
  /** Output file. Extension should match `format`. */
  output: string;
  /** Target subtitle format. Default: 'srt' */
  format?: SubtitleFormat;
  /** Which subtitle stream to convert. Default: 0 */
  streamIndex?: number;
  /**
   * Shift all cue timings by this many seconds. Positive is later.
   * Mutually exclusive with `fixDuration`.
   */
  shiftSeconds?: number;
  /**
   * Clamp each cue's end to the start of the next cue. Often needed after a
   * VFR → CFR conversion, where subtitle timing drifts out of sync with the
   * video.
   */
  fixDuration?: boolean;
  /** Burn the subtitles in as well as converting them. Default: false */
  burn?: boolean;
  videoCodec?: string;
  binary?: string;
}

/** Format milliseconds as an SRT timestamp. */
function msToSrtTime(ms: number): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** Format milliseconds as an ASS timestamp (H:MM:SS.cc). */
function msToAssTime(ms: number): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${Math.floor(ms / 3_600_000)}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(Math.floor((ms % 1000) / 10))}`;
}

/** Parse an SRT (HH:MM:SS,mmm) or ASS (H:MM:SS.cc) timestamp into milliseconds. */
function stampToMs(stamp: string): number {
  const [h, m, rest] = stamp.split(':');
  const [seconds, fraction] = rest!.split(/[.,]/);
  return ((Number(h) * 60 + Number(m)) * 60 + Number(seconds)) * 1000 + Number(fraction!.padEnd(3, '0'));
}

/**
 * Working format for the duration fix. ASS keeps the script header, styles
 * and inline overrides such as \pos(); SRT is the common denominator for the
 * text-only formats.
 */
function intermediateFormatFor(format: SubtitleFormat): 'srt' | 'ass' {
  return format === 'ass' || format === 'ssa' ? 'ass' : 'srt';
}

/** Reject stream indices that are not a plain non-negative integer. */
function assertValidStreamIndex(streamIndex: number, fnName: string): void {
  if (!Number.isInteger(streamIndex) || streamIndex < 0) {
    throw new RangeError(`${fnName}: streamIndex must be a non-negative integer, got ${streamIndex}`);
  }
}

/** Run `fn` with a fresh temp directory that is removed afterwards. */
async function withTempDir<T>(fn: (tmpDir: string) => Promise<T>): Promise<T> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'mediaforge-subs-'));
  try {
    return await fn(tmpDir);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Clamp each cue's end to the start of the next cue that starts later.
 *
 * This is the correction ffmpeg's `-fix_sub_duration` applies to text
 * subtitles, done here because that option discards the final cue (FFmpeg
 * ticket #10187) and drops events that share a start time. Working on the
 * extracted text also keeps ASS layout intact.
 */
function clampCueEnds(body: string, format: 'srt' | 'ass'): string {
  const lines = body.split('\n');
  const cues: { line: number; startMs: number; endMs: number }[] = [];
  // A whole SRT timing line, optionally followed by cue settings. Cue text can
  // contain timestamp-shaped lines, so a match alone is not enough - it also
  // has to be where the SRT grammar puts a timing line.
  const srtTiming = /^(\d+:\d{2}:\d{2}[.,]\d{3}) --!?> (\d+:\d{2}:\d{2}[.,]\d{3})(?:\s.*)?$/;
  const assTiming = /^\d+:\d{2}:\d{2}\.\d{2}$/;
  let expectTiming = true;
  lines.forEach((line, index) => {
    if (format === 'ass') {
      if (!line.startsWith('Dialogue:')) return;
      const fields = line.split(',');
      if (!assTiming.test(fields[1] ?? '') || !assTiming.test(fields[2] ?? '')) return;
      cues.push({ line: index, startMs: stampToMs(fields[1]!), endMs: stampToMs(fields[2]!) });
      return;
    }
    const trimmed = line.trim();
    if (trimmed === '') {
      expectTiming = true;
      return;
    }
    if (/^\d+$/.test(trimmed)) return; // cue number; the timing line follows
    const m = expectTiming ? srtTiming.exec(line) : null;
    if (m) cues.push({ line: index, startMs: stampToMs(m[1]!), endMs: stampToMs(m[2]!) });
    expectTiming = false;
  });

  const sortedStarts = cues.map((c) => c.startMs).sort((a, b) => a - b);
  for (const cue of cues) {
    // First start strictly after this cue's, by binary search.
    let lo = 0;
    let hi = sortedStarts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedStarts[mid]! <= cue.startMs) lo = mid + 1;
      else hi = mid;
    }
    const nextStart = sortedStarts[lo];
    if (nextStart === undefined || cue.endMs <= nextStart) continue;
    const line = lines[cue.line]!;
    if (format === 'ass') {
      const fields = line.split(',');
      fields[2] = msToAssTime(nextStart);
      lines[cue.line] = fields.join(',');
    } else {
      lines[cue.line] = line.replace(/--!?> [\d:,.]+/, `--> ${msToSrtTime(nextStart)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Extract one subtitle stream and correct its cue durations.
 *
 * The working format follows the requested output: ASS stays ASS so layout
 * (script resolution, styles, inline overrides) survives the correction.
 */
async function fixDurations(
  input: string,
  streamIndex: number,
  binary: string,
  tmpDir: string,
  format: SubtitleFormat,
): Promise<string> {
  const intermediate = intermediateFormatFor(format);
  const extracted = path.join(tmpDir, `extracted.${intermediate}`);
  await runFFmpeg({
    binary,
    args: ['-y', '-i', input, '-map', `0:s:${streamIndex}`, '-c:s', intermediate, extracted],
  });
  writeFileSync(extracted, clampCueEnds(readFileSync(extracted, 'utf8'), intermediate));
  return extracted;
}

/**
 * Write the fixed file as the requested subtitle format.
 *
 * Always through ffmpeg, like the plain conversion path: it selects the
 * container from the output extension instead of writing raw text there.
 */
async function writeSubtitleFile(
  file: string,
  output: string,
  format: SubtitleFormat,
  binary: string,
): Promise<void> {
  await runFFmpeg({ binary, args: ['-y', '-i', file, '-c:s', subtitleCodecFor(format), output] });
}

/**
 * Convert, retime and/or burn subtitles.
 *
 * Wraps the three subtitle jobs that keep coming up separately — format
 * conversion, timing correction, and burning — in one call.
 */
export async function convertSubtitles(opts: ConvertSubtitlesOptions): Promise<void> {
  const {
    input,
    output,
    format = 'srt',
    streamIndex = 0,
    shiftSeconds,
    fixDuration = false,
    burn = false,
    videoCodec = 'libx264',
    binary = resolveBinary(),
  } = opts;

  assertValidStreamIndex(streamIndex, 'convertSubtitles');

  if (shiftSeconds !== undefined && fixDuration) {
    throw new Error('convertSubtitles: shiftSeconds and fixDuration cannot both be set — pick one timing fix');
  }
  if (shiftSeconds !== undefined && !Number.isFinite(shiftSeconds)) {
    throw new RangeError(`convertSubtitles: shiftSeconds must be a finite number, got ${shiftSeconds}`);
  }

  if (burn) {
    // Burning needs the subtitles as a file on disk, so convert to a temp
    // sidecar first and then hand that to the existing burn implementation.
    await withTempDir(async (tmpDir) => {
      const sidecar = path.join(tmpDir, `converted${subtitleExtensionFor(format)}`);
      await convertSubtitles({ input, output: sidecar, format, streamIndex, ...(shiftSeconds !== undefined ? { shiftSeconds } : {}), ...(fixDuration ? { fixDuration } : {}), binary });
      await burnSubtitles({ input, subtitleFile: sidecar, output, videoCodec, binary });
    });
    return;
  }

  if (fixDuration) {
    // Two passes: extract to the working format, then correct it there.
    // See clampCueEnds for why ffmpeg's own option is not used.
    await withTempDir(async (tmpDir) => {
      const fixed = await fixDurations(input, streamIndex, binary, tmpDir, format);
      await writeSubtitleFile(fixed, output, format, binary);
    });
    return;
  }

  const args: string[] = ['-y'];

  if (shiftSeconds !== undefined) {
    // Applied on input so it affects the decoded subtitle stream.
    args.push('-itsoffset', String(shiftSeconds));
  }
  args.push('-i', input);

  args.push('-map', `0:s:${streamIndex}`, '-c:s', subtitleCodecFor(format));
  args.push(output);

  await runFFmpeg({ binary, args });
}

export interface FixSubtitleDurationOptions {
  input: string;
  output: string;
  format?: SubtitleFormat;
  streamIndex?: number;
  binary?: string;
}

/**
 * Correct subtitle cue durations after a frame-rate conversion.
 *
 * Each cue's end is clamped to the start of the next cue, which is the fix for
 * subtitles that drift out of sync after a VFR → CFR or a speed change. ASS
 * layout is preserved when the output is ASS/SSA.
 */
export async function fixSubtitleDuration(opts: FixSubtitleDurationOptions): Promise<void> {
  const { input, output, format = 'srt', streamIndex = 0, binary = resolveBinary() } = opts;
  assertValidStreamIndex(streamIndex, 'fixSubtitleDuration');
  await withTempDir(async (tmpDir) => {
    const fixed = await fixDurations(input, streamIndex, binary, tmpDir, format);
    await writeSubtitleFile(fixed, output, format, binary);
  });
}

// ─── Arg builders ─────────────────────────────────────────────────────────────

export function buildBurnSubtitlesFilter(
  subtitleFile: string,
  fontSize?: number,
  fontName?: string,
  primaryColor?: string,
): string {
  const escapedPath = escapeFilterValue(subtitleFile);
  let filter = `subtitles='${escapedPath}'`;
  const styles: string[] = [];
  if (fontSize)     styles.push(`FontSize=${fontSize}`);
  if (fontName)     styles.push(`FontName=${fontName}`);
  if (primaryColor) styles.push(`PrimaryColour=${primaryColor}`);
  if (styles.length > 0) filter += `:force_style='${styles.join(',')}'`;
  return filter;
}
