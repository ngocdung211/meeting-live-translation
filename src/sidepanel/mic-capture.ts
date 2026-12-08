import { transcribeWithGroqWhisper } from '../shared/groq-whisper';
import { ExtensionSettings } from '../shared/types';

export type MicCaptureState = 'idle' | 'listening' | 'transcribing' | 'error';

export interface MicGroqCallbacks {
  getSettings: () => ExtensionSettings;
  onStateChange: (state: MicCaptureState, detail?: string) => void;
  onLevel: (level: number) => void;
  onTranscript: (text: string) => void;
  onPermissionNeeded: () => void;
}

const SPEECH_RMS_THRESHOLD = 0.015;
const MIN_CHUNK_MS = 4_500;
const SILENCE_CUT_MS = 1_100;
const MAX_CHUNK_MS = 10_000;
const VAD_POLL_MS = 100;
const MIN_AUDIO_BYTES = 1_000;

function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

/**
 * Captures computer mic audio with RMS voice-activity detection (VAD)
 * and streams complete, self-contained chunks to Groq Whisper.
 */
export class MicGroqController {
  private callbacks: MicGroqCallbacks;
  private running = false;
  private mediaStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private pcmBuffer: Float32Array<ArrayBuffer> | null = null;
  private vadTimer: ReturnType<typeof setInterval> | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private selectedMimeType = '';

  private chunkStartedAt = 0;
  private lastSpeechAt = 0;
  private hasSpeechInChunk = false;
  private previousTail = '';
  private inFlightCount = 0;
  private uploadQueue: Promise<void> = Promise.resolve();

  constructor(callbacks: MicGroqCallbacks) {
    this.callbacks = callbacks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public async start(): Promise<boolean> {
    if (this.running) return true;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onStateChange('error', 'Microphone API is unavailable');
      return false;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.callbacks.onPermissionNeeded();
        this.callbacks.onStateChange('idle');
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onStateChange('error', msg);
      return false;
    }

    this.mediaStream = stream;
    this.selectedMimeType = pickSupportedAudioMimeType();
    this.previousTail = '';
    this.running = true;

    try {
      const ctx = new AudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      this.audioCtx = ctx;
      this.analyser = analyser;
      this.pcmBuffer = new Float32Array(analyser.fftSize);
    } catch {
      // Fallback without AudioContext VAD: still respect MAX_CHUNK_MS
      this.audioCtx = null;
      this.analyser = null;
      this.pcmBuffer = null;
    }

    this.startSegmentRecorder();
    this.vadTimer = setInterval(() => this.pollVad(), VAD_POLL_MS);
    this.callbacks.onStateChange('listening');
    return true;
  }

  public stop(): void {
    if (!this.running && !this.mediaStream) return;
    this.running = false;

    if (this.vadTimer) {
      clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
    this.callbacks.onLevel(0);

    const rec = this.mediaRecorder;
    if (rec && rec.state === 'recording') {
      // Finalize last spoken chunk cleanly before tearing down MediaStream
      this.stopRecorderAndMaybeEnqueue(rec, this.hasSpeechInChunk, () => {
        this.releaseMediaResources();
      });
      this.mediaRecorder = null;
    } else {
      this.mediaRecorder = null;
      this.releaseMediaResources();
    }

    if (this.inFlightCount === 0) {
      this.callbacks.onStateChange('idle');
    }
  }

  private releaseMediaResources(): void {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.pcmBuffer = null;
  }

  private startSegmentRecorder(): void {
    if (!this.running || !this.mediaStream) return;

    const options = this.selectedMimeType ? { mimeType: this.selectedMimeType } : undefined;
    const rec = options ? new MediaRecorder(this.mediaStream, options) : new MediaRecorder(this.mediaStream);
    const chunks: Blob[] = [];

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    (rec as unknown as { _chunks: Blob[] })._chunks = chunks;
    this.mediaRecorder = rec;
    this.chunkStartedAt = Date.now();
    this.lastSpeechAt = 0;
    this.hasSpeechInChunk = !this.analyser; // If AudioContext unavailable, allow recording to proceed
    rec.start();
  }

  private stopRecorderAndMaybeEnqueue(
    rec: MediaRecorder,
    shouldTranscribe: boolean,
    afterStop?: () => void
  ): void {
    const chunks = (rec as unknown as { _chunks?: Blob[] })._chunks || [];
    rec.onstop = () => {
      if (shouldTranscribe && chunks.length > 0) {
        const mime = rec.mimeType || this.selectedMimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mime });
        if (blob.size >= MIN_AUDIO_BYTES) {
          this.enqueueTranscription(blob);
        }
      }
      afterStop?.();
    };
    try {
      rec.stop();
    } catch {
      afterStop?.();
    }
  }

  private pollVad(): void {
    if (!this.running) return;

    const now = Date.now();
    if (this.analyser && this.pcmBuffer) {
      this.analyser.getFloatTimeDomainData(this.pcmBuffer);
      let sumSq = 0;
      for (let i = 0; i < this.pcmBuffer.length; i++) {
        const v = this.pcmBuffer[i];
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.pcmBuffer.length);
      this.callbacks.onLevel(Math.min(1, rms * 12));

      if (rms >= SPEECH_RMS_THRESHOLD) {
        this.hasSpeechInChunk = true;
        this.lastSpeechAt = now;
      }
    }

    const elapsed = now - this.chunkStartedAt;
    const rec = this.mediaRecorder;
    if (!rec || rec.state !== 'recording') return;

    if (this.hasSpeechInChunk) {
      const pauseReached =
        this.lastSpeechAt > 0 &&
        elapsed >= MIN_CHUNK_MS &&
        now - this.lastSpeechAt >= SILENCE_CUT_MS;
      if (elapsed >= MAX_CHUNK_MS || pauseReached) {
        this.rotateRecorder(true);
      }
    } else if (elapsed >= MAX_CHUNK_MS) {
      // Discard silent window without calling Groq API
      this.rotateRecorder(false);
    }
  }

  private rotateRecorder(shouldTranscribe: boolean): void {
    const prevRec = this.mediaRecorder;
    if (!prevRec || prevRec.state !== 'recording') return;

    this.mediaRecorder = null;
    this.stopRecorderAndMaybeEnqueue(prevRec, shouldTranscribe);
    if (this.running) {
      this.startSegmentRecorder();
    }
  }

  private enqueueTranscription(blob: Blob): void {
    this.inFlightCount += 1;
    if (this.running) {
      this.callbacks.onStateChange('transcribing');
    }

    this.uploadQueue = this.uploadQueue
      .then(async () => {
        const settings = this.callbacks.getSettings();
        const apiKey = (settings.groqApiKey || '').trim();
        if (!apiKey) {
          throw new Error('Groq API Key is missing');
        }

        let hadError = false;
        try {
          const result = await transcribeWithGroqWhisper(blob, {
            apiKey,
            sourceLang: settings.sourceLang || 'zh-TW',
            meetingContext: settings.meetingContext,
            previousTail: this.previousTail
          });
          if (!result.filtered && result.text) {
            this.previousTail = result.text.slice(-60);
            this.callbacks.onTranscript(result.text);
          }
        } catch (err) {
          hadError = true;
          const msg = err instanceof Error ? err.message : String(err);
          const isAuthErr = msg.includes('401') || msg.includes('missing');
          if (isAuthErr && this.running) {
            this.stop();
          }
          this.callbacks.onStateChange('error', msg);
        } finally {
          this.inFlightCount = Math.max(0, this.inFlightCount - 1);
          if (!hadError && this.inFlightCount === 0) {
            this.callbacks.onStateChange(this.running ? 'listening' : 'idle');
          }
        }
      })
      .catch(() => {
        this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      });
  }
}
