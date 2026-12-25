/**
 * Controller chính của SafeDrive AI PWA:
 * - Nạp MediaPipe Tasks Vision với thanh tiến trình tải thực tế (% + MB)
 * - Khung căn chỉnh mặt/vai khi hiệu chuẩn 4s
 * - Giọng nói tiếng Việt (TTS), tạm im 30s (snooze), chế độ đêm chống chói, chớp sáng màn hình, giới hạn FPS
 * - Biểu đồ EAR theo thời gian thực (sparkline)
 * - Chạy thử bằng file video demo + Nhật ký phiên lái & xuất CSV chuẩn UTF-8
 */
import {
  DEFAULT_CONFIG,
  DrowsinessDetector,
  LEFT_EYE,
  LEVEL_NAMES_VI,
  Level,
  REASON_TEXT_VI,
  RIGHT_EYE,
  averageEar,
  eyesVisible,
  faceYaw,
  headPitchFallback,
  headPitchFromMatrix,
  headPosture,
  mouthAspectRatio,
  toPixelPoints,
} from "./detector.js";
import { AlarmManager } from "./audio.js";
import { LowLightEnhancer } from "./lowlight.js";
import {
  TripLogger,
  buildAllTripsSummaryCsv,
  buildTripCsv,
  downloadCsv,
  formatDateTimeVi,
  formatDuration,
} from "./trip-logger.js";

const STORAGE_KEY = "safedrive_ai_config_v2";
const VISION_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const WASM_URL = `${VISION_CDN}/wasm`;
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const SPARKLINE_MAX_POINTS = 110;

// ==================== DOM ====================
const $ = (id) => document.getElementById(id);

const videoEl = $("camera-video");
const canvasEl = $("overlay-canvas");
const ctx = canvasEl.getContext("2d");
const sparkCanvas = $("ear-sparkline");
const sparkCtx = sparkCanvas.getContext("2d");

const statusLabel = $("status-label");
const flagDemo = $("flag-demo");
const flagNight = $("flag-night");
const flagLowLight = $("flag-lowlight");
const flagMuted = $("flag-muted");
const flagSnooze = $("flag-snooze");
const flagOffline = $("flag-offline");
const fpsChip = $("fps-chip");

const alertBanner = $("alert-banner");
const alertTextList = $("alert-text-list");
const calTrack = $("cal-track");
const calFill = $("cal-fill");
const btnSnooze = $("btn-snooze");

const launchScreen = $("launch-screen");
const httpsWarning = $("https-warning");
const launchError = $("launch-error");
const loadingOverlay = $("loading-overlay");
const loadingStep = $("loading-step");
const loadingTitle = $("loading-title");
const loadingDesc = $("loading-desc");
const loadingBarFill = $("loading-bar-fill");

const hudBottom = $("hud-bottom");
const metricsExtra = $("metrics-extra");

const mEar = $("m-ear");
const mEarThr = $("m-ear-thr");
const mMar = $("m-mar");
const mMarThr = $("m-mar-thr");
const mPerclos = $("m-perclos");
const mTripTime = $("m-trip-time");
const mYawn = $("m-yawn");
const mClosed = $("m-closed");
const mPitch = $("m-pitch");
const mYaw = $("m-yaw");
const mNeck = $("m-neck");
const mLean = $("m-lean");

const btnStartHero = $("btn-start-hero");
const btnDemoVideo = $("btn-demo-video");
const demoVideoInput = $("demo-video-input");
const btnOpenHistory = $("btn-open-history");
const btnHistory = $("btn-history");
const btnInstallPwa = $("btn-install-pwa");
const btnOpenGuide = $("btn-open-guide");
const btnNightMode = $("btn-night-mode");
const btnExpandMetrics = $("btn-expand-metrics");
const btnSettings = $("btn-settings");
const btnRecalibrate = $("btn-recalibrate");
const btnMute = $("btn-mute");
const btnStop = $("btn-stop");
const btnFlipCamera = $("btn-flip-camera");
const iconSoundOn = $("icon-sound-on");
const iconSoundOff = $("icon-sound-off");
const labelMute = $("label-mute");

const sheetBackdrop = $("sheet-backdrop");
const settingsSheet = $("settings-sheet");
const historySheet = $("history-sheet");
const guideSheet = $("guide-sheet");
const activeTripCard = $("active-trip-card");
const historyList = $("history-list");
const historyEmpty = $("history-empty");
const toastEl = $("toast");

// ==================== STATE ====================
const UI_DEFAULTS = {
  showLandmarks: true,
  voiceAlert: true,
  nightMode: false,
  screenFlash: true,
  maxFps: 30,
};

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG, ...UI_DEFAULTS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...UI_DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG, ...UI_DEFAULTS };
  }
}

function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}

let config = loadConfig();
const detector = new DrowsinessDetector(config);
const alarm = new AlarmManager(config, false);
const lowLight = new LowLightEnhancer(360);
const tripLogger = new TripLogger();

let visionModule = null;
let faceLandmarker = null;
let poseLandmarker = null;
let poseLoadFailed = false;

let stream = null;
let demoVideoUrl = null;
let sourceMode = "camera"; // "camera" | "video"
let facingMode = "user";
let running = false;
let rafId = null;
let frameIdx = 0;
let lastVideoTime = -1;
let lastProcessMs = 0;
let lastTickMs = 0;
let sessionStartSec = 0;
let fps = 0;
let lastPosePts = null;
let wakeLock = null;
let deferredInstallPrompt = null;
let toastTimer = null;
let earHistory = []; // [{ ear, thr }]

// ==================== HELPERS ====================
function showToast(message, durationMs = 2400) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, durationMs);
}

function openSheet(sheet) {
  settingsSheet.hidden = true;
  historySheet.hidden = true;
  guideSheet.hidden = true;
  sheet.hidden = false;
  sheetBackdrop.hidden = false;
}

function closeSheets() {
  settingsSheet.hidden = true;
  historySheet.hidden = true;
  guideSheet.hidden = true;
  sheetBackdrop.hidden = true;
}

function isSecureContextForCamera() {
  const host = location.hostname;
  return window.isSecureContext || host === "localhost" || host === "127.0.0.1";
}

function syncRunningChrome(isRunning) {
  btnExpandMetrics.hidden = !isRunning;
  btnNightMode.hidden = !isRunning;
  fpsChip.hidden = !isRunning;
  hudBottom.hidden = !isRunning;
  launchScreen.hidden = isRunning;
  flagDemo.hidden = !(isRunning && sourceMode === "video");
  btnFlipCamera.disabled = sourceMode === "video";
  if (!isRunning) {
    metricsExtra.hidden = true;
    btnExpandMetrics.classList.remove("is-on");
  }
}

function syncMuteUi() {
  const muted = alarm.muted;
  iconSoundOn.hidden = muted;
  iconSoundOff.hidden = !muted;
  labelMute.textContent = muted ? "Đã tắt" : "Âm thanh";
  btnMute.classList.toggle("is-active", muted);
  flagMuted.hidden = !muted;
}

function syncNightModeUi() {
  const active = Boolean(config.nightMode);
  document.body.classList.toggle("night-mode", active);
  btnNightMode.classList.toggle("is-on", active);
  flagNight.hidden = !active;
}

function syncFlashUi() {
  document.body.classList.toggle("flash-enabled", Boolean(config.screenFlash));
}

function syncMirrorUi() {
  const mirror = sourceMode === "camera" && facingMode === "user";
  videoEl.classList.toggle("mirrored", mirror);
}

function setLoadingProgress(stepText, title, desc, pct) {
  loadingStep.textContent = stepText;
  loadingTitle.textContent = title;
  loadingDesc.textContent = desc;
  loadingBarFill.style.width = `${Math.max(4, Math.min(100, Math.round(pct)))}%`;
}

function updateOverlaySize() {
  const rect = canvasEl.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvasEl.width !== w || canvasEl.height !== h) {
    canvasEl.width = w;
    canvasEl.height = h;
  }
}

function getCoverTransform(srcW, srcH, dstW, dstH) {
  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = dstW / Math.max(1, dstH);
  let scale;
  let offsetX = 0;
  let offsetY = 0;
  if (srcRatio > dstRatio) {
    scale = dstH / srcH;
    offsetX = (dstW - srcW * scale) / 2;
  } else {
    scale = dstW / srcW;
    offsetY = (dstH - srcH * scale) / 2;
  }
  return { scale, offsetX, offsetY };
}

function clearOverlay() {
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
}

/** Vẽ khung oval căn chỉnh khuôn mặt & đường gợi ý vai trong lúc hiệu chuẩn 4s. */
function drawCalibrationGuide(dstW, dstH, faceDetected) {
  const cx = dstW / 2;
  const cy = dstH * 0.43;
  const rx = Math.min(dstW, dstH) * 0.23;
  const ry = rx * 1.32;
  const strokeColor = faceDetected ? "rgba(16, 185, 129, 0.85)" : "rgba(56, 189, 248, 0.82)";

  ctx.save();
  ctx.setLineDash([Math.max(8, rx * 0.08), Math.max(6, rx * 0.055)]);
  ctx.lineWidth = Math.max(2.5, dstW * 0.0045);
  ctx.strokeStyle = strokeColor;

  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Đường cong gợi ý vùng vai
  ctx.beginPath();
  const sy = cy + ry * 1.28;
  ctx.moveTo(cx - rx * 1.55, sy + ry * 0.25);
  ctx.quadraticCurveTo(cx, sy - ry * 0.14, cx + rx * 1.55, sy + ry * 0.25);
  ctx.strokeStyle = faceDetected ? "rgba(16, 185, 129, 0.45)" : "rgba(56, 189, 248, 0.4)";
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.restore();
}

function drawLandmarksOverlay(ptsPx, posePtsPx, srcW, srcH, mirrored, isCalibrating) {
  updateOverlaySize();
  const dstW = canvasEl.width;
  const dstH = canvasEl.height;
  ctx.clearRect(0, 0, dstW, dstH);

  if (isCalibrating) {
    drawCalibrationGuide(dstW, dstH, Boolean(ptsPx));
  }
  if (!config.showLandmarks) return;

  const { scale, offsetX, offsetY } = getCoverTransform(srcW, srcH, dstW, dstH);
  const mapX = (x) => (mirrored ? srcW - x : x) * scale + offsetX;
  const mapY = (y) => y * scale + offsetY;
  const dotR = Math.max(2.2, dstW * 0.0042);

  if (ptsPx) {
    const drawEye = (indices) => {
      ctx.beginPath();
      indices.forEach((idx, i) => {
        const px = mapX(ptsPx[idx].x);
        const py = mapY(ptsPx[idx].y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.78)";
      ctx.lineWidth = Math.max(1.5, dotR * 0.55);
      ctx.stroke();

      ctx.fillStyle = "#fde047";
      for (const idx of indices) {
        ctx.beginPath();
        ctx.arc(mapX(ptsPx[idx].x), mapY(ptsPx[idx].y), dotR * 0.85, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    drawEye(LEFT_EYE);
    drawEye(RIGHT_EYE);
  }

  if (posePtsPx && posePtsPx.length >= 13) {
    const ls = posePtsPx[11];
    const rs = posePtsPx[12];
    if (ls.visibility > config.poseMinVisibility && rs.visibility > config.poseMinVisibility) {
      const lx = mapX(ls.x);
      const ly = mapY(ls.y);
      const rx = mapX(rs.x);
      const ry = mapY(rs.y);
      const mx = (lx + rx) / 2;
      const my = (ly + ry) / 2;

      ctx.strokeStyle = "rgba(251, 146, 60, 0.88)";
      ctx.lineWidth = Math.max(2.5, dotR * 0.9);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(rx, ry);
      ctx.stroke();

      const head = [0, 7, 8]
        .map((i) => posePtsPx[i])
        .filter((p) => p && p.visibility > config.poseMinVisibility);
      if (head.length > 0) {
        const hx = mapX(head.reduce((s, p) => s + p.x, 0) / head.length);
        const hy = mapY(head.reduce((s, p) => s + p.y, 0) / head.length);
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        ctx.fillStyle = "#f97316";
        ctx.beginPath();
        ctx.arc(hx, hy, dotR * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** Vẽ biểu đồ EAR theo thời gian thực (sparkline). */
function drawEarSparkline() {
  if (metricsExtra.hidden) return;
  const rect = sparkCanvas.getBoundingClientRect();
  if (rect.width <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(rect.width * dpr);
  const h = Math.round(58 * dpr);
  if (sparkCanvas.width !== w || sparkCanvas.height !== h) {
    sparkCanvas.width = w;
    sparkCanvas.height = h;
  }

  sparkCtx.clearRect(0, 0, w, h);

  const minY = 0.08;
  const maxY = 0.42;
  const pad = 4 * dpr;
  const toY = (v) => {
    const clamped = Math.max(minY, Math.min(maxY, v));
    return h - pad - ((clamped - minY) / (maxY - minY)) * (h - pad * 2);
  };

  // Vẽ đường ngưỡng EAR hiện tại
  const currentThr = detector.earThreshold || config.earThresholdDefault;
  const thrY = toY(currentThr);
  sparkCtx.save();
  sparkCtx.setLineDash([4 * dpr, 4 * dpr]);
  sparkCtx.strokeStyle = "rgba(245, 158, 11, 0.78)";
  sparkCtx.lineWidth = 1.2 * dpr;
  sparkCtx.beginPath();
  sparkCtx.moveTo(0, thrY);
  sparkCtx.lineTo(w, thrY);
  sparkCtx.stroke();
  sparkCtx.restore();

  if (earHistory.length < 2) return;

  const stepX = w / (SPARKLINE_MAX_POINTS - 1);
  const startIdx = SPARKLINE_MAX_POINTS - earHistory.length;

  sparkCtx.lineWidth = 1.8 * dpr;
  sparkCtx.lineJoin = "round";
  sparkCtx.lineCap = "round";

  for (let i = 1; i < earHistory.length; i++) {
    const prev = earHistory[i - 1];
    const curr = earHistory[i];
    if (prev.ear === null || curr.ear === null) continue;
    const x1 = (startIdx + i - 1) * stepX;
    const y1 = toY(prev.ear);
    const x2 = (startIdx + i) * stepX;
    const y2 = toY(curr.ear);

    sparkCtx.strokeStyle = curr.ear < curr.thr ? "#ef4444" : "#10b981";
    sparkCtx.beginPath();
    sparkCtx.moveTo(x1, y1);
    sparkCtx.lineTo(x2, y2);
    sparkCtx.stroke();
  }
}

// ==================== WAKE LOCK ====================
async function requestWakeLock() {
  if (!("wakeLock" in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
  } catch {
    // ignore
  }
}

async function releaseWakeLock() {
  if (!wakeLock) return;
  try {
    await wakeLock.release();
  } catch {
    // ignore
  }
  wakeLock = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && running) {
    requestWakeLock();
  }
});

// ==================== MODEL DOWNLOAD WITH PROGRESS ====================
async function fetchModelBuffer(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;

  if (!res.body || !res.body.getReader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onProgress(buf.byteLength, buf.byteLength || total);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress(received, total);
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function ensureVisionModule() {
  if (!visionModule) {
    setLoadingProgress(
      "BƯỚC 1 / 3",
      "Đang tải thư viện MediaPipe AI…",
      "Kết nối CDN WebAssembly (chỉ tải lần đầu).",
      10
    );
    visionModule = await import(`${VISION_CDN}/+esm`);
  }
  return visionModule;
}

async function createLandmarkerWithFallback(vision, fileset, label, modelUrl, buildOptions, onProgress) {
  let buffer = null;
  try {
    buffer = await fetchModelBuffer(modelUrl, onProgress);
  } catch (err) {
    console.warn(`Stream fetch ${label} failed, falling back to URL:`, err);
  }

  const attempt = (delegate) => {
    const baseOptions = buffer
      ? { modelAssetBuffer: buffer.slice(), delegate }
      : { modelAssetPath: modelUrl, delegate };
    return buildOptions(vision, fileset, baseOptions);
  };

  try {
    return await attempt("GPU");
  } catch (gpuErr) {
    console.warn(`${label} GPU failed, falling back to CPU:`, gpuErr);
    return await attempt("CPU");
  }
}

async function ensureModelsLoaded() {
  const vision = await ensureVisionModule();
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  const totalSteps = config.usePose ? 3 : 2;

  if (!faceLandmarker) {
    setLoadingProgress(
      `BƯỚC 2 / ${totalSteps}`,
      "Đang tải mô hình khuôn mặt…",
      "FaceLandmarker (~3.7 MB) — 0%",
      20
    );
    faceLandmarker = await createLandmarkerWithFallback(
      vision,
      fileset,
      "FaceLandmarker",
      FACE_MODEL_URL,
      (v, f, baseOptions) =>
        v.FaceLandmarker.createFromOptions(f, {
          baseOptions,
          runningMode: "VIDEO",
          numFaces: 1,
          minFaceDetectionConfidence: 0.3,
          minFacePresenceConfidence: 0.3,
          minTrackingConfidence: 0.3,
          outputFacialTransformationMatrixes: true,
          outputFaceBlendshapes: false,
        }),
      (received, total) => {
        const mbRec = (received / 1048576).toFixed(1);
        const mbTot = total ? (total / 1048576).toFixed(1) : "3.7";
        const ratio = total ? Math.min(1, received / total) : 0.5;
        setLoadingProgress(
          `BƯỚC 2 / ${totalSteps}`,
          "Đang tải mô hình khuôn mặt…",
          `FaceLandmarker: ${mbRec} / ${mbTot} MB (${Math.round(ratio * 100)}%)`,
          20 + ratio * 38
        );
      }
    );
  }

  if (config.usePose && !poseLandmarker && !poseLoadFailed) {
    try {
      setLoadingProgress(
        `BƯỚC 3 / ${totalSteps}`,
        "Đang tải mô hình vai–cổ…",
        "PoseLandmarker Lite (~5.8 MB) — 0%",
        62
      );
      poseLandmarker = await createLandmarkerWithFallback(
        vision,
        fileset,
        "PoseLandmarker",
        POSE_MODEL_URL,
        (v, f, baseOptions) =>
          v.PoseLandmarker.createFromOptions(f, {
            baseOptions,
            runningMode: "VIDEO",
            numPoses: 1,
            minPoseDetectionConfidence: 0.4,
            minPosePresenceConfidence: 0.4,
            minTrackingConfidence: 0.4,
          }),
        (received, total) => {
          const mbRec = (received / 1048576).toFixed(1);
          const mbTot = total ? (total / 1048576).toFixed(1) : "5.8";
          const ratio = total ? Math.min(1, received / total) : 0.5;
          setLoadingProgress(
            `BƯỚC 3 / ${totalSteps}`,
            "Đang tải mô hình vai–cổ…",
            `PoseLandmarker Lite: ${mbRec} / ${mbTot} MB (${Math.round(ratio * 100)}%)`,
            62 + ratio * 35
          );
        }
      );
    } catch (err) {
      poseLoadFailed = true;
      console.warn("Không nạp được PoseLandmarker:", err);
      showToast("Không bật được vai–cổ, đang chạy chế độ khuôn mặt");
    }
  }

  setLoadingProgress(`HOÀN TẤT`, "Sẵn sàng giám sát!", "Đang mở hình ảnh…", 100);
}

// ==================== CAMERA / DEMO VIDEO ====================
async function startCamera() {
  stopMedia();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Trình duyệt không hỗ trợ truy cập camera. Hãy dùng Chrome (Android) hoặc Safari (iOS) trên HTTPS.");
  }

  const constraints = {
    audio: false,
    video: {
      facingMode: { ideal: facingMode },
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
  };

  stream = await navigator.mediaDevices.getUserMedia(constraints);
  videoEl.srcObject = stream;
  videoEl.loop = false;
  syncMirrorUi();
  await videoEl.play();
}

async function startDemoVideoFile(file) {
  stopMedia();
  demoVideoUrl = URL.createObjectURL(file);
  videoEl.srcObject = null;
  videoEl.src = demoVideoUrl;
  videoEl.muted = true;
  videoEl.loop = false;
  videoEl.playsInline = true;
  syncMirrorUi();
  await videoEl.play();
}

function stopMedia() {
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  videoEl.pause();
  videoEl.srcObject = null;
  videoEl.removeAttribute("src");
  if (demoVideoUrl) {
    URL.revokeObjectURL(demoVideoUrl);
    demoVideoUrl = null;
  }
}

// ==================== RENDER HUD ====================
const fmt = (v, digits = 2, suffix = "") =>
  v === null || v === undefined || Number.isNaN(v) ? "--" : `${v.toFixed(digits)}${suffix}`;

function renderResult(res, obs, lowLightActive, tSec) {
  const effectiveLevel = alarm.update(res.level, tSec, res.reasons);
  const snoozeLeft = alarm.getSnoozeRemaining(tSec);

  if (res.calibrating) {
    document.body.dataset.level = effectiveLevel === Level.WARNING ? "warning" : "calibrating";
    statusLabel.textContent =
      effectiveLevel === Level.WARNING ? "CHƯA THẤY MẶT" : "ĐANG HIỆU CHUẨN";
  } else {
    const levelAttr =
      effectiveLevel === Level.DANGER
        ? "danger"
        : effectiveLevel === Level.WARNING
          ? "warning"
          : "normal";
    document.body.dataset.level = levelAttr;
    statusLabel.textContent = LEVEL_NAMES_VI[effectiveLevel] || "BÌNH THƯỜNG";
  }

  flagLowLight.hidden = !lowLightActive;
  if (snoozeLeft > 0) {
    flagSnooze.hidden = false;
    flagSnooze.textContent = `TẠM IM ${Math.ceil(snoozeLeft)}s`;
  } else {
    flagSnooze.hidden = true;
  }

  fpsChip.textContent = `${Math.round(fps)} FPS`;

  // Alert banner + calibration progress + Snooze button
  const showBanner = res.reasons.length > 0 || snoozeLeft > 0;
  if (showBanner) {
    alertBanner.hidden = false;
    alertTextList.innerHTML = "";
    for (const key of res.reasons) {
      const div = document.createElement("div");
      div.textContent = REASON_TEXT_VI[key] || key;
      alertTextList.appendChild(div);
    }
    if (res.calibrating) {
      calTrack.hidden = false;
      calFill.style.width = `${Math.round((res.calibrationProgress || 0) * 100)}%`;
      btnSnooze.hidden = true;
    } else {
      calTrack.hidden = true;
      if (effectiveLevel >= Level.WARNING || snoozeLeft > 0) {
        btnSnooze.hidden = false;
        btnSnooze.classList.toggle("is-snoozed", snoozeLeft > 0);
        btnSnooze.textContent =
          snoozeLeft > 0
            ? `Đang tạm im (${Math.ceil(snoozeLeft)}s) · Nhấn để bật lại`
            : "Đã tỉnh táo · Tạm im 30s";
      } else {
        btnSnooze.hidden = true;
      }
    }
  } else {
    alertBanner.hidden = true;
    calTrack.hidden = true;
    btnSnooze.hidden = true;
  }

  // Telemetry values
  const earShown = res.smoothEar !== null && res.smoothEar !== undefined ? res.smoothEar : obs.ear;
  mEar.textContent = fmt(earShown, 2);
  mEarThr.textContent = `ngưỡng ${res.earThreshold.toFixed(2)}`;
  mMar.textContent = fmt(obs.mar, 2);
  mMarThr.textContent = config.marThreshold.toFixed(2);
  mPerclos.textContent = `${Math.round((res.perclos || 0) * 100)}%`;
  mTripTime.textContent = formatDuration(Math.max(0, tSec - sessionStartSec));
  mYawn.textContent = String(res.yawnCount || 0);
  mClosed.textContent = `nhắm ${(res.eyesClosedFor || 0).toFixed(1)}s`;

  mPitch.textContent =
    res.pitchDelta === null || res.pitchDelta === undefined
      ? "--"
      : `${res.pitchDelta >= 0 ? "+" : ""}${Math.round(res.pitchDelta)}°`;
  mYaw.textContent = fmt(obs.yaw, 2);
  mNeck.textContent = fmt(res.neckRel, 2);
  mLean.textContent =
    res.leanDelta === null || res.leanDelta === undefined
      ? "--"
      : `${res.leanDelta >= 0 ? "+" : ""}${Math.round(res.leanDelta)}°`;

  // Cập nhật sparkline & TripLogger
  earHistory.push({
    ear: earShown === undefined ? null : earShown,
    thr: res.earThreshold || config.earThresholdDefault,
  });
  if (earHistory.length > SPARKLINE_MAX_POINTS) earHistory.shift();
  drawEarSparkline();

  tripLogger.recordFrame(res, obs, effectiveLevel, Math.max(0, tSec - sessionStartSec));
}

// ==================== MAIN LOOP ====================
function processFrame() {
  if (!running) return;
  rafId = requestAnimationFrame(processFrame);

  if (sourceMode === "video" && videoEl.ended) {
    stopMonitoring("Đã chạy hết video demo — đã lưu nhật ký");
    return;
  }

  if (videoEl.readyState < 2 || videoEl.currentTime === lastVideoTime) {
    return;
  }

  const nowMs = performance.now();
  // Giới hạn FPS để tiết kiệm pin & giảm nóng máy
  if (config.maxFps > 0) {
    const minInterval = 1000 / config.maxFps;
    if (nowMs - lastProcessMs < minInterval) {
      return;
    }
  }
  lastProcessMs = nowMs;
  lastVideoTime = videoEl.currentTime;

  const tSec = nowMs / 1000;
  frameIdx += 1;

  const { input, active: lowLightActive } = lowLight.process(
    videoEl,
    config.autoLowLightEnhance,
    config.lowLightLumaThreshold
  );

  const srcW = input.videoWidth || input.width || 640;
  const srcH = input.videoHeight || input.height || 480;

  let ptsPx = null;
  let pitchVal = null;

  try {
    const faceRes = faceLandmarker.detectForVideo(input, nowMs);
    if (faceRes && faceRes.faceLandmarks && faceRes.faceLandmarks.length > 0) {
      const lm = faceRes.faceLandmarks[0];
      const candidate = toPixelPoints(lm, srcW, srcH);
      if (eyesVisible(candidate, srcW, srcH)) {
        ptsPx = candidate;
        if (
          faceRes.facialTransformationMatrixes &&
          faceRes.facialTransformationMatrixes.length > 0
        ) {
          pitchVal = headPitchFromMatrix(faceRes.facialTransformationMatrixes[0].data);
        }
        if (pitchVal === null) {
          pitchVal = headPitchFallback(ptsPx);
        }
      }
    }
  } catch (err) {
    console.warn("Lỗi detect khuôn mặt:", err);
  }

  if (config.usePose && poseLandmarker && frameIdx % Math.max(1, config.poseEveryNFrames) === 0) {
    try {
      const poseRes = poseLandmarker.detectForVideo(input, nowMs);
      if (poseRes && poseRes.landmarks && poseRes.landmarks.length > 0) {
        lastPosePts = toPixelPoints(poseRes.landmarks[0], srcW, srcH);
      } else {
        lastPosePts = null;
      }
    } catch (err) {
      console.warn("Pose lỗi giữa chừng, tạm tắt Pose:", err);
      poseLandmarker = null;
      lastPosePts = null;
    }
  } else if (!config.usePose) {
    lastPosePts = null;
  }

  const posture = lastPosePts ? headPosture(lastPosePts, config.poseMinVisibility) : null;
  const obs = {
    ear: ptsPx ? averageEar(ptsPx) : null,
    mar: ptsPx ? mouthAspectRatio(ptsPx) : null,
    pitch: ptsPx ? pitchVal : null,
    yaw: ptsPx ? faceYaw(ptsPx) : null,
    neckRatio: posture ? posture.neckRatio : null,
    lean: posture ? posture.leanDeg : null,
  };

  const res = detector.update(obs, tSec);

  if (lastTickMs > 0) {
    const instFps = 1000 / Math.max(1, nowMs - lastTickMs);
    fps = fps === 0 ? instFps : 0.85 * fps + 0.15 * instFps;
  }
  lastTickMs = nowMs;

  const mirrored = sourceMode === "camera" && facingMode === "user";
  drawLandmarksOverlay(ptsPx, lastPosePts, srcW, srcH, mirrored, res.calibrating);
  renderResult(res, obs, lowLightActive, tSec);
}

// ==================== START / STOP ====================
async function startMonitoring(mode = "camera", videoFile = null) {
  launchError.hidden = true;
  alarm.unlock();
  sourceMode = mode;

  if (mode === "camera" && !isSecureContextForCamera()) {
    httpsWarning.hidden = false;
  }

  loadingOverlay.hidden = false;
  try {
    const mediaPromise = mode === "video" ? startDemoVideoFile(videoFile) : startCamera();
    await Promise.all([ensureModelsLoaded(), mediaPromise]);

    detector.recalibrate();
    earHistory = [];
    lastPosePts = null;
    lastVideoTime = -1;
    lastProcessMs = 0;
    lastTickMs = 0;
    fps = 0;
    sessionStartSec = performance.now() / 1000;
    tripLogger.start(mode);
    running = true;

    loadingOverlay.hidden = true;
    syncRunningChrome(true);
    await requestWakeLock();

    showToast(
      mode === "video"
        ? "Đang phân tích video demo (4s đầu để hiệu chuẩn)"
        : "Đặt mặt vào khung oval 4 giây để hiệu chuẩn"
    );
    rafId = requestAnimationFrame(processFrame);
  } catch (err) {
    console.error("Không thể khởi động giám sát:", err);
    loadingOverlay.hidden = true;
    stopMedia();
    sourceMode = "camera";
    let msg = "Không thể khởi động camera hoặc mô hình AI.";
    if (err && err.name === "NotAllowedError") {
      msg = "Bạn đã từ chối quyền Camera. Hãy vào cài đặt trình duyệt → Quyền → bật Camera rồi thử lại.";
    } else if (err && err.name === "NotFoundError") {
      msg = "Không tìm thấy camera trên thiết bị này. Bạn có thể bấm 'Chạy thử video'.";
    } else if (err && err.message) {
      msg = err.message;
    }
    launchError.textContent = msg;
    launchError.hidden = false;
  }
}

function stopMonitoring(toastMsg = null) {
  running = false;
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  const savedTrip = tripLogger.stop();
  alarm.stopAll();
  stopMedia();
  clearOverlay();
  releaseWakeLock();

  sourceMode = "camera";
  document.body.dataset.level = "idle";
  statusLabel.textContent = "SẴN SÀNG";
  fpsChip.textContent = "-- FPS";
  flagLowLight.hidden = true;
  flagSnooze.hidden = true;
  alertBanner.hidden = true;
  calTrack.hidden = true;
  btnSnooze.hidden = true;
  syncRunningChrome(false);

  if (toastMsg) {
    showToast(toastMsg);
  } else if (savedTrip) {
    showToast(
      `Đã lưu phiên ${formatDuration(savedTrip.durationSec)} (${savedTrip.dangerCount} nguy hiểm, ${savedTrip.warningCount} cảnh báo)`
    );
  }
}

// ==================== TRIP HISTORY UI ====================
function buildTripCardHtml(trip, isActive = false) {
  const badge = isActive
    ? `<span class="trip-badge trip-badge-live">ĐANG GHI</span>`
    : `<span class="trip-badge">${trip.mode === "video" ? "VIDEO DEMO" : "CAMERA"}</span>`;
  const earAvgText = trip.avgEar !== null && trip.avgEar !== undefined ? trip.avgEar.toFixed(2) : "--";
  const earMinText = trip.minEar !== null && trip.minEar !== undefined ? trip.minEar.toFixed(2) : "--";

  return `
    <div class="trip-card-top">
      <span class="trip-title">${formatDateTimeVi(trip.startedAt)}</span>
      ${badge}
    </div>
    <div class="trip-stats">
      <div class="trip-stat"><span>Thời lượng</span><strong>${formatDuration(trip.durationSec)}</strong></div>
      <div class="trip-stat"><span>Cảnh báo</span><strong class="c-warn">${trip.warningCount || 0}</strong></div>
      <div class="trip-stat"><span>Nguy hiểm</span><strong class="c-danger">${trip.dangerCount || 0}</strong></div>
      <div class="trip-stat"><span>Ngáp</span><strong>${trip.yawnTotal || 0}</strong></div>
    </div>
    <div class="trip-card-foot">
      <span>EAR TB ${earAvgText} · Min ${earMinText} · Nhắm lâu nhất ${(trip.maxClosedSec || 0).toFixed(1)}s</span>
      <button class="btn-csv" type="button" data-export-id="${isActive ? "__active__" : trip.id}">Xuất CSV</button>
    </div>
  `;
}

function renderHistorySheet() {
  const active = tripLogger.activeTrip;
  if (active) {
    activeTripCard.hidden = false;
    activeTripCard.innerHTML = buildTripCardHtml(active, true);
    const btn = activeTripCard.querySelector("[data-export-id]");
    if (btn) {
      btn.addEventListener("click", () => {
        downloadCsv(`${active.id}.csv`, buildTripCsv(active, REASON_TEXT_VI));
        showToast("Đã xuất CSV phiên đang chạy");
      });
    }
  } else {
    activeTripCard.hidden = true;
  }

  const trips = tripLogger.getHistory();
  historyList.innerHTML = "";
  historyEmpty.hidden = trips.length > 0 || Boolean(active);

  for (const trip of trips) {
    const card = document.createElement("div");
    card.className = "trip-card";
    card.innerHTML = buildTripCardHtml(trip, false);
    const exportBtn = card.querySelector("[data-export-id]");
    if (exportBtn) {
      exportBtn.addEventListener("click", () => {
        downloadCsv(`${trip.id}.csv`, buildTripCsv(trip, REASON_TEXT_VI));
        showToast("Đã xuất file CSV chi tiết");
      });
    }
    historyList.appendChild(card);
  }
}

// ==================== SETTINGS BINDING ====================
const RANGE_CONTROLS = [
  { id: "cfg-eyeClosedSeconds", key: "eyeClosedSeconds", out: "out-eye-closed", fmt: (v) => `${Number(v).toFixed(1)}s` },
  { id: "cfg-earCalibrationRatio", key: "earCalibrationRatio", out: "out-ear-ratio", fmt: (v) => Number(v).toFixed(2) },
  { id: "cfg-marThreshold", key: "marThreshold", out: "out-mar", fmt: (v) => Number(v).toFixed(2) },
  { id: "cfg-yawnCountWarn", key: "yawnCountWarn", out: "out-yawn-count", fmt: (v) => String(Math.round(v)) },
  { id: "cfg-headNodDegrees", key: "headNodDegrees", out: "out-head-nod", fmt: (v) => `${Math.round(v)}°` },
  { id: "cfg-yawTurnThreshold", key: "yawTurnThreshold", out: "out-yaw", fmt: (v) => Number(v).toFixed(2) },
  { id: "cfg-volume", key: "volume", out: "out-volume", fmt: (v) => `${Math.round(v * 100)}%` },
];

const TOGGLE_CONTROLS = [
  { id: "cfg-voiceAlert", key: "voiceAlert" },
  { id: "cfg-nightMode", key: "nightMode" },
  { id: "cfg-screenFlash", key: "screenFlash" },
  { id: "cfg-usePose", key: "usePose" },
  { id: "cfg-autoLowLightEnhance", key: "autoLowLightEnhance" },
  { id: "cfg-vibrate", key: "vibrate" },
  { id: "cfg-showLandmarks", key: "showLandmarks" },
];

function applyConfigToForm() {
  for (const c of RANGE_CONTROLS) {
    $(c.id).value = config[c.key];
    $(c.out).textContent = c.fmt(config[c.key]);
  }
  for (const c of TOGGLE_CONTROLS) {
    $(c.id).checked = Boolean(config[c.key]);
  }
  $("cfg-maxFps").value = String(config.maxFps);
  mMarThr.textContent = config.marThreshold.toFixed(2);
  syncNightModeUi();
  syncFlashUi();
}

function bindSettings() {
  applyConfigToForm();

  for (const c of RANGE_CONTROLS) {
    const el = $(c.id);
    const out = $(c.out);
    el.addEventListener("input", () => {
      const val = Number(el.value);
      config[c.key] = val;
      out.textContent = c.fmt(val);
      detector.updateConfig(config);
      alarm.updateConfig(config);
      mMarThr.textContent = config.marThreshold.toFixed(2);
      saveConfig();
    });
  }

  for (const c of TOGGLE_CONTROLS) {
    const el = $(c.id);
    el.addEventListener("change", async () => {
      config[c.key] = el.checked;
      detector.updateConfig(config);
      alarm.updateConfig(config);
      if (c.key === "nightMode") syncNightModeUi();
      if (c.key === "screenFlash") syncFlashUi();
      saveConfig();
      if (c.key === "usePose" && el.checked && running && !poseLandmarker && !poseLoadFailed) {
        try {
          showToast("Đang nạp mô hình vai–cổ…");
          const vision = await ensureVisionModule();
          const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
          poseLandmarker = await createLandmarkerWithFallback(
            vision,
            fileset,
            "PoseLandmarker",
            POSE_MODEL_URL,
            (v, f, baseOptions) =>
              v.PoseLandmarker.createFromOptions(f, {
                baseOptions,
                runningMode: "VIDEO",
                numPoses: 1,
                minPoseDetectionConfidence: 0.4,
                minPosePresenceConfidence: 0.4,
                minTrackingConfidence: 0.4,
              }),
            () => {}
          );
          showToast("Đã bật nhận diện vai–cổ");
        } catch {
          poseLoadFailed = true;
          showToast("Không tải được mô hình vai–cổ");
        }
      }
    });
  }

  $("cfg-maxFps").addEventListener("change", (e) => {
    config.maxFps = Number(e.target.value);
    saveConfig();
    showToast(config.maxFps > 0 ? `Giới hạn tốc độ: ${config.maxFps} FPS` : "Chạy FPS tối đa");
  });

  $("btn-test-warn").addEventListener("click", () => {
    alarm.testWarning();
    showToast("Đã phát bíp cảnh báo");
  });

  $("btn-test-danger").addEventListener("click", () => {
    alarm.testDanger(1500);
    showToast("Đã phát còi nguy hiểm");
  });

  $("btn-test-voice").addEventListener("click", () => {
    const ok = alarm.testVoice();
    showToast(ok ? "Đang đọc giọng nói tiếng Việt…" : "Trình duyệt chưa hỗ trợ giọng nói TTS");
  });

  $("btn-reset-config").addEventListener("click", () => {
    config = { ...DEFAULT_CONFIG, ...UI_DEFAULTS };
    detector.updateConfig(config);
    alarm.updateConfig(config);
    applyConfigToForm();
    saveConfig();
    showToast("Đã khôi phục thông số mặc định");
  });
}

// ==================== EVENTS & PWA ====================
btnStartHero.addEventListener("click", () => startMonitoring("camera"));
btnStop.addEventListener("click", () => stopMonitoring());

btnDemoVideo.addEventListener("click", () => {
  demoVideoInput.value = "";
  demoVideoInput.click();
});

demoVideoInput.addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) {
    startMonitoring("video", file);
  }
});

btnRecalibrate.addEventListener("click", () => {
  if (!running) return;
  detector.recalibrate();
  showToast("Đang hiệu chuẩn lại — nhìn thẳng 4 giây");
});

btnMute.addEventListener("click", () => {
  alarm.unlock();
  alarm.toggleMute();
  syncMuteUi();
});

btnSnooze.addEventListener("click", () => {
  const tSec = performance.now() / 1000;
  if (alarm.getSnoozeRemaining(tSec) > 0) {
    alarm.cancelSnooze();
    showToast("Đã bật lại cảnh báo");
  } else {
    alarm.snooze(30, tSec);
    showToast("Đã tạm im cảnh báo trong 30 giây");
  }
});

btnNightMode.addEventListener("click", () => {
  config.nightMode = !config.nightMode;
  $("cfg-nightMode").checked = config.nightMode;
  syncNightModeUi();
  saveConfig();
  showToast(config.nightMode ? "Đã bật chế độ đêm chống chói" : "Đã tắt chế độ đêm");
});

btnFlipCamera.addEventListener("click", async () => {
  if (sourceMode === "video") return;
  facingMode = facingMode === "user" ? "environment" : "user";
  if (running) {
    try {
      await startCamera();
      detector.recalibrate();
      showToast(facingMode === "user" ? "Đã chuyển sang camera trước" : "Đã chuyển sang camera sau");
    } catch {
      facingMode = facingMode === "user" ? "environment" : "user";
      showToast("Không chuyển được camera trên thiết bị này");
    }
  }
});

btnExpandMetrics.addEventListener("click", () => {
  if (!running) return;
  metricsExtra.hidden = !metricsExtra.hidden;
  btnExpandMetrics.classList.toggle("is-on", !metricsExtra.hidden);
  if (!metricsExtra.hidden) drawEarSparkline();
});

const openHistorySheet = () => {
  renderHistorySheet();
  openSheet(historySheet);
};

btnHistory.addEventListener("click", openHistorySheet);
btnOpenHistory.addEventListener("click", openHistorySheet);
btnSettings.addEventListener("click", () => openSheet(settingsSheet));
btnOpenGuide.addEventListener("click", () => openSheet(guideSheet));

$("btn-close-settings").addEventListener("click", closeSheets);
$("btn-close-history").addEventListener("click", closeSheets);
$("btn-close-guide").addEventListener("click", closeSheets);
sheetBackdrop.addEventListener("click", closeSheets);

$("btn-export-all-csv").addEventListener("click", () => {
  const trips = tripLogger.getHistory();
  if (trips.length === 0) {
    showToast("Chưa có phiên nào để xuất CSV");
    return;
  }
  downloadCsv("safedrive_tong_hop.csv", buildAllTripsSummaryCsv(trips));
  showToast(`Đã xuất tổng hợp ${trips.length} phiên lái`);
});

$("btn-clear-history").addEventListener("click", () => {
  tripLogger.clearHistory();
  renderHistorySheet();
  showToast("Đã xóa toàn bộ lịch sử phiên lái");
});

window.addEventListener("resize", () => {
  if (running) {
    updateOverlaySize();
    drawEarSparkline();
  }
});

// Phím tắt trên máy tính: c hiệu chuẩn · m tắt tiếng · n chế độ đêm · s tạm im 30s · q dừng
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (!running) return;
  const k = e.key.toLowerCase();
  if (k === "c") {
    detector.recalibrate();
    showToast("Đang hiệu chuẩn lại…");
  } else if (k === "m") {
    alarm.toggleMute();
    syncMuteUi();
  } else if (k === "n") {
    btnNightMode.click();
  } else if (k === "s") {
    btnSnooze.click();
  } else if (k === "q" || e.key === "Escape") {
    stopMonitoring();
  }
});

// PWA install prompt
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  btnInstallPwa.hidden = false;
});

btnInstallPwa.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice && choice.outcome === "accepted") {
    btnInstallPwa.hidden = true;
    showToast("Đã thêm SafeDrive AI ra màn hình chính");
  }
  deferredInstallPrompt = null;
});

// Service Worker offline cache
async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    if (reg.active) flagOffline.hidden = false;
    reg.addEventListener("updatefound", () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener("statechange", () => {
        if (nw.state === "activated") flagOffline.hidden = false;
      });
    });
  } catch (err) {
    console.warn("Service worker register failed:", err);
  }
}

// Init
if (!isSecureContextForCamera()) {
  httpsWarning.hidden = false;
}
syncMuteUi();
syncRunningChrome(false);
bindSettings();
registerServiceWorker();
