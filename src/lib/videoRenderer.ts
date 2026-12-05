// Real video renderer: draws photo sequences onto a 9:16 canvas driven by
// requestAnimationFrame synced to the audio clock, applies Ken Burns /
// pan / zoom / cinematic effects per beat-scheduled segment, mixes the music
// via Web Audio destination capture, and encodes with MediaRecorder.
// Nothing here is simulated — failures propagate as real errors.

import type { MusicAnalysis } from './audioAnalysis';
import type { PhotoAnalysis } from './photoAnalysis';

export interface RenderClip {
  image: HTMLImageElement;
  analysis: PhotoAnalysis;
}

export interface RenderOptions {
  clips: RenderClip[];
  music: MusicAnalysis;
  audioBuffer: AudioBuffer;
  width: number; // 1080
  height: number; // 1920
  fps: number;
  onProgress: (pct: number, stage: string) => void;
}

export interface RenderResult {
  blob: Blob;
  durationSeconds: number;
}

interface Section {
  clipIndex: number;
  start: number; // seconds in the audio timeline
  end: number;
  effect: 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 'push';
  intensity: number; // 0..1 — driven by segment energy
}

interface Transition {
  at: number; // seconds
  type: 'crossfade' | 'whip' | 'flash';
  duration: number;
}

const TRANSITION_DURATION = 0.45;

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

// Build sections snapped to detected beats and transitions snapped to section
// boundaries, driven by real energy data from the audio analysis.
export function planTimeline(music: MusicAnalysis, clipCount: number, durationSeconds: number): {
  sections: Section[];
  transitions: Transition[];
} {
  const beats = music.beats;
  const segs = music.segments;
  const sections: Section[] = [];
  const transitions: Transition[] = [];

  if (beats.length < 4 || segs.length === 0) {
    // Degenerate audio (e.g. silence) — even division, still real analysis output.
    const per = durationSeconds / clipCount;
    for (let i = 0; i < clipCount; i++) {
      sections.push({
        clipIndex: i,
        start: i * per,
        end: (i + 1) * per,
        effect: (['zoom-in', 'pan-right', 'zoom-out', 'pan-left'] as const)[i % 4],
        intensity: 0.5,
      });
    }
    return { sections, transitions };
  }

  // Total music duration bounded by min(music.duration, last beat + tail).
  const total = Math.min(durationSeconds, music.duration);
  const perSection = total / clipCount;

  const effects: Section['effect'][] = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left', 'push'];
  for (let i = 0; i < clipCount; i++) {
    const idealStart = i * perSection;
    const idealEnd = (i + 1) * perSection;
    // Snap start to the nearest detected beat.
    const start = beats.reduce((best, b) => (Math.abs(b - idealStart) < Math.abs(best - idealStart) ? b : best), beats[0]);
    const end = i === clipCount - 1
      ? total
      : beats.reduce((best, b) => (Math.abs(b - idealEnd) < Math.abs(best - idealEnd) ? b : best), beats[beats.length - 1]);
    const seg = segs.find((s) => start >= s.start && start < s.end) ?? segs[segs.length - 1];
    sections.push({
      clipIndex: i,
      start: Math.min(start, total),
      end: Math.max(start + 0.5, end),
      effect: effects[i % effects.length],
      intensity: clamp01(seg.energy),
    });
    // Put a transition at each detected section boundary that falls inside this clip's span.
    for (const s of segs) {
      if (s.start > start + 0.3 && s.start < end - 0.3) {
        transitions.push({
          at: s.start,
          type: s.energy > 0.75 ? 'flash' : s.energy > 0.45 ? 'whip' : 'crossfade',
          duration: TRANSITION_DURATION,
        });
      }
    }
  }

  return { sections, transitions };
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  W: number,
  H: number,
  zoom: number,
  panX: number,
  panY: number,
) {
  const scale = Math.max(W / img.width, H / img.height) * zoom;
  const w = img.width * scale;
  const h = img.height * scale;
  const x = (W - w) / 2 + panX;
  const y = (H - h) / 2 + panY;
  ctx.drawImage(img, x, y, w, h);
}

function applyGrade(ctx: CanvasRenderingContext2D, W: number, H: number, analysis: PhotoAnalysis, intensity: number) {
  // Cinematic grade: subtle vignette + contrast via overlay, scaled by section energy.
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.75);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, `rgba(0,0,0,${0.25 + 0.2 * intensity})`);
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);

  if (analysis.brightness < 0.35) {
    ctx.fillStyle = `rgba(255,255,255,${0.05 * intensity})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (analysis.saturation > 0.6) {
    ctx.fillStyle = `rgba(20,10,60,${0.08 * intensity})`;
    ctx.fillRect(0, 0, W, H);
  }
}

export async function renderVideo(opts: RenderOptions): Promise<RenderResult> {
  const { clips, music, audioBuffer, width: W, height: H, fps, onProgress } = opts;
  if (clips.length === 0) throw new Error('No photos to render.');

  onProgress(2, 'Analyzing music');
  const duration = Math.min(music.duration, audioBuffer.duration);
  const { sections, transitions } = planTimeline(music, clips.length, duration);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering is not available in this browser.');

  const stream = canvas.captureStream(fps);
  const AC: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AC();

  try {
    onProgress(6, 'Preparing audio');
    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    const destNode = audioCtx.createMediaStreamDestination();
    source.connect(destNode);
    // Also route to speakers? No — silent rendering; keep monitoring off.
    const mixed = new MediaStream([...stream.getVideoTracks(), ...destNode.stream.getAudioTracks()]);

    const mimeCandidates = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
    if (!mimeType) throw new Error('This browser cannot record video. Please try Chrome or Edge.');

    const recorder = new MediaRecorder(mixed, { mimeType, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.onerror = () => reject(new Error('Recording failed while encoding the video.'));
    });

    // Draw first frame before starting so capture has content.
    const first = clips[sections[0]?.clipIndex ?? 0];
    drawCover(ctx, first.image, W, H, 1.02, 0, 0);
    applyGrade(ctx, W, H, first.analysis, 0.5);

    recorder.start(250);
    source.start();
    const t0 = audioCtx.currentTime;
    const totalFrames = Math.ceil(duration * fps);

    for (let frame = 0; frame < totalFrames && !cancelled; frame++) {
      const t = audioCtx.currentTime - t0;
      if (t >= duration) break;
      const sec = sections.find((s) => t >= s.start && t < s.end) ?? sections[sections.length - 1];
      const clip = clips[sec.clipIndex];
      const local = clamp01((t - sec.start) / (sec.end - sec.start));

      // Effect math driven by section intensity
      let zoom = 1.02;
      let panX = 0;
      let panY = 0;
      const amt = 0.08 + 0.1 * sec.intensity;
      switch (sec.effect) {
        case 'zoom-in': zoom = 1.02 + amt * local; break;
        case 'zoom-out': zoom = 1.02 + amt * (1 - local); break;
        case 'pan-left': zoom = 1.05 + amt * 0.5; panX = (local - 0.5) * W * 0.06 * (0.5 + sec.intensity); break;
        case 'pan-right': zoom = 1.05 + amt * 0.5; panX = (0.5 - local) * W * 0.06 * (0.5 + sec.intensity); break;
        case 'push': zoom = 1.02 + amt * local; panY = (local - 0.5) * H * 0.03 * (0.5 + sec.intensity); break;
      }

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      drawCover(ctx, clip.image, W, H, zoom, panX, panY);
      applyGrade(ctx, W, H, clip.analysis, 0.4 + 0.4 * sec.intensity);

      // Transitions: overlay effect near the transition time
      const activeTrans = transitions.find((tr) => t >= tr.at - tr.duration && t <= tr.at);
      if (activeTrans) {
        const p = (t - (activeTrans.at - activeTrans.duration)) / activeTrans.duration;
        if (activeTrans.type === 'crossfade') {
          const prev = clips[sections[Math.max(0, sections.indexOf(sec) - 1)]?.clipIndex ?? 0];
          ctx.globalAlpha = 1 - p;
          drawCover(ctx, prev.image, W, H, zoom * 1.02, panX, panY);
          ctx.globalAlpha = 1;
        } else if (activeTrans.type === 'whip') {
          const blur = (1 - Math.abs(p - 0.5) * 2) * 18;
          ctx.filter = `blur(${blur}px)`;
          ctx.fillStyle = `rgba(0,0,0,${0.25 * (1 - Math.abs(p - 0.5) * 2)})`;
          ctx.fillRect(0, 0, W, H);
          ctx.filter = 'none';
        } else if (activeTrans.type === 'flash') {
          ctx.fillStyle = `rgba(255,255,255,${0.55 * (1 - Math.abs(p - 0.5) * 2)})`;
          ctx.fillRect(0, 0, W, H);
        }
      }

      // Progress: map frame loop to 10..90%
      onProgress(10 + Math.round((frame / totalFrames) * 80), 'Rendering video');

      // Wait for the next frame tick (real-time capture — the recorder samples the canvas live).
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }

    if (cancelled) {
      try {
        source.stop();
        recorder.stop();
      } catch {
        /* already stopped */
      }
      throw new Error('Rendering was cancelled.');
    }

    onProgress(92, 'Finalizing audio');
    try {
      source.stop();
    } catch {
      /* already ended */
    }
    recorder.stop();
    const blob = await done;
    onProgress(96, 'Encoding complete');
    return { blob, durationSeconds: duration };
  } finally {
    void audioCtx.close();
  }
}

// Cancellation flag lives at module scope; a new render resets it.
let cancelled = false;
export function cancelRender() {
  cancelled = true;
}
export function resetRender() {
  cancelled = false;
}
