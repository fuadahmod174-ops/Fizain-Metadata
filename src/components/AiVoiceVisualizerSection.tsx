import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eraser,
  FileAudio,
  FolderArchive,
  Mic,
  MicOff,
  Radio,
  ScanEye,
  Send,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  deepVoiceNarrator,
  float32ToPcm16Base64,
  type DeepVoiceId,
  type NarratorSnapshot,
} from '../utils/deepVoiceNarrator';

export type PipelineStageKey = 'scan' | 'extract' | 'scrub' | 'embed' | 'package';

interface AiVoiceVisualizerSectionProps {
  mediaMode: 'image' | 'video';
  isProcessing: boolean;
  isExporting: boolean;
  totalFiles: number;
  processedCount: number;
  retriesCount: number;
  activeModelsCount: number;
  resultsCount: number;
  exportProgress: { done: number; total: number; currentFilename: string } | null;
  latestLogMessage?: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  modelUsed?: string;
}

interface LiveTranscriptEntry {
  id: string;
  speaker: 'You' | 'AI Guide';
  text: string;
}

const DEEP_VOICES: Array<{ id: DeepVoiceId; label: string }> = [
  { id: 'Charon', label: 'Charon · Deep Baritone' },
  { id: 'Fenrir', label: 'Fenrir · Bass' },
  { id: 'Orus', label: 'Orus · Studio Low' },
];

export function AiVoiceVisualizerSection({
  mediaMode,
  isProcessing,
  isExporting,
  totalFiles,
  processedCount,
  retriesCount,
  activeModelsCount,
  resultsCount,
  exportProgress,
  latestLogMessage,
}: AiVoiceVisualizerSectionProps) {
  const [narrator, setNarrator] = useState<NarratorSnapshot>(() => deepVoiceNarrator.getSnapshot());
  const [studioOpen, setStudioOpen] = useState(false);
  const [activeStudioTab, setActiveStudioTab] = useState<'live' | 'chat' | 'transcribe'>('live');

  // Live Voice Conversation state (gemini-4-live)
  const [liveStatus, setLiveStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveTranscripts, setLiveTranscripts] = useState<LiveTranscriptEntry[]>([]);
  const [liveTextInput, setLiveTextInput] = useState('');
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveMicCtxRef = useRef<AudioContext | null>(null);
  const liveMicStreamRef = useRef<MediaStream | null>(null);
  const liveProcessorRef = useRef<ScriptProcessorNode | null>(null);

  // Multi-turn Chatbot state (gemini-4-hydrogen / gemini-3.5-flash-lite)
  const [chatModel, setChatModel] = useState<'gemini-4-hydrogen' | 'gemini-3.5-flash-lite'>(
    'gemini-4-hydrogen'
  );
  const [chatRoleInstruction, setChatRoleInstruction] = useState(
    'You are the Fizain Metadata AI Specialist. Help with microstock SEO titles, keywords, category rules, AI signature cleaning, 5-star EXIF embedding, and batch troubleshooting.'
  );
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-chat',
      role: 'model',
      text: 'Ask me anything about your stock titles, keyword strategy, AI signature scrubbing, 5-star EXIF embedding, or current batch progress.',
      modelUsed: 'gemini-4-hydrogen',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const chatThreadRef = useRef<HTMLDivElement | null>(null);

  // Audio Transcription state (gemini-3.5-transcribe-live & gemini-3.5-transcribe)
  const [transcribeLiveState, setTranscribeLiveState] = useState<'idle' | 'connecting' | 'listening'>(
    'idle'
  );
  const [interimTranscript, setInterimTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [transcribeLoading, setTranscribeLoading] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const transcribeWsRef = useRef<WebSocket | null>(null);
  const transcribeMicCtxRef = useRef<AudioContext | null>(null);
  const transcribeMicStreamRef = useRef<MediaStream | null>(null);
  const transcribeProcessorRef = useRef<ScriptProcessorNode | null>(null);

  // Canvas acoustic visualizer ref
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const statusStateRef = useRef({ isProcessing, isExporting, isSpeaking: false, isSynthesizing: false });

  useEffect(() => {
    const unsub = deepVoiceNarrator.subscribe((snap) => {
      setNarrator(snap);
    });
    return unsub;
  }, []);

  useEffect(() => {
    statusStateRef.current = {
      isProcessing,
      isExporting,
      isSpeaking: narrator.isSpeaking,
      isSynthesizing: narrator.isSynthesizing,
    };
  }, [isProcessing, isExporting, narrator.isSpeaking, narrator.isSynthesizing]);

  useEffect(() => {
    if (chatThreadRef.current) {
      chatThreadRef.current.scrollTop = chatThreadRef.current.scrollHeight;
    }
  }, [chatMessages, chatLoading]);

  // Acoustic waveform & live working animation canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const freqBuffer = new Uint8Array(64);
    let rafId = 0;
    let phase = 0;

    const drawFrame = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const { isProcessing: proc, isExporting: exp, isSpeaking: spk, isSynthesizing: syn } =
        statusStateRef.current;
      const hasAudio = deepVoiceNarrator.getFrequencyData(freqBuffer);
      let maxEnergy = 0;
      if (hasAudio) {
        for (let i = 0; i < freqBuffer.length; i++) {
          if (freqBuffer[i] > maxEnergy) maxEnergy = freqBuffer[i];
        }
      }

      const barCount = 44;
      const gap = 3;
      const barWidth = Math.max(2, (width - (barCount - 1) * gap) / barCount);
      const midY = height / 2;

      for (let i = 0; i < barCount; i++) {
        let ratio = 0.08;
        if (spk && hasAudio && maxEnergy > 4) {
          const binIdx = Math.min(freqBuffer.length - 1, Math.floor((i / barCount) * 32));
          ratio = Math.max(0.1, freqBuffer[binIdx] / 255);
        } else if ((proc || exp || syn) && !prefersReducedMotion) {
          const wave =
            Math.sin(phase * (spk ? 3.2 : 1.8) + i * 0.38) * 0.5 +
            Math.cos(phase * 1.1 - i * 0.22) * 0.5;
          ratio = syn ? 0.16 + Math.abs(wave) * 0.28 : 0.14 + Math.abs(wave) * 0.42;
        } else {
          const staticBell = Math.sin((i / (barCount - 1)) * Math.PI);
          ratio = 0.08 + staticBell * 0.09;
        }

        const barH = Math.max(4, ratio * (height - 10));
        const x = i * (barWidth + gap);
        const y = midY - barH / 2;

        const grad = ctx.createLinearGradient(0, y, 0, y + barH);
        if (spk && maxEnergy > 4) {
          grad.addColorStop(0, '#fca5a5');
          grad.addColorStop(0.5, '#ef4444');
          grad.addColorStop(1, '#991b1b');
        } else if (proc || exp) {
          grad.addColorStop(0, '#f87171');
          grad.addColorStop(1, '#7f1d1d');
        } else {
          grad.addColorStop(0, '#52525b');
          grad.addColorStop(1, '#27272a');
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, Math.min(3, barWidth / 2));
        ctx.fill();
      }

      phase += 0.055;
      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [narrator.isSpeaking, narrator.isSynthesizing, isProcessing, isExporting]);

  const stopLiveVoiceSession = () => {
    try {
      liveProcessorRef.current?.disconnect();
    } catch {
      // ignore
    }
    liveProcessorRef.current = null;
    try {
      void liveMicCtxRef.current?.close();
    } catch {
      // ignore
    }
    liveMicCtxRef.current = null;
    if (liveMicStreamRef.current) {
      liveMicStreamRef.current.getTracks().forEach((t) => t.stop());
      liveMicStreamRef.current = null;
    }
    if (liveWsRef.current) {
      try {
        liveWsRef.current.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
    deepVoiceNarrator.interruptLivePlayback();
    setLiveStatus('idle');
  };

  const stopTranscribeLive = () => {
    try {
      transcribeProcessorRef.current?.disconnect();
    } catch {
      // ignore
    }
    transcribeProcessorRef.current = null;
    try {
      void transcribeMicCtxRef.current?.close();
    } catch {
      // ignore
    }
    transcribeMicCtxRef.current = null;
    if (transcribeMicStreamRef.current) {
      transcribeMicStreamRef.current.getTracks().forEach((t) => t.stop());
      transcribeMicStreamRef.current = null;
    }
    if (transcribeWsRef.current) {
      try {
        transcribeWsRef.current.close();
      } catch {
        // ignore
      }
      transcribeWsRef.current = null;
    }
    setTranscribeLiveState('idle');
  };

  useEffect(() => {
    return () => {
      stopLiveVoiceSession();
      stopTranscribeLive();
    };
  }, []);

  const workspaceSummary = useMemo(() => {
    const noun = mediaMode === 'video' ? 'videos' : 'images';
    return (
      `Mode: ${mediaMode} CSV & EXIF embed. Files queued: ${totalFiles}. Processed: ${processedCount}/${totalFiles}. ` +
      `Ready results: ${resultsCount}. Retries: ${retriesCount}. Active AI routes: ${activeModelsCount}. ` +
      `Currently batching: ${isProcessing ? 'yes' : 'no'}. Currently packaging download folder: ${
        isExporting ? 'yes' : 'no'
      }. Noun: ${noun}.`
    );
  }, [
    mediaMode,
    totalFiles,
    processedCount,
    resultsCount,
    retriesCount,
    activeModelsCount,
    isProcessing,
    isExporting,
  ]);

  // Compute real 5-stage visual progress based on active state
  const pipelineStages = useMemo(() => {
    const allExtracted = totalFiles > 0 && processedCount >= totalFiles && !isProcessing;
    const isPacking = isExporting;
    const isWorking = isProcessing;
    const hasProcessedAny = processedCount > 0 || resultsCount > 0;

    const getStatus = (stage: PipelineStageKey): 'idle' | 'active' | 'done' => {
      if (stage === 'scan') {
        if (isWorking && processedCount === 0) return 'active';
        if (isWorking || allExtracted || isPacking || hasProcessedAny) return 'done';
        return 'idle';
      }
      if (stage === 'extract') {
        if (isWorking) return 'active';
        if (allExtracted || isPacking || hasProcessedAny) return 'done';
        return 'idle';
      }
      if (stage === 'scrub') {
        if (isWorking && processedCount > 0) return 'active';
        if (isPacking && exportProgress && exportProgress.done < exportProgress.total) return 'active';
        if (allExtracted || (isPacking && !exportProgress) || (hasProcessedAny && !isWorking)) {
          return isPacking ? 'active' : 'done';
        }
        return 'idle';
      }
      if (stage === 'embed') {
        if (isPacking && exportProgress && exportProgress.done < exportProgress.total) return 'active';
        if (!isWorking && !isPacking && resultsCount > 0 && !exportProgress) return 'done';
        if (isWorking && hasProcessedAny) return 'active';
        return 'idle';
      }
      if (stage === 'package') {
        if (isPacking) return 'active';
        if (!isWorking && !isPacking && resultsCount > 0) return 'done';
        return 'idle';
      }
      return 'idle';
    };

    return [
      {
        key: 'scan' as const,
        step: '01',
        title: mediaMode === 'video' ? 'Keyframe Scan' : 'Visual Scan',
        detail:
          mediaMode === 'video'
            ? 'Extracting video keyframes & dimensions'
            : 'Preparing crisp image frames',
        icon: ScanEye,
        status: getStatus('scan'),
      },
      {
        key: 'extract' as const,
        step: '02',
        title: 'AI SEO Engine',
        detail: isWorking
          ? `${processedCount}/${totalFiles} · ${activeModelsCount} route${
              activeModelsCount === 1 ? '' : 's'
            } · ${retriesCount} retries`
          : 'Titles, descriptions & 30–45 keywords',
        icon: Cpu,
        status: getStatus('extract'),
      },
      {
        key: 'scrub' as const,
        step: '03',
        title: 'AI Trace Scrub',
        detail: 'Removing C2PA, JUMBF & prompt signatures',
        icon: Eraser,
        status: getStatus('scrub'),
      },
      {
        key: 'embed' as const,
        step: '04',
        title: '5-Star EXIF Embed',
        detail:
          isExporting && exportProgress
            ? `Writing ${exportProgress.done}/${exportProgress.total}: ${exportProgress.currentFilename}`
            : '5-star rating, tags & clean SEO filename',
        icon: ShieldCheck,
        status: getStatus('embed'),
      },
      {
        key: 'package' as const,
        step: '05',
        title: 'Folder Package',
        detail: 'Renamed media + platform CSVs in 1 ZIP',
        icon: FolderArchive,
        status: getStatus('package'),
      },
    ];
  }, [
    mediaMode,
    totalFiles,
    processedCount,
    retriesCount,
    activeModelsCount,
    resultsCount,
    isProcessing,
    isExporting,
    exportProgress,
  ]);

  const handleToggleNarrator = () => {
    const next = !narrator.enabled;
    deepVoiceNarrator.setEnabled(next);
    if (next) {
      void deepVoiceNarrator.unlockAudio();
      deepVoiceNarrator.enqueue(
        isProcessing
          ? `Voice briefings active. Currently processing ${processedCount} of ${totalFiles} ${
              mediaMode === 'video' ? 'videos' : 'images'
            } with automatic retries until every file finishes.`
          : 'Deep voice narrator ready. When you start processing, I will guide you through frame scanning, AI signature scrubbing, and five-star metadata embedding.',
        { priority: 'high', force: true }
      );
    }
  };

  const handleSpeakNow = () => {
    void deepVoiceNarrator.unlockAudio();
    if (!narrator.enabled) {
      deepVoiceNarrator.setEnabled(true);
    }
    const line = isProcessing
      ? `Live update: ${processedCount} of ${totalFiles} ${
          mediaMode === 'video' ? 'videos' : 'images'
        } completed across ${activeModelsCount} AI routes with ${retriesCount} automatic retries. Remaining files stay queued until all items finish.`
      : isExporting && exportProgress
        ? `Packaging export folder. Embedding five-star EXIF metadata and scrubbing AI signatures for file ${exportProgress.done} of ${exportProgress.total}.`
        : resultsCount > 0
          ? `${resultsCount} ${
              mediaMode === 'video' ? 'videos' : 'images'
            } are processed, scrubbed of AI signatures, and ready with clean SEO filenames inside your download folder.`
          : `Fizain Metadata pipeline standing by. Select your ${
              mediaMode === 'video' ? 'videos' : 'images'
            } and platforms, then start batch to watch live frame scanning, AI keyword generation, AI trace removal, and five-star embedding.`;
    deepVoiceNarrator.enqueue(line, { priority: 'high', force: true });
  };

  // Live Voice Conversation via WebSocket -> /ws/live-voice (gemini-4-live)
  const startLiveVoiceSession = async () => {
    stopLiveVoiceSession();
    setLiveError(null);
    setLiveStatus('connecting');
    await deepVoiceNarrator.unlockAudio();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      liveMicStreamRef.current = stream;

      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const inputCtx = new AudioCtor({ sampleRate: 16000 });
      liveMicCtxRef.current = inputCtx;
      if (inputCtx.state === 'suspended') {
        await inputCtx.resume();
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/live-voice?voice=${encodeURIComponent(
        narrator.voiceName
      )}&context=${encodeURIComponent(workspaceSummary)}`;
      const ws = new WebSocket(wsUrl);
      liveWsRef.current = ws;

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data) as {
          ready?: boolean;
          audio?: string;
          inputTranscript?: string;
          outputTranscript?: string;
          interrupted?: boolean;
          error?: string;
        };
        if (msg.error) {
          setLiveError(msg.error);
          setLiveStatus('error');
          stopLiveVoiceSession();
          return;
        }
        if (msg.ready) {
          setLiveStatus('connected');
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          liveProcessorRef.current = processor;
          source.connect(processor);
          processor.connect(inputCtx.destination);
          processor.onaudioprocess = (e) => {
            const activeWs = liveWsRef.current;
            if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
            const pcmBase64 = float32ToPcm16Base64(e.inputBuffer.getChannelData(0));
            activeWs.send(JSON.stringify({ audio: pcmBase64 }));
          };
        }
        if (msg.interrupted) {
          deepVoiceNarrator.interruptLivePlayback();
        }
        if (msg.audio) {
          deepVoiceNarrator.scheduleLivePcm24Chunk(msg.audio);
        }
        if (msg.inputTranscript) {
          const text = msg.inputTranscript.trim();
          if (text) {
            setLiveTranscripts((prev) => [
              ...prev.slice(-30),
              { id: `in-${Date.now()}-${Math.random()}`, speaker: 'You', text },
            ]);
          }
        }
        if (msg.outputTranscript) {
          const text = msg.outputTranscript.trim();
          if (text) {
            setLiveTranscripts((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.speaker === 'AI Guide' && Date.now() - Number(last.id.split('-')[1] || 0) < 4000) {
                return [
                  ...prev.slice(0, -1),
                  { ...last, text: `${last.text} ${text}`.trim() },
                ];
              }
              return [
                ...prev.slice(-30),
                { id: `out-${Date.now()}-${Math.random()}`, speaker: 'AI Guide', text },
              ];
            });
          }
        }
      };

      ws.onerror = () => {
        setLiveError('Live voice WebSocket connection failed. Use AI Chat or TTS briefings if hosted without WebSocket support.');
        setLiveStatus('error');
        stopLiveVoiceSession();
      };

      ws.onclose = () => {
        if (liveWsRef.current === ws) {
          stopLiveVoiceSession();
        }
      };
    } catch (err: unknown) {
      setLiveError(err instanceof Error ? err.message : 'Microphone access is required for live voice.');
      setLiveStatus('error');
      stopLiveVoiceSession();
    }
  };

  const handleSendLiveText = (e: React.FormEvent) => {
    e.preventDefault();
    const text = liveTextInput.trim();
    if (!text || !liveWsRef.current || liveWsRef.current.readyState !== WebSocket.OPEN) return;
    liveWsRef.current.send(JSON.stringify({ text }));
    setLiveTranscripts((prev) => [
      ...prev.slice(-30),
      { id: `in-${Date.now()}`, speaker: 'You', text },
    ]);
    setLiveTextInput('');
  };

  // Multi-turn Gemini Chat
  const handleSendChat = async (e: React.FormEvent, overrideText?: string) => {
    e.preventDefault();
    const promptText = (overrideText ?? chatInput).trim();
    if (!promptText || chatLoading) return;

    const userEntry: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: promptText,
    };
    const nextHistory = [...chatMessages, userEntry];
    setChatMessages(nextHistory);
    if (!overrideText) setChatInput('');
    setChatError(null);
    setChatLoading(true);

    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: promptText,
          history: chatMessages
            .filter((m) => m.id !== 'welcome-chat')
            .map((m) => ({ role: m.role, text: m.text })),
          model: chatModel,
          systemInstruction: chatRoleInstruction,
          workspaceContext: workspaceSummary,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        reply?: string;
        modelUsed?: string;
        error?: string;
      };
      if (!response.ok || !data.reply) {
        throw new Error(data.error || `Chat failed (${response.status})`);
      }
      setChatMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}`,
          role: 'model',
          text: data.reply!,
          modelUsed: data.modelUsed || chatModel,
        },
      ]);
    } catch (err: unknown) {
      setChatError(err instanceof Error ? err.message : 'Unable to reach AI Assistant');
    } finally {
      setChatLoading(false);
    }
  };

  // Live Mic Transcription (gemini-3.5-transcribe-live)
  const startLiveTranscription = async () => {
    stopTranscribeLive();
    setTranscribeError(null);
    setInterimTranscript('');
    setTranscribeLiveState('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      transcribeMicStreamRef.current = stream;

      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const inputCtx = new AudioCtor({ sampleRate: 16000 });
      transcribeMicCtxRef.current = inputCtx;
      if (inputCtx.state === 'suspended') {
        await inputCtx.resume();
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/transcribe-live`);
      transcribeWsRef.current = ws;

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data) as {
          ready?: boolean;
          interimTranscript?: string;
          transcript?: string;
          error?: string;
        };
        if (msg.error) {
          setTranscribeError(msg.error);
          stopTranscribeLive();
          return;
        }
        if (msg.ready) {
          setTranscribeLiveState('listening');
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          transcribeProcessorRef.current = processor;
          source.connect(processor);
          processor.connect(inputCtx.destination);
          processor.onaudioprocess = (e) => {
            const activeWs = transcribeWsRef.current;
            if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
            const pcmBase64 = float32ToPcm16Base64(e.inputBuffer.getChannelData(0));
            activeWs.send(JSON.stringify({ audio: pcmBase64 }));
          };
        }
        if (typeof msg.interimTranscript === 'string') {
          setInterimTranscript(msg.interimTranscript);
        }
        if (typeof msg.transcript === 'string' && msg.transcript.trim()) {
          setInterimTranscript('');
          setFinalTranscript((prev) => `${prev ? `${prev} ` : ''}${msg.transcript!.trim()}`);
        }
      };

      ws.onerror = () => {
        setTranscribeError('Live transcription WebSocket unavailable. Try uploading an audio file below.');
        stopTranscribeLive();
      };

      ws.onclose = () => {
        if (transcribeWsRef.current === ws) {
          stopTranscribeLive();
        }
      };
    } catch (err: unknown) {
      setTranscribeError(
        err instanceof Error ? err.message : 'Microphone access is required for live transcription.'
      );
      stopTranscribeLive();
    }
  };

  // Pre-recorded Audio File Transcription (gemini-3.5-transcribe)
  const handleAudioFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setTranscribeError(null);
    setTranscribeLoading(true);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const audioBase64 = btoa(binary);
      const mimeType = file.type || 'audio/mp3';

      const response = await fetch('/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64, mimeType }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        transcript?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || `Audio transcription failed (${response.status})`);
      }
      setFinalTranscript((prev) =>
        data.transcript ? `${prev ? `${prev}\n` : ''}${data.transcript}` : prev
      );
    } catch (err: unknown) {
      setTranscribeError(err instanceof Error ? err.message : 'Failed to transcribe audio file.');
    } finally {
      setTranscribeLoading(false);
    }
  };

  const activeStageTitle =
    pipelineStages.find((s) => s.status === 'active')?.title ||
    (resultsCount > 0 ? 'Export Ready' : 'Standing By');

  return (
    <section aria-label="AI Deep Voice Guide and Live Pipeline Visualizer" className="surface-3d rounded-xl p-4 space-y-3.5">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg cube-badge-3d flex items-center justify-center shrink-0">
            <AudioLines className="w-4.5 h-4.5 text-white" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-white tracking-tight">
                AI Voice Narrator &amp; Live Workflow Visuals
              </h2>
              <span className="text-[11px] font-mono text-zinc-400">
                {narrator.isSpeaking
                  ? 'Speaking Deep Voice'
                  : narrator.isSynthesizing
                    ? 'Preparing Briefing'
                    : activeStageTitle}
              </span>
            </div>
            <p className="text-xs text-zinc-400 truncate">
              {latestLogMessage && (isProcessing || isExporting)
                ? latestLogMessage
                : narrator.currentLine}
            </p>
          </div>
        </div>

        {/* Voice Controls & Live Studio Drawer Trigger */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Deep Voice Profile"
            className="flex items-center gap-0.5 p-0.5 well-3d rounded-lg"
          >
            {DEEP_VOICES.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => deepVoiceNarrator.setVoice(v.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  narrator.voiceName === v.id
                    ? 'bg-red-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {v.id}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleSpeakNow}
            className="btn-3d-dark px-3 py-1.5 rounded-lg text-[11px] font-medium text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Volume2 className="w-3.5 h-3.5 text-red-400" />
            <span>Speak Status</span>
          </button>

          <button
            type="button"
            onClick={handleToggleNarrator}
            className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              narrator.enabled
                ? 'btn-3d-red text-white'
                : 'btn-3d-dark text-zinc-400'
            }`}
          >
            {narrator.enabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{narrator.enabled ? 'Auto Voice On' : 'Voice Muted'}</span>
          </button>

          <button
            type="button"
            onClick={() => setStudioOpen((v) => !v)}
            className="btn-3d-dark px-3 py-1.5 rounded-lg text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Mic className="w-3.5 h-3.5 text-red-400" />
            <span>Talk / Chat / Transcribe</span>
            {studioOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Live Acoustic Waveform & Spoken Briefing Strip */}
      <div className="well-3d rounded-lg px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center gap-3">
        <canvas
          ref={canvasRef}
          width={320}
          height={44}
          aria-label="Live AI deep-voice acoustic spectrum"
          className="w-full sm:w-64 h-11 shrink-0"
        />
        <div className="min-w-0 flex-1 border-t sm:border-t-0 sm:border-l border-white/8 pt-2 sm:pt-0 sm:pl-3">
          <div className="text-[11px] text-zinc-500 font-mono mb-0.5">
            {narrator.voiceName} Voice Briefing · {isProcessing ? `${processedCount}/${totalFiles} active` : isExporting ? 'Packaging ZIP' : 'Interactive'}
          </div>
          <p className="text-xs text-zinc-200 leading-relaxed">
            {narrator.currentLine}
          </p>
          {narrator.lastError && (
            <p className="text-[11px] text-amber-400 mt-1">
              Voice engine note: {narrator.lastError}
            </p>
          )}
        </div>
      </div>

      {/* 5-Stage Live Pipeline Visualizer ("How It Works") */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        {pipelineStages.map((stage) => {
          const Icon = stage.icon;
          const isActive = stage.status === 'active';
          const isDone = stage.status === 'done';
          return (
            <div
              key={stage.key}
              className={`rounded-lg px-3 py-2.5 border transition-colors ${
                isActive
                  ? 'bg-red-950/35 border-red-500/60'
                  : isDone
                    ? 'bg-emerald-950/20 border-emerald-500/35'
                    : 'bg-[#09090c] border-white/8'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                  {stage.step}.
                </span>
                {isDone ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? 'text-red-400' : 'text-zinc-500'
                    }`}
                  />
                )}
              </div>
              <div className="text-xs font-semibold text-white truncate">{stage.title}</div>
              <div className="text-[11px] text-zinc-400 leading-snug mt-0.5 line-clamp-2 tabular-nums">
                {stage.detail}
              </div>
            </div>
          );
        })}
      </div>

      {/* Collapsible Live Voice Conversation (gemini-4-live), Multi-Turn Chat & Audio Transcription */}
      {studioOpen && (
        <div className="pt-2 border-t border-white/8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="AI Voice and Assistant Tools"
              className="flex items-center gap-1 p-1 well-3d rounded-lg"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeStudioTab === 'live'}
                onClick={() => setActiveStudioTab('live')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  activeStudioTab === 'live'
                    ? 'bg-red-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Live Voice Call</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeStudioTab === 'chat'}
                onClick={() => setActiveStudioTab('chat')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  activeStudioTab === 'chat'
                    ? 'bg-red-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                <span>AI Assistant Chat</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeStudioTab === 'transcribe'}
                onClick={() => setActiveStudioTab('transcribe')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  activeStudioTab === 'transcribe'
                    ? 'bg-red-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <FileAudio className="w-3.5 h-3.5" />
                <span>Audio Transcribe</span>
              </button>
            </div>

            <div className="text-[11px] font-mono text-zinc-500">
              {activeStudioTab === 'live'
                ? 'Model: gemini-4-live · 16kHz in / 24kHz out'
                : activeStudioTab === 'chat'
                  ? `Model: ${chatModel}`
                  : 'Models: gemini-3.5-transcribe-live & gemini-3.5-transcribe'}
            </div>
          </div>

          {/* TAB 1: Real-time Voice Conversation (gemini-4-live) */}
          {activeStudioTab === 'live' && (
            <div className="well-3d rounded-lg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-zinc-300">
                  Talk directly with Fizain Metadata in real time while your files process using{' '}
                  <span className="font-mono text-zinc-100">{narrator.voiceName}</span> deep voice.
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {liveStatus === 'connected' || liveStatus === 'connecting' ? (
                    <button
                      type="button"
                      onClick={stopLiveVoiceSession}
                      className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <MicOff className="w-3.5 h-3.5" />
                      <span>End Voice Call</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startLiveVoiceSession()}
                      className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Start Voice Call</span>
                    </button>
                  )}
                </div>
              </div>

              {liveError && (
                <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg px-3 py-2">
                  {liveError}
                </div>
              )}

              <div className="rounded-lg bg-black/50 border border-white/6 p-3 h-40 overflow-y-auto space-y-2 text-xs">
                {liveTranscripts.length === 0 ? (
                  <div className="text-zinc-500">
                    {liveStatus === 'connecting'
                      ? 'Connecting real-time audio session...'
                      : liveStatus === 'connected'
                        ? 'Connected — speak naturally into your microphone or send a question below.'
                        : 'Click "Start Voice Call" to talk in real time and hear live deep-voice guidance.'}
                  </div>
                ) : (
                  liveTranscripts.map((entry) => (
                    <div key={entry.id} className="leading-relaxed">
                      <span
                        className={`font-semibold mr-2 ${
                          entry.speaker === 'AI Guide' ? 'text-red-400' : 'text-zinc-300'
                        }`}
                      >
                        {entry.speaker}:
                      </span>
                      <span className="text-zinc-200">{entry.text}</span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleSendLiveText} className="flex items-center gap-2">
                <input
                  type="text"
                  value={liveTextInput}
                  onChange={(e) => setLiveTextInput(e.target.value)}
                  disabled={liveStatus !== 'connected'}
                  placeholder={
                    liveStatus === 'connected'
                      ? 'Or type a prompt into the live voice call...'
                      : 'Start a live voice call to speak or type...'
                  }
                  className="flex-1 bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={liveStatus !== 'connected' || !liveTextInput.trim()}
                  className="btn-3d-dark px-3.5 py-2 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send</span>
                </button>
              </form>
            </div>
          )}

          {/* TAB 2: Multi-Turn Gemini Chatbot (gemini-4-hydrogen & gemini-3.5-flash-lite) */}
          {activeStudioTab === 'chat' && (
            <div className="well-3d rounded-lg p-3.5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-0.5 bg-black/50 border border-white/8 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setChatModel('gemini-4-hydrogen')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      chatModel === 'gemini-4-hydrogen'
                        ? 'bg-red-600 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    General · Hydrogen
                  </button>
                  <button
                    type="button"
                    onClick={() => setChatModel('gemini-3.5-flash-lite')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      chatModel === 'gemini-3.5-flash-lite'
                        ? 'bg-red-600 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Fast · Flash Lite
                  </button>
                </div>

                <input
                  type="text"
                  value={chatRoleInstruction}
                  onChange={(e) => setChatRoleInstruction(e.target.value)}
                  aria-label="Assistant System Role Instruction"
                  placeholder="System instruction role..."
                  className="flex-1 bg-black/50 border border-white/8 rounded-lg px-2.5 py-1 text-[11px] text-zinc-300 focus:outline-none focus:border-red-500/60"
                />
              </div>

              <div
                ref={chatThreadRef}
                className="rounded-lg bg-black/50 border border-white/6 p-3 h-52 overflow-y-auto space-y-2.5 text-xs"
              >
                {chatMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col gap-1 ${
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 leading-relaxed whitespace-pre-wrap ${
                        msg.role === 'user'
                          ? 'bg-red-600/25 border border-red-500/40 text-zinc-100'
                          : 'bg-zinc-900/90 border border-white/8 text-zinc-200'
                      }`}
                    >
                      {msg.text}
                    </div>
                    {msg.role === 'model' && (
                      <div className="flex items-center gap-2 text-[10px] font-mono text-zinc-500">
                        <span>{msg.modelUsed || chatModel}</span>
                        <span>·</span>
                        <button
                          type="button"
                          onClick={() => {
                            void deepVoiceNarrator.unlockAudio();
                            deepVoiceNarrator.enqueue(msg.text, { priority: 'high', force: true });
                          }}
                          className="text-red-400 hover:text-red-300 cursor-pointer"
                        >
                          Read in Deep Voice
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {chatLoading && (
                  <div className="text-zinc-400 font-mono text-[11px]">Thinking...</div>
                )}
              </div>

              {chatError && (
                <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg px-3 py-2">
                  {chatError}
                </div>
              )}

              <form onSubmit={(e) => void handleSendChat(e)} className="flex items-center gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Ask about Adobe Stock/Shutterstock rules, tags, or pipeline progress..."
                  className="flex-1 bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
                />
                <button
                  type="submit"
                  disabled={chatLoading || !chatInput.trim()}
                  className="btn-3d-red px-4 py-2 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send</span>
                </button>
              </form>
            </div>
          )}

          {/* TAB 3: Audio Transcription (gemini-3.5-transcribe-live & gemini-3.5-transcribe) */}
          {activeStudioTab === 'transcribe' && (
            <div className="well-3d rounded-lg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {transcribeLiveState === 'idle' ? (
                    <button
                      type="button"
                      onClick={() => void startLiveTranscription()}
                      className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Live Mic Transcribe</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopTranscribeLive}
                      className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>Stop Mic</span>
                    </button>
                  )}

                  <label className="btn-3d-dark px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                    <FileAudio className="w-3.5 h-3.5 text-red-400" />
                    <span>{transcribeLoading ? 'Transcribing File...' : 'Upload Audio File'}</span>
                    <input
                      type="file"
                      accept="audio/*"
                      className="sr-only"
                      disabled={transcribeLoading}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        void handleAudioFileUpload(file);
                      }}
                    />
                  </label>
                </div>

                {finalTranscript && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void deepVoiceNarrator.unlockAudio();
                        deepVoiceNarrator.enqueue(finalTranscript.slice(0, 800), {
                          priority: 'high',
                          force: true,
                        });
                      }}
                      className="btn-3d-dark px-2.5 py-1 rounded text-[11px] text-zinc-200 cursor-pointer whitespace-nowrap"
                    >
                      Speak in Deep Voice
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFinalTranscript('');
                        setInterimTranscript('');
                      }}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {transcribeError && (
                <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg px-3 py-2">
                  {transcribeError}
                </div>
              )}

              <div className="rounded-lg bg-black/50 border border-white/6 p-3 min-h-[104px] max-h-44 overflow-y-auto text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap">
                {finalTranscript || interimTranscript ? (
                  <>
                    <span>{finalTranscript}</span>
                    {interimTranscript && (
                      <span className="text-zinc-500 italic">
                        {finalTranscript ? ' ' : ''}
                        {interimTranscript}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-zinc-500">
                    Start live microphone transcription or upload a pre-recorded audio clip (MP3, WAV, M4A, WEBM) to convert speech into text.
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
