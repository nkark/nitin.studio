/**
 * Audio Engine for nitin.studio:
 * - Plays custom soundtrack cleanly through native HTMLAudioElement (reliable across all browsers/WebViews)
 * - Exposes currentTime, duration, seek(ratio), and restart() for the CarPlay / Spotify Now Playing bar
 * - Synthesizes crisp, subtle tactile UI tap feedback via Web Audio
 */
export function createAudioEngine(initialUrl) {
  let tapCtx = null;
  let audioEl = null;
  let isPlaying = false;

  function ensureAudio() {
    if (!audioEl) {
      audioEl = new Audio(initialUrl);
      audioEl.loop = true;
      audioEl.preload = 'metadata';
      audioEl.volume = 0.78;
    }
    return audioEl;
  }

  function playTap(freq = 640) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!tapCtx) tapCtx = new AudioCtx();
      if (tapCtx.state === 'suspended') tapCtx.resume().catch(() => {});
      const now = tapCtx.currentTime;
      const osc = tapCtx.createOscillator();
      const gain = tapCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.62, now + 0.03);
      gain.gain.setValueAtTime(0.028, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.034);
      osc.connect(gain);
      gain.connect(tapCtx.destination);
      osc.start(now);
      osc.stop(now + 0.038);
    } catch {
      // Ignore if blocked prior to gesture
    }
  }

  async function togglePlay() {
    const el = ensureAudio();
    playTap(isPlaying ? 520 : 760);
    if (isPlaying) {
      el.pause();
      isPlaying = false;
    } else {
      try {
        await el.play();
        isPlaying = true;
      } catch (err) {
        console.warn('Audio playback prevented:', err);
        isPlaying = false;
      }
    }
    return isPlaying;
  }

  function restart() {
    const el = ensureAudio();
    playTap(600);
    el.currentTime = 0;
  }

  function seek(ratio) {
    const el = ensureAudio();
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 96;
    el.currentTime = Math.max(0, Math.min(dur, ratio * dur));
  }

  function getProgress() {
    const dur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 96;
    const cur = audioEl ? audioEl.currentTime : 0;
    return { currentTime: cur, duration: dur, ratio: cur / dur };
  }

  return {
    togglePlay,
    restart,
    seek,
    playTap,
    getProgress,
    get isPlaying() {
      return isPlaying;
    },
  };
}
