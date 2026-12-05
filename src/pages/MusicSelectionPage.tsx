import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, UploadCloud, Music4, Play, Pause, Loader2, CheckCircle2,
  AlertCircle, Clock3, Library, Sparkles, X, ShieldCheck, Volume2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { navigate, type Route } from '@/lib/router';
import { useAuth } from '@/context/AuthContext';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { DashboardNav, MobileNav } from '@/components/dashboard/DashboardNav';
import { useAudioController } from '@/lib/useAudioController';

const MAX_AUDIO_MB = 20;
const MAX_AUDIO_SECONDS = 50;
const DURATION_ERROR = 'Songs longer than 50 seconds are not allowed. Please choose a song up to 50 seconds.';
const ALLOWED_AUDIO = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac'];
const ALLOWED_EXT = ['mp3', 'wav', 'm4a'];

interface CatalogTrack {
  id: string;
  title: string;
  artist: string;
  duration_seconds: number;
  mood: string;
  storage_path: string;
}

type Tab = 'library' | 'upload';

interface SavedSelection {
  kind: 'library' | 'upload';
  trackId: string | null;
  path: string | null;
  title: string;
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatMB(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

function MusicInner({ route }: { route: Route }) {
  const { user } = useAuth();
  const projectId = route.query.get('project');
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>('library');
  const [tracks, setTracks] = useState<CatalogTrack[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [projectTitle, setProjectTitle] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedSelection | null>(null);
  const [savedPreviewUrl, setSavedPreviewUrl] = useState<string | null>(null);
  const [savedPreviewError, setSavedPreviewError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SavedSelection | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const { playingId, isBuffering, playError, toggle, stop } = useAudioController();

  const clearLocalAudio = () => {
    // Stops playback (the shared controller) and frees the object URL.
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioFile(null);
    setAudioUrl(null);
  };

  // Stop all playback when leaving the page or switching projects.
  useEffect(() => {
    stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    return () => {
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load project + its existing selection (restore on reopen)
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('projects')
        .select('title, music_kind, music_track_id, music_storage_path, music_title')
        .eq('id', projectId)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) return;
      setProjectTitle(data.title);
      if (data.music_kind) {
        setSaved({
          kind: data.music_kind as 'library' | 'upload',
          trackId: data.music_track_id,
          path: data.music_storage_path,
          title: data.music_title ?? '',
        });
        setSelected({
          kind: data.music_kind as 'library' | 'upload',
          trackId: data.music_track_id,
          path: data.music_storage_path,
          title: data.music_title ?? '',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Fetch a short-lived signed URL for the saved upload so it can be previewed.
  useEffect(() => {
    if (!saved || saved.kind !== 'upload' || !saved.path) {
      setSavedPreviewUrl(null);
      return;
    }
    let cancelled = false;
    setSavedPreviewError(null);
    (async () => {
      const { data, error } = await supabase.storage
        .from('project-audio')
        .createSignedUrl(saved.path!, 600);
      if (cancelled) return;
      if (error || !data?.signedUrl) {
        setSavedPreviewError('Your saved track could not be loaded for preview.');
        setSavedPreviewUrl(null);
        return;
      }
      setSavedPreviewUrl(data.signedUrl);
    })();
    return () => {
      cancelled = true;
    };
  }, [saved]);

  // Load catalog (currently empty → awaiting-configuration state)
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.from('music_tracks').select('*').order('mood');
      if (error) {
        setCatalogError('We could not load the music library. Please refresh to try again.');
        setTracks([]);
        return;
      }
      setTracks(data ?? []);
    })();
  }, []);

  const acceptAudio = (file: File) => {
    setAudioError(null);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!ALLOWED_AUDIO.includes(file.type) && !ALLOWED_EXT.includes(ext)) {
      setAudioError(`"${file.name}" is not a supported audio format. Use MP3, WAV or M4A.`);
      return;
    }
    if (file.size > MAX_AUDIO_MB * 1024 * 1024) {
      setAudioError(`"${file.name}" is larger than ${MAX_AUDIO_MB}MB.`);
      return;
    }
    // Read the real duration from the audio metadata BEFORE anything is uploaded.
    const probe = document.createElement('audio');
    probe.preload = 'metadata';
    const probeUrl = URL.createObjectURL(file);
    probe.onloadedmetadata = () => {
      URL.revokeObjectURL(probeUrl);
      if (!Number.isFinite(probe.duration)) {
        setAudioError(`"${file.name}" could not be read. The file may be corrupted — try re-exporting it.`);
        return;
      }
      if (probe.duration > MAX_AUDIO_SECONDS) {
        setAudioError(DURATION_ERROR);
        return;
      }
      stop();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioFile(file);
      setAudioUrl(URL.createObjectURL(file));
      setSelected({ kind: 'upload', trackId: null, path: null, title: file.name.replace(/\.[^.]+$/, '') });
    };
    probe.onerror = () => {
      URL.revokeObjectURL(probeUrl);
      setAudioError(`"${file.name}" could not be read. The file may be corrupted — try re-exporting it.`);
    };
    probe.src = probeUrl;
  };

  const removeLocalAudio = () => {
    stop();
    clearLocalAudio();
    // If the removed file was a new (unsaved) pick, fall back to the saved selection.
    setSelected((cur) => (cur?.kind === 'upload' && !cur.path ? (saved ?? null) : cur));
  };

  const selectLibraryTrack = (track: CatalogTrack) => {
    if (track.duration_seconds > MAX_AUDIO_SECONDS) {
      setSaveMessage({ ok: false, text: DURATION_ERROR });
      return;
    }
    stop();
    clearLocalAudio();
    setSelected({ kind: 'library', trackId: track.id, path: track.storage_path, title: track.title });
  };

  const cancelChanges = () => {
    stop();
    clearLocalAudio();
    setSelected(saved);
    setSaveMessage(null);
  };

  const saveSelection = async () => {
    if (!selected || !projectId || !user) return;
    // An upload pick needs a new file (or an already-stored path from a previous save).
    if (selected.kind === 'upload' && !audioFile && !selected.path) return;
    // Re-check duration at save time so the limit cannot be bypassed.
    if (selected.kind === 'upload' && audioFile) {
      const probe = document.createElement('audio');
      probe.preload = 'metadata';
      const probeOk = await new Promise<boolean>((resolve) => {
        const probeUrl = URL.createObjectURL(audioFile);
        probe.onloadedmetadata = () => {
          URL.revokeObjectURL(probeUrl);
          resolve(Number.isFinite(probe.duration) && probe.duration <= MAX_AUDIO_SECONDS);
        };
        probe.onerror = () => {
          URL.revokeObjectURL(probeUrl);
          resolve(false);
        };
        probe.src = probeUrl;
      });
      if (!probeOk) {
        setSaveMessage({ ok: false, text: DURATION_ERROR });
        return;
      }
    }
    // Library tracks obey the same duration cap, re-checked at save time.
    if (selected.kind === 'library' && selected.trackId) {
      const track = tracks?.find((t) => t.id === selected.trackId);
      if (track && track.duration_seconds > MAX_AUDIO_SECONDS) {
        setSaveMessage({ ok: false, text: DURATION_ERROR });
        return;
      }
    }
    stop();
    setSaving(true);
    setSaveMessage(null);
    try {
      let next: SavedSelection = selected;
      if (selected.kind === 'upload' && audioFile) {
        const previousPath = saved?.kind === 'upload' ? saved.path : null;
        const ext = audioFile.name.split('.').pop()?.toLowerCase() ?? 'mp3';
        const path = `${user.id}/${projectId}/music-${Date.now()}.${ext}`;
        setUploadProgress(30);
        const { error: upError } = await supabase.storage
          .from('project-audio')
          .upload(path, audioFile, { contentType: audioFile.type });
        if (upError) throw new Error('Your audio file could not be uploaded. Please try again.');
        setUploadProgress(70);
        const { error: dbError } = await supabase
          .from('projects')
          .update({
            music_kind: 'upload',
            music_track_id: null,
            music_storage_path: path,
            music_title: selected.title,
          })
          .eq('id', projectId);
        if (dbError) {
          await supabase.storage.from('project-audio').remove([path]);
          throw new Error('Your music choice could not be saved. Please try again.');
        }
        setUploadProgress(100);
        next = { kind: 'upload', trackId: null, path, title: selected.title };
        // Replace the old file so storage doesn't accumulate orphans.
        if (previousPath && previousPath !== path) {
          await supabase.storage.from('project-audio').remove([previousPath]);
        }
        clearLocalAudio();
      } else if (selected.kind === 'library' && selected.trackId) {
        const track = tracks?.find((t) => t.id === selected.trackId);
        const { error: dbError } = await supabase
          .from('projects')
          .update({
            music_kind: 'library',
            music_track_id: selected.trackId,
            music_storage_path: track?.storage_path ?? null,
            music_title: track?.title ?? null,
          })
          .eq('id', projectId);
        if (dbError) throw new Error('Your music choice could not be saved. Please try again.');
        next = { kind: 'library', trackId: selected.trackId, path: track?.storage_path ?? null, title: track?.title ?? '' };
      }
      setSaved(next);
      setSelected(next);
      setSaveMessage({ ok: true, text: 'Your music selection has been saved to this project.' });
      setTimeout(() => navigate('/dashboard'), 1600);
    } catch (err) {
      setSaveMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const libraryConfigured = tracks !== null && tracks.length > 0;
  const hasChanges =
    (selected?.kind !== saved?.kind) ||
    (selected?.trackId ?? null) !== (saved?.trackId ?? null) ||
    (selected?.path ?? null) !== (saved?.path ?? null) ||
    (!selected && !!audioFile);

  return (
    <div className="flex min-h-screen bg-ink-950">
      <DashboardNav active="create" />
      <main className="flex-1 px-6 sm:px-10 py-10 pb-28 lg:pb-10 max-w-5xl">
        {!projectId ? (
          <div className="text-center py-24">
            <Music4 className="w-10 h-10 text-ink-500 mx-auto" />
            <p className="mt-4 text-white font-medium">No project selected</p>
            <p className="mt-1 text-sm text-ink-400">Create a project with photos first, then choose its music.</p>
            <button
              onClick={() => navigate('/create')}
              className="mt-6 px-6 py-3 rounded-full bg-gradient-to-r from-gold-400 to-gold-600 text-ink-950 font-semibold text-sm hover:opacity-90"
            >
              Generate a Shorts Video
            </button>
          </div>
        ) : (
          <>
            <button
              onClick={() => navigate('/dashboard')}
              className="flex items-center gap-1.5 text-sm text-ink-400 hover:text-white transition-colors mb-8"
            >
              <ArrowLeft className="w-4 h-4" /> Back to dashboard
            </button>

            <div className="mb-10">
              <p className="text-xs uppercase tracking-[0.25em] text-gold-400 mb-2">Step 2 of 4 — Choose Music</p>
              <h1 className="text-3xl text-white">Soundtrack</h1>
              {projectTitle && <p className="mt-1 text-sm text-ink-500">for {projectTitle}</p>}
              <p className="mt-2 text-sm text-ink-400">
                Pick a track from the library or upload a song you have the rights to use.
              </p>
            </div>

            {/* Currently saved on this project */}
            {saved && (
              <div className="mb-8 rounded-2xl border border-teal-500/25 bg-teal-500/5 p-5 flex flex-col sm:flex-row sm:items-center gap-4">
                <span className="w-11 h-11 rounded-xl bg-teal-500/15 border border-teal-500/30 flex items-center justify-center shrink-0">
                  <Volume2 className="w-5 h-5 text-teal-accent" />
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs uppercase tracking-wide text-teal-accent/80 mb-0.5">Saved on this project</p>
                  <p className="text-white font-medium truncate">
                    {saved.title || 'Uploaded track'}
                    <span className="text-ink-400 font-normal"> · {saved.kind === 'upload' ? 'your upload' : 'library'}</span>
                  </p>
                  {saved.kind === 'upload' && savedPreviewError && (
                    <p className="mt-1 text-xs text-red-300">{savedPreviewError}</p>
                  )}
                </div>
                {saved.kind === 'upload' && savedPreviewUrl && (
                  <button
                    onClick={() => toggle('saved', savedPreviewUrl)}
                    aria-label={playingId === 'saved' ? 'Pause saved track' : 'Play saved track'}
                    className="w-10 h-10 rounded-full bg-gold-500/15 border border-gold-500/30 flex items-center justify-center text-gold-400 hover:bg-gold-500/25 transition-colors shrink-0"
                  >
                    {playingId === 'saved' ? (
                      isBuffering ? <Loader2 className="w-4 h-4 animate-spin" /> : <Pause className="w-4 h-4" />
                    ) : (
                      <Play className="w-4 h-4" />
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Tabs */}
            <div className="flex gap-2 mb-8 p-1.5 rounded-2xl bg-ink-800/60 border border-white/5 w-fit">
              {([
                { id: 'library' as Tab, label: 'Music Library', icon: Library },
                { id: 'upload' as Tab, label: 'Upload Your Music', icon: UploadCloud },
              ]).map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium transition-all ${
                    tab === t.id
                      ? 'bg-gradient-to-r from-gold-400 to-gold-600 text-ink-950'
                      : 'text-ink-300 hover:text-white'
                  }`}
                >
                  <t.icon className="w-4 h-4" /> {t.label}
                </button>
              ))}
            </div>

            {playError && (
              <div className="mb-6 flex items-center gap-2 p-4 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">
                <AlertCircle className="w-4 h-4" /> {playError}
              </div>
            )}

            {tab === 'library' && (
              <div className="rounded-3xl border border-white/5 bg-ink-800/60 p-6 sm:p-8">
                {tracks === null ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="w-6 h-6 text-gold-400 animate-spin" />
                  </div>
                ) : catalogError ? (
                  <div className="flex items-center gap-2 p-4 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">
                    <AlertCircle className="w-4 h-4" /> {catalogError}
                  </div>
                ) : !libraryConfigured ? (
                  <div className="text-center py-10">
                    <span className="w-14 h-14 rounded-2xl bg-gold-500/10 border border-gold-500/25 flex items-center justify-center mx-auto">
                      <ShieldCheck className="w-7 h-7 text-gold-400" />
                    </span>
                    <p className="mt-5 text-white font-medium">Music library awaiting configuration</p>
                    <p className="mt-2 text-sm text-ink-400 max-w-md mx-auto leading-relaxed">
                      FRAME AI only shows tracks we have a valid license to use. A licensed music
                      provider is not connected yet, so the catalog is empty — upload your own
                      track in the meantime, and the library will fill in automatically once a
                      provider is configured.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {tracks
                      .filter((t) => t.duration_seconds <= MAX_AUDIO_SECONDS)
                      .map((t) => (
                      <div key={t.id} className="flex items-center gap-4 py-4">
                        <button
                          onClick={() => toggle(t.id, t.storage_path)}
                          aria-label={playingId === t.id ? 'Pause preview' : 'Play preview'}
                          className="w-10 h-10 rounded-full bg-gold-500/15 border border-gold-500/30 flex items-center justify-center text-gold-400 hover:bg-gold-500/25 transition-colors shrink-0"
                        >
                          {playingId === t.id ? (
                            isBuffering ? <Loader2 className="w-4 h-4 animate-spin" /> : <Pause className="w-4 h-4" />
                          ) : (
                            <Play className="w-4 h-4" />
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <p className="text-white text-sm font-medium truncate">{t.title}</p>
                          <p className="text-xs text-ink-400 truncate">{t.artist} · {t.mood}</p>
                        </div>
                        <span className="hidden sm:flex items-center gap-1 text-xs text-ink-400 shrink-0">
                          <Clock3 className="w-3.5 h-3.5" /> {formatDuration(t.duration_seconds)}
                        </span>
                        <button
                          onClick={() => selectLibraryTrack(t)}
                          className={`px-4 py-2 rounded-full text-xs font-semibold transition-colors shrink-0 ${
                            selected?.trackId === t.id
                              ? 'bg-teal-500/20 text-teal-accent border border-teal-500/40'
                              : 'bg-ink-700 text-ink-200 hover:bg-ink-600 border border-white/10'
                          }`}
                        >
                          {selected?.trackId === t.id ? 'Selected' : 'Select'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'upload' && (
              <div className="space-y-5">
                <div
                  onClick={() => inputRef.current?.click()}
                  className="cursor-pointer rounded-3xl border-2 border-dashed border-white/10 bg-ink-800/40 hover:border-gold-500/40 hover:bg-ink-800/60 transition-all duration-300 p-10 text-center"
                >
                  <input
                    ref={inputRef}
                    type="file"
                    accept=".mp3,.wav,.m4a,audio/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) acceptAudio(f);
                      e.target.value = '';
                    }}
                  />
                  <div className="w-16 h-16 rounded-2xl bg-gold-500/15 border border-gold-500/30 flex items-center justify-center mx-auto">
                    <UploadCloud className="w-8 h-8 text-gold-400" />
                  </div>
                  <p className="mt-5 text-white font-medium">Upload your song</p>
                  <p className="mt-1.5 text-sm text-ink-400">
                    MP3 · WAV · M4A — up to {MAX_AUDIO_MB}MB and 50 seconds. Only upload music you have permission to use.
                  </p>
                </div>

                {audioError && (
                  <div className="flex items-center gap-2 p-4 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">
                    <AlertCircle className="w-4 h-4" /> {audioError}
                  </div>
                )}

                {audioFile && audioUrl && (
                  <div className="rounded-2xl border border-white/5 bg-ink-800/60 p-5 flex flex-col sm:flex-row sm:items-center gap-4">
                    <span className="w-12 h-12 rounded-xl bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
                      <Music4 className="w-6 h-6 text-gold-400" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-white font-medium truncate">{selected?.title || audioFile.name}</p>
                      <p className="text-xs text-ink-400">{formatMB(audioFile.size)}MB · {audioFile.type || 'audio file'}</p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <button
                        onClick={() => toggle('local', audioUrl)}
                        aria-label={playingId === 'local' ? 'Pause preview' : 'Play preview'}
                        className="w-10 h-10 rounded-full bg-gold-500/15 border border-gold-500/30 flex items-center justify-center text-gold-400 hover:bg-gold-500/25 transition-colors"
                      >
                        {playingId === 'local' ? (
                          isBuffering ? <Loader2 className="w-4 h-4 animate-spin" /> : <Pause className="w-4 h-4" />
                        ) : (
                          <Play className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        onClick={removeLocalAudio}
                        aria-label="Remove uploaded audio"
                        className="w-10 h-10 rounded-full bg-ink-800 border border-white/10 flex items-center justify-center text-ink-300 hover:text-red-400 transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {uploadProgress > 0 && uploadProgress < 100 && (
                  <div>
                    <div className="h-2 rounded-full bg-ink-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-gold-400 to-gold-600 transition-all duration-300"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs text-ink-400 text-center">Uploading your track…</p>
                  </div>
                )}
              </div>
            )}

            {/* Save bar */}
            <div className="mt-10 rounded-3xl border border-white/5 bg-ink-800/60 p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div>
                <p className="text-white font-medium flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-gold-400" />
                  {selected ? 'Ready to save' : 'Nothing selected yet'}
                </p>
                <p className="mt-1 text-sm text-ink-400">
                  {selected
                    ? `Selected: ${selected.title || 'Uploaded track'}${selected.kind === 'upload' ? ' (your upload)' : ''}`
                    : 'Choose a library track or upload your own to continue.'}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 shrink-0">
                {hasChanges && saved && (
                  <button
                    onClick={cancelChanges}
                    className="px-6 py-4 rounded-full border border-white/10 text-ink-200 text-sm font-medium hover:bg-white/5 transition-colors"
                  >
                    Cancel
                  </button>
                )}
                <button
                  onClick={() => void saveSelection()}
                  disabled={
                    !selected ||
                    saving ||
                    (selected.kind === 'upload' && !audioFile && !selected.path)
                  }
                  className="flex items-center justify-center gap-2 px-8 py-4 rounded-full bg-gradient-to-r from-gold-400 to-gold-600 text-ink-950 font-semibold hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  {saving ? 'Saving…' : 'Save Music Selection'}
                </button>
              </div>
            </div>

            {saveMessage && (
              <div
                className={`mt-5 flex items-center gap-2 p-4 rounded-xl text-sm ${
                  saveMessage.ok
                    ? 'bg-teal-500/10 border border-teal-500/25 text-teal-accent'
                    : 'bg-red-500/10 border border-red-500/25 text-red-300'
                }`}
              >
                {saveMessage.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                {saveMessage.text}
              </div>
            )}
          </>
        )}
      </main>
      <MobileNav />
    </div>
  );
}

export default function MusicSelectionPage({ route }: { route: Route }) {
  return (
    <ProtectedRoute>
      <MusicInner route={route} />
    </ProtectedRoute>
  );
}
