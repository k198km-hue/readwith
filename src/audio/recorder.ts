/**
 * Browser microphone capture for Readwith (D2).
 *
 * Flow: getUserMedia → MediaRecorder records in the browser's native format
 * (webm/opus, mp4/aac, ogg/opus) while a Web Audio AnalyserNode drives the live
 * waveform → on stop, the blob is decoded with Web Audio (OfflineAudioContext
 * at 16 kHz), mixed to mono, resampled to 16 kHz, trimmed to 40 s / 1.5 MB,
 * measured locally, and encoded as 16-bit PCM WAV for POST /api/coach.
 *
 * The microphone tracks are always stopped on stop(), cancel() or any failure
 * (`stream.getTracks().forEach(t => t.stop())`), so Hide / Esc can end the
 * recording instantly and nothing keeps listening in the background.
 */
import { analyzeAudio, type AudioMetrics } from './analysis';
import {
  encodeWav,
  limitSamples,
  mixToMono,
  resampleTo16k,
  MAX_RECORD_SECONDS,
  TARGET_SAMPLE_RATE,
  type AudioBufferLike,
} from './wav';

export type MicFailureCode = 'permission_denied' | 'unavailable' | 'unsupported' | 'decode_failed' | 'empty';

export class MicError extends Error {
  readonly code: MicFailureCode;

  constructor(code: MicFailureCode, message: string) {
    super(message);
    this.name = 'MicError';
    this.code = code;
  }
}

export interface RecordingOutcome {
  wav: Uint8Array;
  durationSeconds: number;
  metrics: AudioMetrics;
  truncated: boolean;
  sourceMimeType: string;
}

export interface VoiceRecorderOptions {
  maxSeconds?: number;
  onLevel?: (level: number, elapsedMs: number) => void;
  onAutoStop?: () => void;
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'] as const;

type WebkitWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
  webkitOfflineAudioContext?: typeof OfflineAudioContext;
};

function mapGetUserMediaError(error: unknown): MicError {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new MicError('permission_denied', 'Microphone permission was not granted.');
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError' ||
    name === 'NotReadableError' ||
    name === 'TrackStartError'
  ) {
    return new MicError('unavailable', 'No usable microphone was found.');
  }
  return new MicError('unavailable', 'The microphone could not be started.');
}

function createAudioContext(): AudioContext | null {
  const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/** Decode a recorded blob to an AudioBuffer. Prefers an OfflineAudioContext at 16 kHz. */
async function decodeBlobToBuffer(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const OfflineCtor = window.OfflineAudioContext ?? (window as WebkitWindow).webkitOfflineAudioContext;
  let context: BaseAudioContext;
  if (OfflineCtor) {
    context = new OfflineCtor(1, 1, TARGET_SAMPLE_RATE);
  } else {
    const online = createAudioContext();
    if (!online) throw new Error('Web Audio is not available.');
    context = online;
  }
  try {
    const decoded = context.decodeAudioData(arrayBuffer);
    if (!decoded || typeof decoded.then !== 'function') {
      throw new Error('This browser could not decode the recording.');
    }
    return await decoded;
  } finally {
    const closable = context as AudioContext;
    if (typeof closable.close === 'function') {
      try {
        void closable.close();
      } catch {
        // ignore
      }
    }
  }
}

export class VoiceRecorder {
  private readonly maxSeconds: number;
  private readonly onLevel?: (level: number, elapsedMs: number) => void;
  private readonly onAutoStop?: () => void;

  private stream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private levelBuffer: Float32Array<ArrayBuffer> | null = null;
  private frame = 0;
  private autoStopTimer: number | null = null;
  private startedAt = 0;
  private recording = false;

  constructor(options: VoiceRecorderOptions = {}) {
    this.maxSeconds = options.maxSeconds ?? MAX_RECORD_SECONDS;
    this.onLevel = options.onLevel;
    this.onAutoStop = options.onAutoStop;
  }

  static supported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function' &&
      typeof MediaRecorder !== 'undefined' &&
      typeof window.AudioContext !== 'undefined'
    );
  }

  get active(): boolean {
    return this.recording;
  }

  elapsedMs(): number {
    return this.recording ? performance.now() - this.startedAt : 0;
  }

  /** Current input loudness, 0..1, for the waveform. */
  level(): number {
    const analyser = this.analyser;
    if (!analyser) return 0;
    if (!this.levelBuffer || this.levelBuffer.length !== analyser.fftSize) {
      this.levelBuffer = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(this.levelBuffer);
    let sum = 0;
    for (let i = 0; i < this.levelBuffer.length; i++) {
      const value = this.levelBuffer[i] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / this.levelBuffer.length);
    return Math.min(1, Math.max(0, Math.sqrt(rms) * 2.2));
  }

  async start(): Promise<void> {
    if (this.recording) return;
    if (!VoiceRecorder.supported()) {
      throw new MicError('unsupported', 'This browser cannot record with the microphone.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    } catch (error) {
      throw mapGetUserMediaError(error);
    }
    this.stream = stream;

    try {
      const context = createAudioContext();
      if (context) {
        this.context = context;
        if (context.state === 'suspended') {
          void context.resume().catch(() => undefined);
        }
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        this.analyser = analyser;
      }
      const recorder = this.createMediaRecorder(stream);
      this.mediaRecorder = recorder;
      this.chunks = [];
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) this.chunks.push(event.data);
      };
      recorder.start(250);
    } catch {
      this.releaseStream();
      throw new MicError('unsupported', 'Recording could not start in this browser.');
    }

    this.recording = true;
    this.startedAt = performance.now();
    this.autoStopTimer = window.setTimeout(() => {
      this.autoStopTimer = null;
      if (this.recording) this.onAutoStop?.();
    }, this.maxSeconds * 1000);

    const tick = (): void => {
      if (!this.recording) {
        this.frame = 0;
        return;
      }
      this.onLevel?.(this.level(), performance.now() - this.startedAt);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private createMediaRecorder(stream: MediaStream): MediaRecorder {
    for (const mimeType of MIME_CANDIDATES) {
      const supported = typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(mimeType);
      if (!supported) continue;
      try {
        return new MediaRecorder(stream, { mimeType });
      } catch {
        // try the next container
      }
    }
    return new MediaRecorder(stream);
  }

  /** Stop recording, decode, and return a 16 kHz mono 16-bit PCM WAV. */
  async stop(): Promise<RecordingOutcome> {
    const recorder = this.mediaRecorder;
    if (!this.recording || !recorder) {
      throw new MicError('empty', 'No recording is in progress.');
    }
    this.recording = false;
    this.stopTimers();

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      recorder.addEventListener('stop', done, { once: true });
      recorder.addEventListener('error', done, { once: true });
      try {
        if (recorder.state !== 'inactive') recorder.stop();
        else done();
      } catch {
        done();
      }
      window.setTimeout(done, 2000);
    });

    const sourceMimeType = recorder.mimeType || this.chunks[0]?.type || 'audio/webm';
    const blob = new Blob(this.chunks, { type: sourceMimeType });
    this.chunks = [];
    this.releaseStream();

    if (blob.size === 0) {
      throw new MicError('empty', 'The recording was empty.');
    }

    let decoded: AudioBuffer;
    try {
      decoded = await decodeBlobToBuffer(blob);
    } catch {
      throw new MicError('decode_failed', 'The recording could not be decoded.');
    }

    const bufferLike: AudioBufferLike = decoded;
    const mixed = mixToMono(bufferLike);
    const resampled = resampleTo16k(mixed, decoded.sampleRate || TARGET_SAMPLE_RATE);
    const limited = limitSamples(resampled, TARGET_SAMPLE_RATE);
    if (limited.samples.length === 0) {
      throw new MicError('empty', 'The recording was empty.');
    }

    const metrics = analyzeAudio(limited.samples, TARGET_SAMPLE_RATE);
    const wav = encodeWav(limited.samples, TARGET_SAMPLE_RATE);
    return {
      wav,
      durationSeconds: metrics.durationSeconds,
      metrics,
      truncated: limited.truncated,
      sourceMimeType,
    };
  }

  /** Stop instantly and throw the audio away (Hide / Esc / leaving the screen). */
  cancel(): void {
    this.recording = false;
    this.stopTimers();
    const recorder = this.mediaRecorder;
    if (recorder) {
      try {
        recorder.ondataavailable = null;
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // ignore
      }
    }
    this.chunks = [];
    this.releaseStream();
  }

  private stopTimers(): void {
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.autoStopTimer !== null) {
      window.clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
  }

  private releaseStream(): void {
    this.mediaRecorder = null;
    this.analyser = null;
    this.levelBuffer = null;
    if (this.stream) {
      const stream = this.stream;
      this.stream = null;
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
    if (this.context) {
      const context = this.context;
      this.context = null;
      try {
        void context.close().catch(() => undefined);
      } catch {
        // ignore
      }
    }
  }
}
