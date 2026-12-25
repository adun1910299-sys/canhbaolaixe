/**
 * Port AlarmManager từ main.py sang Web Audio API + Vibration API + Giọng nói tiếng Việt + Snooze 30s.
 * - Ưu tiên giọng tiếng Việt có sẵn trên thiết bị (Edge / Android / iPhone — chạy offline).
 * - Tự hạ nhỏ tiếng còi khi đang đọc cảnh báo để nghe rõ tiếng Việt.
 * - Nếu trình duyệt thiếu giọng vi-VN (thường gặp trên Chrome Windows), tự fallback sang âm thanh TTS tiếng Việt.
 */
import { Level } from "./detector.js";

const VOICE_MESSAGES_VI = Object.freeze({
  eyes_closed: "Cảnh báo! Bạn đang nhắm mắt quá lâu. Hãy mở mắt và nghỉ ngơi!",
  perclos_high: "Nguy hiểm! Tần suất nhắm mắt quá cao. Vui lòng dừng xe nghỉ!",
  perclos_warn: "Bạn đang chớp mắt chậm và thường xuyên. Hãy chú ý tập trung.",
  yawning: "Bạn đã ngáp nhiều lần. Hãy cân nhắc dừng xe nghỉ ngơi.",
  head_nod: "Cảnh báo! Bạn đang gật đầu buồn ngủ!",
  head_drop: "Nguy hiểm! Phát hiện gục đầu!",
  head_slump: "Nguy hiểm! Đầu đang gục xuống vai!",
  head_lean: "Cảnh báo! Đầu nghiêng sang bên quá lâu!",
  looking_away: "Chú ý! Hãy nhìn thẳng về phía trước!",
  face_lost: "Không thấy khuôn mặt. Vui lòng kiểm tra camera.",
  no_face_calibration: "Không thấy khuôn mặt. Kiểm tra vị trí điện thoại và ánh sáng.",
});

const TTS_FALLBACK_URL = "https://translate.googleapis.com/translate_tts";
const SIREN_BASE_GAIN = 0.55;
const SIREN_DUCK_GAIN = 0.14;

export class AlarmManager {
  constructor(cfg = {}, muted = false) {
    this.cfg = {
      alarmMinHoldSeconds: 2.0,
      warningBeepInterval: 3.0,
      volume: 1.0,
      vibrate: true,
      voiceAlert: true,
      voiceCooldownDanger: 6.0,
      voiceCooldownWarn: 9.0,
      ...cfg,
    };
    this.muted = muted;
    this._snoozeUntil = 0; // timestamp (s) matching tSec passed to update()
    this._level = Level.NORMAL;
    this._levelSince = 0;
    this._lastBeep = -1e9;
    this._lastVibrate = -1e9;
    this._lastVoice = -1e9;
    this._lastVoiceKey = "";
    this._ctx = null;
    this._sirenNodes = null;
    this._beepTimers = [];
    this._voices = [];
    this._ducking = false;
    this._duckTimer = null;
    this._ttsAudio = null;
    this._speechListenersAttached = false;

    this._initVoices();
  }

  _initVoices() {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      const synth = window.speechSynthesis;
      this._refreshVoices();
      if (!this._speechListenersAttached && typeof synth.addEventListener === "function") {
        this._speechListenersAttached = true;
        synth.addEventListener("voiceschanged", () => this._refreshVoices());
      }
    } catch {
      // ignore
    }
  }

  _refreshVoices() {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
    try {
      const synth = window.speechSynthesis;
      const list = synth.getVoices ? synth.getVoices() : [];
      if (Array.isArray(list) && list.length > 0) {
        this._voices = list;
      }
    } catch {
      // ignore
    }
    return this._voices;
  }

  _findVietnameseVoice() {
    const voices = this._refreshVoices();
    if (!voices || voices.length === 0) return null;

    const viVoices = voices.filter((v) => {
      const lang = (v.lang || "").toLowerCase().replace("_", "-");
      const name = (v.name || "").toLowerCase();
      return (
        lang === "vi" ||
        lang.startsWith("vi-") ||
        name.includes("vietnam") ||
        name.includes("tiếng việt") ||
        name.includes("hoaimy") ||
        name.includes("hoài my") ||
        name.includes("namminh") ||
        name.includes("nam minh") ||
        name.includes("microsoft an")
      );
    });

    if (viVoices.length === 0) return null;

    // Ưu tiên giọng tự nhiên / online / Google Tiếng Việt
    const preferred = viVoices.find((v) => {
      const n = (v.name || "").toLowerCase();
      return n.includes("natural") || n.includes("google") || n.includes("online");
    });
    return preferred || viVoices[0];
  }

  _targetSirenGain() {
    if (this.muted || this._isSnoozed()) return 0;
    const vol = Math.max(0, Math.min(1, this.cfg.volume));
    return vol * (this._ducking ? SIREN_DUCK_GAIN : SIREN_BASE_GAIN);
  }

  _setDucking(active) {
    this._ducking = Boolean(active);
    clearTimeout(this._duckTimer);
    this._duckTimer = null;
    if (this._ducking) {
      // Tự khôi phục âm lượng còi sau tối đa 6s phòng trường hợp event onend không bắn
      this._duckTimer = setTimeout(() => {
        this._setDucking(false);
      }, 6000);
    }
    if (this._sirenNodes && this._sirenNodes.gain && this._ctx) {
      try {
        this._sirenNodes.gain.gain.setTargetAtTime(
          this._targetSirenGain(),
          this._ctx.currentTime,
          0.06
        );
      } catch {
        // ignore
      }
    }
  }

  updateConfig(partial) {
    this.cfg = { ...this.cfg, ...partial };
    if (!this.cfg.voiceAlert) {
      this._cancelSpeech();
    }
    if (this._sirenNodes && this._sirenNodes.gain && this._ctx) {
      this._sirenNodes.gain.gain.setTargetAtTime(
        this._targetSirenGain(),
        this._ctx.currentTime,
        0.05
      );
    }
  }

  /** Gọi trong thao tác chạm đầu tiên của người dùng để mở khóa AudioContext & SpeechSynthesis trên iOS/Android. */
  unlock() {
    if (typeof window === "undefined") return false;
    this._initVoices();
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.resume();
      } catch {
        // ignore
      }
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    if (!this._ctx) {
      this._ctx = new AudioCtx();
    }
    if (this._ctx.state === "suspended") {
      this._ctx.resume().catch(() => {});
    }
    try {
      const osc = this._ctx.createOscillator();
      const gain = this._ctx.createGain();
      gain.gain.value = 0.0001;
      osc.connect(gain);
      gain.connect(this._ctx.destination);
      osc.start();
      osc.stop(this._ctx.currentTime + 0.02);
    } catch (_) {
      // ignore
    }
    return true;
  }

  snooze(seconds = 30, tSec = null) {
    const now = tSec === null ? performance.now() / 1000 : tSec;
    this._snoozeUntil = now + Math.max(1, seconds);
    this._stop();
    this._cancelSpeech();
    return this._snoozeUntil;
  }

  cancelSnooze() {
    this._snoozeUntil = 0;
    if (!this.muted && this._level === Level.DANGER) {
      this._startDanger();
    }
  }

  getSnoozeRemaining(tSec = null) {
    const now = tSec === null ? performance.now() / 1000 : tSec;
    return Math.max(0, this._snoozeUntil - now);
  }

  _isSnoozed(tSec = null) {
    return this.getSnoozeRemaining(tSec) > 0;
  }

  update(level, tSec, reasons = []) {
    let nextLevel = level;
    if (
      this._level === Level.DANGER &&
      nextLevel < Level.DANGER &&
      tSec - this._levelSince < this.cfg.alarmMinHoldSeconds
    ) {
      nextLevel = Level.DANGER;
    }

    const silenced = this.muted || this._isSnoozed(tSec);

    if (nextLevel !== this._level) {
      this._stop();
      if (nextLevel === Level.NORMAL) {
        this._cancelSpeech();
        this._lastVoiceKey = "";
      }
      this._level = nextLevel;
      this._levelSince = tSec;
      if (nextLevel === Level.DANGER && !silenced) {
        this._startDanger();
        this._lastVibrate = tSec;
      }
    }

    if (silenced) {
      this._stop();
      this._cancelSpeech();
      return this._level;
    }

    if (nextLevel === Level.WARNING && tSec - this._lastBeep >= this.cfg.warningBeepInterval) {
      this._lastBeep = tSec;
      this._playWarning();
    } else if (nextLevel === Level.DANGER) {
      if (!this._sirenNodes) {
        this._startDanger();
      }
      if (tSec - this._lastVibrate >= 1.2) {
        this._lastVibrate = tSec;
        this._triggerVibrate([350, 120, 350, 120, 350]);
      }
    }

    // Đọc giọng nói tiếng Việt theo lý do ưu tiên nhất
    if (this.cfg.voiceAlert && nextLevel >= Level.WARNING && reasons.length > 0) {
      const primaryKey = this._pickVoiceReason(reasons);
      const cooldown =
        nextLevel === Level.DANGER ? this.cfg.voiceCooldownDanger : this.cfg.voiceCooldownWarn;
      if (
        primaryKey &&
        (primaryKey !== this._lastVoiceKey || tSec - this._lastVoice >= cooldown)
      ) {
        this._lastVoice = tSec;
        this._lastVoiceKey = primaryKey;
        this.speak(VOICE_MESSAGES_VI[primaryKey], nextLevel === Level.DANGER);
      }
    }

    return this._level;
  }

  _pickVoiceReason(reasons) {
    const priority = [
      "eyes_closed",
      "head_drop",
      "head_slump",
      "head_nod",
      "head_lean",
      "perclos_high",
      "looking_away",
      "yawning",
      "perclos_warn",
      "face_lost",
      "no_face_calibration",
    ];
    for (const k of priority) {
      if (reasons.includes(k)) return k;
    }
    return null;
  }

  _speakNative(text, viVoice, urgent) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
    try {
      const synth = window.speechSynthesis;
      if (synth.speaking && !urgent) return false;
      if (urgent) synth.cancel();
      if (typeof synth.resume === "function") synth.resume();

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "vi-VN";
      utter.rate = urgent ? 1.05 : 1.0;
      utter.pitch = 1.0;
      utter.volume = Math.max(0, Math.min(1, this.cfg.volume));
      if (viVoice) utter.voice = viVoice;

      utter.onstart = () => this._setDucking(true);
      utter.onend = () => this._setDucking(false);
      utter.onerror = () => this._setDucking(false);

      this._setDucking(true);
      synth.speak(utter);
      return true;
    } catch {
      this._setDucking(false);
      return false;
    }
  }

  _speakOnlineFallback(text, urgent) {
    if (typeof document === "undefined" || typeof navigator === "undefined" || navigator.onLine === false) {
      return false;
    }
    try {
      if (this._ttsAudio) {
        if (!urgent && !this._ttsAudio.paused && !this._ttsAudio.ended) {
          return false;
        }
        this._stopFallbackAudio();
      }
      const audio = document.createElement("audio");
      audio.referrerPolicy = "no-referrer";
      audio.preload = "auto";
      audio.volume = Math.max(0, Math.min(1, this.cfg.volume));
      audio.src = `${TTS_FALLBACK_URL}?ie=UTF-8&client=gtx&tl=vi&q=${encodeURIComponent(text)}`;

      audio.onplay = () => this._setDucking(true);
      audio.onended = () => {
        if (this._ttsAudio === audio) this._ttsAudio = null;
        this._setDucking(false);
      };
      audio.onerror = () => {
        if (this._ttsAudio === audio) this._ttsAudio = null;
        this._setDucking(false);
        // Nếu online TTS lỗi thì fallback về SpeechSynthesis mặc định
        this._speakNative(text, this._findVietnameseVoice(), urgent);
      };

      this._ttsAudio = audio;
      this._setDucking(true);
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (this._ttsAudio === audio) this._ttsAudio = null;
          this._setDucking(false);
          this._speakNative(text, this._findVietnameseVoice(), urgent);
        });
      }
      return true;
    } catch {
      this._setDucking(false);
      return false;
    }
  }

  speak(text, urgent = false) {
    if (!text || typeof window === "undefined") return false;
    const viVoice = this._findVietnameseVoice();
    // 1. Có giọng tiếng Việt cài sẵn trên máy (Android / iOS / Edge) -> dùng ngay (hoạt động offline)
    if (viVoice) {
      this._stopFallbackAudio();
      return this._speakNative(text, viVoice, urgent);
    }
    // 2. Thiếu giọng vi-VN (thường gặp trên Chrome Windows) -> thử phát âm thanh tiếng Việt online
    if (this._speakOnlineFallback(text, urgent)) {
      return true;
    }
    // 3. Mất mạng và không có giọng vi-VN -> fallback về SpeechSynthesis mặc định
    return this._speakNative(text, null, urgent);
  }

  _stopFallbackAudio() {
    if (!this._ttsAudio) return;
    try {
      this._ttsAudio.pause();
      this._ttsAudio.removeAttribute("src");
      this._ttsAudio.load();
    } catch {
      // ignore
    }
    this._ttsAudio = null;
  }

  _cancelSpeech() {
    this._stopFallbackAudio();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this._setDucking(false);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.muted) {
      this._stop();
      this._cancelSpeech();
    } else if (this._level === Level.DANGER && !this._isSnoozed()) {
      this._startDanger();
    }
    return this.muted;
  }

  testWarning() {
    this.unlock();
    this._playWarning(true);
  }

  testDanger(durationMs = 1500) {
    this.unlock();
    this._stop();
    this._startDanger(true);
    const id = setTimeout(() => {
      if (this._level !== Level.DANGER || this.muted || this._isSnoozed()) this._stop();
    }, durationMs);
    this._beepTimers.push(id);
  }

  testVoice() {
    this.unlock();
    return this.speak("Cảnh báo SafeDrive AI. Bạn đang nhắm mắt quá lâu, hãy nghỉ ngơi!", true);
  }

  stopAll() {
    this._level = Level.NORMAL;
    this._snoozeUntil = 0;
    this._lastVoiceKey = "";
    this._stop();
    this._cancelSpeech();
  }

  _triggerVibrate(pattern) {
    if (this.muted || !this.cfg.vibrate) return;
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(pattern);
      } catch (_) {
        // ignore
      }
    }
  }

  _playTone(freq, startOffset, duration, vol) {
    if (!this._ctx || this._ctx.state !== "running") return;
    const now = this._ctx.currentTime + startOffset;
    const osc = this._ctx.createOscillator();
    const gain = this._ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);

    const fade = Math.min(0.015, duration * 0.25);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + fade);
    gain.gain.setValueAtTime(vol, Math.max(now + fade, now + duration - fade));
    gain.gain.linearRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this._ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _playWarning(force = false) {
    if (this.muted && !force) return;
    this.unlock();
    const vol = Math.max(0, Math.min(1, this.cfg.volume)) * 0.52;
    this._playTone(1000, 0, 0.18, vol);
    this._playTone(1000, 0.28, 0.18, vol);
    if (!this.muted || force) {
      if (this.cfg.vibrate && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate([150, 90, 150]);
        } catch (_) {
          // ignore
        }
      }
    }
  }

  _startDanger(force = false) {
    if ((this.muted || this._isSnoozed()) && !force) return;
    this.unlock();
    this._triggerVibrate([350, 120, 350, 120, 350]);
    if (!this._ctx || this._ctx.state !== "running") return;
    if (this._sirenNodes) return;

    const osc = this._ctx.createOscillator();
    const lfo = this._ctx.createOscillator();
    const lfoGain = this._ctx.createGain();
    const gain = this._ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(1100, this._ctx.currentTime);

    lfo.type = "sine";
    lfo.frequency.setValueAtTime(2.0, this._ctx.currentTime);
    lfoGain.gain.setValueAtTime(400, this._ctx.currentTime);

    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const vol = force
      ? Math.max(0, Math.min(1, this.cfg.volume)) * SIREN_BASE_GAIN
      : this._targetSirenGain();
    gain.gain.setValueAtTime(0.0001, this._ctx.currentTime);
    gain.gain.linearRampToValueAtTime(vol, this._ctx.currentTime + 0.05);

    osc.connect(gain);
    gain.connect(this._ctx.destination);

    osc.start();
    lfo.start();
    this._sirenNodes = { osc, lfo, lfoGain, gain };
  }

  _stop() {
    for (const id of this._beepTimers) clearTimeout(id);
    this._beepTimers = [];

    if (this._sirenNodes) {
      const { osc, lfo, lfoGain, gain } = this._sirenNodes;
      this._sirenNodes = null;
      try {
        const now = this._ctx ? this._ctx.currentTime : 0;
        if (this._ctx) {
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(gain.gain.value, now);
          gain.gain.linearRampToValueAtTime(0.0001, now + 0.04);
          osc.stop(now + 0.05);
          lfo.stop(now + 0.05);
        } else {
          osc.stop();
          lfo.stop();
        }
        setTimeout(() => {
          osc.disconnect();
          lfo.disconnect();
          lfoGain.disconnect();
          gain.disconnect();
        }, 80);
      } catch (_) {
        // ignore
      }
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(0);
      } catch (_) {
        // ignore
      }
    }
  }

  close() {
    this.stopAll();
    if (this._ctx) {
      this._ctx.close().catch(() => {});
      this._ctx = null;
    }
  }
}
