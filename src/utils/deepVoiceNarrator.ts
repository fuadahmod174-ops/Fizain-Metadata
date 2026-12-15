export type DeepVoiceId = 'Charon' | 'Fenrir' | 'Orus';

export interface NarratorSnapshot {
  enabled: boolean;
  voiceName: DeepVoiceId;
  isSynthesizing: boolean;
  isSpeaking: boolean;
  currentLine: string;
  lastError: string | null;
}

interface QueuedSpeech {
  text: string;
  style?: string;
}

const VOICE_STYLE_MAP: Record<DeepVoiceId, string> = {
  Charon:
    'Deep, calm, authoritative baritone narrator speaking clearly at a steady, reassuring pace',
  Fenrir:
    'Deep, resonant cinematic bass studio voice speaking smoothly with crisp articulation',
  Orus:
    'Warm, low-pitched, composed broadcast announcer delivering clear status briefings',
};

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function float32ToPcm16Base64(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function pcm16LeBase64ToFloat32(base64: string): Float32Array {
  const bytes = base64ToUint8Array(base64);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

class DeepVoiceNarratorController {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private activeLiveSources = new Set<AudioBufferSourceNode>();
  private nextLiveStartTime = 0;
  private queue: QueuedSpeech[] = [];
  private isLoopRunning = false;
  private listeners = new Set<(snapshot: NarratorSnapshot) => void>();
  private lastSpokenText = '';
  private lastSpokenAt = 0;
  private abortFetch: AbortController | null = null;

  private state: NarratorSnapshot = {
    enabled: true,
    voiceName: 'Charon',
    isSynthesizing: false,
    isSpeaking: false,
    currentLine: 'Ready to narrate batch processing and show live pipeline stages.',
    lastError: null,
  };

  subscribe(listener: (snapshot: NarratorSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<NarratorSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getSnapshot(): NarratorSnapshot {
    return this.state;
  }

  setEnabled(enabled: boolean) {
    this.emit({ enabled, lastError: enabled ? null : this.state.lastError });
    if (!enabled) {
      this.stopAll();
    } else {
      void this.unlockAudio();
    }
  }

  setVoice(voiceName: DeepVoiceId) {
    this.emit({ voiceName });
  }

  private ensureAudioGraph(): { ctx: AudioContext; analyser: AnalyserNode } {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtor({ sampleRate: 24000 });
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.connect(this.audioCtx.destination);
    } else if (!this.analyser) {
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.connect(this.audioCtx.destination);
    }
    return { ctx: this.audioCtx, analyser: this.analyser };
  }

  async unlockAudio(): Promise<void> {
    try {
      const { ctx } = this.ensureAudioGraph();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
    } catch {
      // ignore if browser blocks outside gesture
    }
  }

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  scheduleLivePcm24Chunk(base64Pcm: string): void {
    const { ctx, analyser } = this.ensureAudioGraph();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const samples = pcm16LeBase64ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);

    const now = ctx.currentTime;
    if (this.nextLiveStartTime < now + 0.02) {
      this.nextLiveStartTime = now + 0.02;
    }
    source.start(this.nextLiveStartTime);
    this.nextLiveStartTime += buffer.duration;

    this.activeLiveSources.add(source);
    this.emit({ isSpeaking: true });
    source.onended = () => {
      this.activeLiveSources.delete(source);
      if (this.activeLiveSources.size === 0 && !this.currentSource) {
        this.emit({ isSpeaking: false });
      }
    };
  }

  interruptLivePlayback(): void {
    for (const src of this.activeLiveSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeLiveSources.clear();
    this.nextLiveStartTime = 0;
    if (!this.currentSource) {
      this.emit({ isSpeaking: false });
    }
  }

  stopAll(): void {
    this.queue = [];
    this.abortFetch?.abort();
    this.abortFetch = null;
    if (this.currentSource) {
      try {
        this.currentSource.stop();
      } catch {
        // ignore
      }
      this.currentSource = null;
    }
    this.interruptLivePlayback();
    this.emit({ isSynthesizing: false, isSpeaking: false });
  }

  enqueue(
    text: string,
    options?: { priority?: 'high' | 'normal'; style?: string; force?: boolean }
  ): void {
    const clean = text.trim();
    if (!clean) return;

    // Always surface the current narrative briefing line cleanly in UI
    this.emit({ currentLine: clean });

    if (!this.state.enabled && !options?.force) {
      return;
    }

    const now = Date.now();
    if (
      !options?.force &&
      clean === this.lastSpokenText &&
      now - this.lastSpokenAt < 8000
    ) {
      return;
    }

    if (options?.priority === 'high') {
      // Keep queue fresh on phase shifts so narration matches live work
      this.queue = [{ text: clean, style: options.style }];
    } else {
      if (this.queue.length >= 2) {
        this.queue[this.queue.length - 1] = { text: clean, style: options?.style };
      } else {
        this.queue.push({ text: clean, style: options?.style });
      }
    }

    if (!this.isLoopRunning) {
      void this.drainQueue();
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.isLoopRunning) return;
    this.isLoopRunning = true;

    try {
      while (this.queue.length > 0) {
        if (!this.state.enabled) {
          this.queue = [];
          break;
        }
        const next = this.queue.shift()!;
        this.lastSpokenText = next.text;
        this.lastSpokenAt = Date.now();
        await this.speakOnce(next.text, next.style);
      }
    } finally {
      this.isLoopRunning = false;
      this.emit({ isSynthesizing: false, isSpeaking: false });
    }
  }

  private async speakOnce(text: string, customStyle?: string): Promise<void> {
    const controller = new AbortController();
    this.abortFetch = controller;
    this.emit({ isSynthesizing: true, currentLine: text, lastError: null });

    try {
      const response = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceName: this.state.voiceName,
          style: customStyle || VOICE_STYLE_MAP[this.state.voiceName],
        }),
        signal: controller.signal,
      });

      const data = (await response.json().catch(() => ({}))) as {
        audioBase64?: string;
        error?: string;
      };

      if (!response.ok || !data.audioBase64) {
        this.emit({
          isSynthesizing: false,
          lastError: data.error || `Voice synthesis unavailable (${response.status})`,
        });
        return;
      }

      if (controller.signal.aborted || !this.state.enabled) return;

      const { ctx, analyser } = this.ensureAudioGraph();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const wavBytes = base64ToUint8Array(data.audioBase64);
      const arrayBuf = wavBytes.buffer.slice(
        wavBytes.byteOffset,
        wavBytes.byteOffset + wavBytes.byteLength
      ) as ArrayBuffer;
      const decoded = await ctx.decodeAudioData(arrayBuf);

      if (controller.signal.aborted || !this.state.enabled) return;

      await new Promise<void>((resolve) => {
        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(analyser);
        this.currentSource = source;
        this.emit({ isSynthesizing: false, isSpeaking: true });

        source.onended = () => {
          if (this.currentSource === source) {
            this.currentSource = null;
          }
          this.emit({ isSpeaking: this.activeLiveSources.size > 0 });
          resolve();
        };

        try {
          source.start(0);
        } catch {
          this.currentSource = null;
          this.emit({ isSpeaking: false });
          resolve();
        }
      });
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.emit({
          isSynthesizing: false,
          isSpeaking: false,
          lastError: err instanceof Error ? err.message : 'Voice playback error',
        });
      }
    } finally {
      if (this.abortFetch === controller) {
        this.abortFetch = null;
      }
    }
  }
}

export const deepVoiceNarrator = new DeepVoiceNarratorController();
