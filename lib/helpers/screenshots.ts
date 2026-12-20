import { Buffer } from 'node:buffer';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnFFmpeg } from '../process/spawn.ts';
import { resolveBinary } from '../utils/binary.ts';
import { probeAsync, parseDuration } from '../probe/ffprobe.ts';
import { toSecondsStrict as toSeconds } from '../utils/time.ts';

export interface ScreenshotOptions {
  /** Input file path */
  input: string;
  /** Output folder for screenshots */
  folder: string;
  /** Number of evenly-spaced screenshots (mutually exclusive with timestamps) */
  count?: number;
  /** Specific timestamps to capture, e.g. ['00:00:05', '00:00:10', 50.5] */
  timestamps?: (string | number)[];
  /** Output filename pattern, e.g. 'thumb_%04d.png'. Default: 'screenshot_%04d.png' */
  filename?: string;
  /** Output size, e.g. '1280x720'. Default: source size */
  size?: string;
  /** ffmpeg binary override */
  binary?: string;
}

export interface ScreenshotResult {
  /** Absolute paths to created screenshot files */
  files: string[];
}

/**
 * Extract screenshots from a video file.
 *
 * @example
 * // 5 evenly-spaced screenshots
 * const { files } = await screenshots({ input: 'video.mp4', folder: './thumbs', count: 5 });
 *
 * @example
 * // At specific timestamps
 * const { files } = await screenshots({
 *   input: 'video.mp4', folder: './thumbs',
 *   timestamps: ['00:00:05', '00:00:30', 90],
 * });
 */
async function executeTimestamps(opts: ScreenshotOptions, timestamps: (string | number)[]): Promise<ScreenshotResult> {
  const {
    input,
    folder,
    filename = 'screenshot_%04d.png',
    size,
    binary = resolveBinary(),
  } = opts;

  const files: string[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i]!;
    const ext = path.extname(filename) || '.png';
    const outPath = path.join(folder, buildTimestampFilename(filename, i + 1, ext));

    const args: string[] = ['-y', '-ss', String(toSeconds(ts)), '-i', input, '-vframes', '1'];
    if (size) args.push('-s', size);
    args.push(outPath);

    await new Promise<void>((resolve, reject) => {
      const proc = spawnFFmpeg({ binary, args });
      proc.emitter.on('end', resolve);
      proc.emitter.on('error', reject);
    });

    files.push(outPath);
  }
  return { files };
}

export async function screenshots(opts: ScreenshotOptions): Promise<ScreenshotResult> {
  const { input, folder, count, timestamps } = opts;

  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });

  if (timestamps && timestamps.length > 0) {
    return executeTimestamps(opts, timestamps);
  }

  if (count !== undefined) {
    if (count <= 0) {
      throw new Error(`Count must be a positive number, got ${count}`);
    }
    const info = await probeAsync(input);
    // parseFloat('N/A') is NaN, and `NaN <= 0` is false — the old check let it
    // through and produced `-ss NaN` for every timestamp.
    const duration = parseDuration(info.format?.duration);

    if (duration === null || duration <= 0) {
      throw new Error(`Cannot determine duration of "${input}" for count-based screenshots`);
    }

    const interval = duration / (count + 1);
    const times = Array.from({ length: count }, (_, i) => interval * (i + 1));
    return executeTimestamps(opts, times);
  }

  // Default: single screenshot at time 0
  return executeTimestamps(opts, [0]);
}

/**
 * Extract a single frame at a given timestamp and return it as a Buffer.
 *
 * @example
 * const buf = await frameToBuffer({ input: 'video.mp4', timestamp: 30, format: 'png' });
 * fs.writeFileSync('frame.png', buf);
 */
export interface FrameToBufferOptions {
  input: string;
  timestamp?: string | number;
  format?: 'png' | 'mjpeg' | 'bmp';
  size?: string;
  binary?: string;
}

export function frameToBuffer(opts: FrameToBufferOptions): Promise<Buffer> {
  const {
    input,
    timestamp = 0,
    format = 'png',
    size,
    binary = resolveBinary(),
  } = opts;

  const args: string[] = [
    '-y',
    '-ss', String(toSeconds(timestamp)),
    '-i', input,
    '-vframes', '1',
    '-f', 'image2pipe',
    '-vcodec', format === 'mjpeg' ? 'mjpeg' : format,
  ];
  if (size) args.push('-s', size);
  args.push('pipe:1');

  return new Promise<Buffer>((resolve, reject) => {
    const proc = spawnFFmpeg({ binary, args });
    const chunks: Buffer[] = [];

    if (proc.stdout) {
      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    }

    proc.emitter.on('end', () => resolve(Buffer.concat(chunks)));
    proc.emitter.on('error', reject);
  });
}

// ─── Arg builders ─────────────────────────────────────────────────────────────

export function buildScreenshotArgs(input: string, outputPath: string, timestamp: number, size?: string): string[] {
  const args: string[] = ['-y', '-ss', String(timestamp), '-i', input, '-vframes', '1'];
  if (size) args.push('-s', size);
  args.push(outputPath);
  return args;
}

export function buildFrameBufferArgs(input: string, timestamp: number, format: string, size?: string): string[] {
  const args: string[] = ['-y', '-ss', String(timestamp), '-i', input, '-vframes', '1',
    '-f', 'image2pipe', '-vcodec', format === 'mjpeg' ? 'mjpeg' : format];
  if (size) args.push('-s', size);
  args.push('pipe:1');
  return args;
}

/**
 * Expand a `frame_%04d.jpg`-style pattern for a 0-based frame index.
 *
 * The index is used as given: ffmpeg numbers its own `%03d` outputs from 0,
 * so asking for frame 6 has to name frame 6, not frame 7.
 *
 * `ext` is the extension to end up with, written with or without its dot, and
 * the pattern may or may not already carry it. Only a real extension is stripped
 * from the pattern, so `frame_%04d.jpg` + `jpg` gives `frame_0006.jpg` rather
 * than `frame_0006..jpg`, and `frame_%04d` + `png` gives `frame_0006.png`.
 *
 * The index is padded to the width the placeholder declares, so `%03d` gives
 * `005` and a bare `%d` falls back to four digits.
 *
 * A pattern with no `%d` placeholder at all still gets the index, zero-padded
 * to four digits, inserted before the extension: without that, `plain.png` and
 * `plain.png` would name every frame the same and each one would overwrite the
 * last.
 */
export function buildTimestampFilename(pattern: string, index: number, ext: string): string {
  const suffix = ext === '' ? '' : ext.startsWith('.') ? ext : `.${ext}`;
  // path.basename() would strip a bare `ext` as a literal suffix, which eats the
  // dot of `frame_%04d.jpg` when asked for `jpg`.
  const base = path.basename(pattern, suffix);
  const padded = String(index).padStart(4, '0');
  const expanded = /%0?\d*d/.test(base)
    ? base.replace(/%0?(\d*)d/, (_match, width: string) => String(index).padStart(Number(width) || 4, '0'))
    : `${base}${padded}`;
  return expanded.endsWith(suffix) ? expanded : expanded + suffix;
}

// ─── extractFrames ─────────────────────────────────────────────────────────────

export interface ExtractFramesOptions {
  /** Input file path */
  input: string;
  /** Output folder for frames */
  folder: string;
  /** Frame rate to extract (e.g. '1/1' for 1fps, '30' for 30fps). Default: '1' */
  fps?: string;
  /** Start time in seconds or HH:MM:SS */
  startTime?: number | string;
  /** End time in seconds or HH:MM:SS */
  endTime?: number | string;
  /** Output filename pattern. Default: 'frame_%05d.png' */
  filename?: string;
  /** Output size, e.g. '1920x1080' */
  size?: string;
  /** Output format. Default: 'png' */
  format?: 'png' | 'jpg' | 'bmp' | 'tiff';
  /** ffmpeg binary override */
  binary?: string;
}

export interface ExtractFramesResult {
  /** Absolute paths to created frame files */
  files: string[];
  /** First frame path (for convenience) */
  firstFrame: string;
  /** Last frame path (for convenience) */
  lastFrame: string;
}

function toTimeString(ts: number | string): string {
  if (typeof ts === 'number') return String(ts);
  return ts;
}

/**
 * Extract all frames from a video as images.
 *
 * @example
 * // Extract 1 frame per second to ./frames folder
 * const { files } = await extractFrames({
 *   input: 'video.mp4',
 *   folder: './frames',
 *   fps: '1'
 * });
 *
 * @example
 * // Extract at 30fps, 10 second clip
 * const { files } = await extractFrames({
 *   input: 'video.mp4',
 *   folder: './frames',
 *   fps: '30',
 *   startTime: 5,
 *   endTime: 15
 * });
 */
export async function extractFrames(opts: ExtractFramesOptions): Promise<ExtractFramesResult> {
  const {
    input,
    folder,
    fps = '1',
    startTime,
    endTime,
    filename = 'frame_%05d.png',
    size,
    format = 'png',
    binary = resolveBinary(),
  } = opts;

  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });

  const args: string[] = ['-y'];

  if (startTime !== undefined) {
    args.push('-ss', toTimeString(startTime));
  }

  args.push('-i', input);

  if (endTime !== undefined) {
    const end = typeof endTime === 'number' ? endTime : toSeconds(endTime);
    if (startTime === undefined) {
      // Without a seek, -to is an absolute timestamp and needs no arithmetic.
      args.push('-to', String(end));
    } else {
      const start = typeof startTime === 'number' ? startTime : toSeconds(startTime);
      if (end > start) args.push('-t', String(end - start));
    }
  }

  args.push('-vf', `fps=${fps}`);

  if (size) {
    args.push('-s', size);
  }

  const ext = path.extname(filename) || `.${format}`;
  const base = path.basename(filename, ext);
  const outputPattern = path.join(folder, base + ext);

  if (format === 'jpg') {
    args.push('-q:v', '2'); // High quality JPEG
  }

  args.push(outputPattern);

  // Frames from an earlier run in the same folder must not be returned as if
  // this run produced them.
  const startedAt = Date.now();
  await new Promise<void>((resolve, reject) => {
    const proc = spawnFFmpeg({ binary, args });
    proc.emitter.on('end', resolve);
    proc.emitter.on('error', reject);
  });

  // Find all created frame files
  const files = fs.readdirSync(folder)
    .filter(f => f.startsWith(base.replace(/%0?\d*d/, '')) && f.endsWith(ext))
    .map(f => path.join(folder, f))
    .filter(f => {
      try { return fs.statSync(f).mtimeMs >= startedAt; } catch { return false; }
    })
    .sort();

  if (files.length === 0) {
    throw new Error('No frames were extracted');
  }

  return {
    files,
    firstFrame: files[0] as string,
    lastFrame: files[files.length - 1]!,
  };
}

export function buildExtractFramesArgs(
  input: string,
  outputPattern: string,
  fps: string,
  startTime?: number | string,
  endTime?: number | string,
  size?: string,
  format: string = 'png'
): string[] {
  const args: string[] = ['-y'];

  if (startTime !== undefined) {
    args.push('-ss', toTimeString(startTime));
  }

  args.push('-i', input);

  if (endTime !== undefined) {
    const end = typeof endTime === 'number' ? endTime : toSeconds(endTime);
    if (startTime === undefined) {
      // Without a seek, -to is an absolute timestamp and needs no arithmetic.
      args.push('-to', String(end));
    } else {
      const start = typeof startTime === 'number' ? startTime : toSeconds(startTime);
      if (end > start) args.push('-t', String(end - start));
    }
  }

  args.push('-vf', `fps=${fps}`);

  if (size) {
    args.push('-s', size);
  }

  if (format === 'jpg') {
    args.push('-q:v', '2');
  }

  args.push(outputPattern);

  return args;
}
