/**
 * Port 1-to-1 của Config, chỉ số hình học và DrowsinessDetector từ main.py
 * Dùng trực tiếp tọa độ điểm mốc từ MediaPipe Tasks Vision (FaceLandmarker & PoseLandmarker).
 */

export const RIGHT_EYE = [33, 160, 158, 133, 153, 144];
export const LEFT_EYE = [362, 385, 387, 263, 373, 380];
export const MOUTH_VERTICAL = [
  [82, 87],
  [13, 14],
  [312, 317],
];
export const MOUTH_CORNERS = [78, 308];

export const Level = Object.freeze({
  NORMAL: 0,
  WARNING: 1,
  DANGER: 2,
});

export const LEVEL_NAMES_VI = Object.freeze({
  [Level.NORMAL]: "BÌNH THƯỜNG",
  [Level.WARNING]: "CẢNH BÁO",
  [Level.DANGER]: "NGUY HIỂM",
});

export const REASON_TEXT_VI = Object.freeze({
  eyes_closed: "NHẮM MẮT QUÁ LÂU",
  perclos_warn: "NHẮM MẮT THƯỜNG XUYÊN",
  perclos_high: "NHẮM MẮT NGHIÊM TRỌNG",
  yawning: "NGÁP NHIỀU LẦN",
  head_nod: "GẬT ĐẦU BUỒN NGỦ",
  head_drop: "GỤC ĐẦU — KHÔNG THẤY MẮT",
  face_lost: "KHÔNG THẤY KHUÔN MẶT / MẮT",
  calibrating: "ĐANG HIỆU CHUẨN: NHÌN THẲNG, MỞ MẮT BÌNH THƯỜNG",
  looking_away: "QUAY ĐẦU KHỎI HƯỚNG NHÌN",
  head_slump: "GỤC ĐẦU XUỐNG VAI",
  head_lean: "NGHIÊNG ĐẦU SANG BÊN",
  no_face_calibration: "KHÔNG THẤY MẶT — KIỂM TRA CAMERA & ÁNH SÁNG",
});

export const DEFAULT_CONFIG = Object.freeze({
  // Mắt (EAR)
  earThresholdDefault: 0.21,
  earCalibrationRatio: 0.68,
  earMinThreshold: 0.13,
  earMaxThreshold: 0.28,
  earSmoothingWindow: 5,
  calibrationSeconds: 4.0,
  calibrationNoFaceSeconds: 8.0,
  eyeClosedSeconds: 1.8,

  // Cân bằng sáng tự động khi thiếu sáng
  autoLowLightEnhance: true,
  lowLightLumaThreshold: 75.0,

  // PERCLOS
  perclosWindowSeconds: 60.0,
  perclosMinDataSeconds: 20.0,
  perclosWarn: 0.15,
  perclosDanger: 0.30,

  // Ngáp (MAR)
  marThreshold: 0.6,
  yawnMinSeconds: 1.0,
  yawnWindowSeconds: 120.0,
  yawnCountWarn: 3,

  // Gật đầu (độ lệch góc pitch so với lúc hiệu chuẩn)
  headNodDegrees: 20.0,
  headNodSeconds: 1.5,
  headNodDirection: "any", // "any" | "positive" | "negative"

  // Mất khuôn mặt
  faceLostWarnSeconds: 1.5,
  faceLostDangerSeconds: 3.0,
  faceDropSeconds: 2.0,

  // Quay đầu sang ngang (yaw 0..1)
  yawTurnThreshold: 0.40,
  lookingAwayWarnSeconds: 2.0,
  lookingAwayDangerSeconds: 4.0,

  // Vai - cổ - đầu (MediaPipe Pose)
  usePose: true,
  poseEveryNFrames: 2,
  poseMinVisibility: 0.4,
  slumpRatio: 0.65,
  slumpSeconds: 1.5,
  leanDegrees: 40.0,
  leanSeconds: 2.0,

  // Báo động
  alarmMinHoldSeconds: 2.0,
  warningBeepInterval: 3.0,
  volume: 1.0,
  vibrate: true,
});

export function median(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function dist2D(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

/** Chuyển normalized landmarks sang pixel coordinates (như main.py). */
export function toPixelPoints(normalizedLandmarks, width, height) {
  return normalizedLandmarks.map((p) => ({
    x: p.x * width,
    y: p.y * height,
    z: p.z * width,
    visibility: typeof p.visibility === "number" ? p.visibility : 1.0,
  }));
}

export function eyeAspectRatio(pts, idx) {
  const p1 = pts[idx[0]];
  const p2 = pts[idx[1]];
  const p3 = pts[idx[2]];
  const p4 = pts[idx[3]];
  const p5 = pts[idx[4]];
  const p6 = pts[idx[5]];
  const horizontal = dist2D(p1, p4);
  if (horizontal < 1e-6) return 0.0;
  return (dist2D(p2, p6) + dist2D(p3, p5)) / (2.0 * horizontal);
}

export function averageEar(pts) {
  return (eyeAspectRatio(pts, LEFT_EYE) + eyeAspectRatio(pts, RIGHT_EYE)) / 2.0;
}

export function mouthAspectRatio(pts) {
  const horizontal = dist2D(pts[MOUTH_CORNERS[0]], pts[MOUTH_CORNERS[1]]);
  if (horizontal < 1e-6) return 0.0;
  let sum = 0;
  for (const [a, b] of MOUTH_VERTICAL) {
    sum += dist2D(pts[a], pts[b]);
  }
  return sum / MOUTH_VERTICAL.length / horizontal;
}

/**
 * Trích góc pitch (độ) từ ma trận biến đổi 4x4 column-major của FaceLandmarker.
 * Vì hệ thống dùng độ lệch so với lúc hiệu chuẩn nên bất biến với gốc tọa độ.
 */
export function headPitchFromMatrix(matrixData) {
  if (!matrixData || matrixData.length < 16) return null;
  // Column-major: R(row, col) = m[col * 4 + row]
  const r21 = matrixData[6]; // row 2, col 1
  const r22 = matrixData[10]; // row 2, col 2
  const r10 = matrixData[1];
  const r20 = matrixData[2];
  if (Number.isNaN(r21) || Number.isNaN(r22)) return null;
  // Ưu tiên góc xoay quanh trục X ổn định cả khi đầu nghiêng nhẹ
  const sy = Math.hypot(matrixData[0], r10);
  const pitchRad = sy > 1e-6 ? Math.atan2(r21, r22) : Math.atan2(-r20, sy);
  return (pitchRad * 180) / Math.PI;
}

/** Fallback tính xấp xỉ góc pitch từ các mốc mặt nếu thiết bị không trả matrix. */
export function headPitchFallback(pts) {
  const nose = pts[1];
  const chin = pts[152];
  const forehead = pts[10];
  if (!nose || !chin || !forehead) return null;
  const faceHeight = dist2D(forehead, chin);
  if (faceHeight < 1e-6) return null;
  const midY = (forehead.y + chin.y) / 2;
  const normalized = (nose.y - midY) / faceHeight;
  return normalized * 120;
}

export function normalizeAngleDelta(delta) {
  let d = delta;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

export function faceYaw(pts) {
  const left = pts[234].x;
  const right = pts[454].x;
  const nose = pts[1].x;
  const width = Math.abs(right - left);
  if (width < 1e-6) return null;
  const ratio = (nose - Math.min(left, right)) / width;
  return Math.min(1.0, Math.abs(ratio - 0.5) * 2.0);
}

export function eyesVisible(pts, width, height, margin = 2.0) {
  const indices = [...LEFT_EYE, ...RIGHT_EYE];
  for (const i of indices) {
    const p = pts[i];
    if (!p) return false;
    if (p.x < margin || p.y < margin || p.x > width - margin || p.y > height - margin) {
      return false;
    }
  }
  return true;
}

export function headPosture(posePts, minVis = 0.4) {
  if (!posePts || posePts.length < 13) return null;
  const ls = posePts[11];
  const rs = posePts[12];
  if (!ls || !rs || ls.visibility < minVis || rs.visibility < minVis) {
    return null;
  }
  const width = dist2D(ls, rs);
  if (width < 20) return null;
  const headIndices = [0, 7, 8];
  const head = headIndices.map((i) => posePts[i]).filter((p) => p && p.visibility >= minVis);
  if (head.length === 0) return null;
  const hx = head.reduce((s, p) => s + p.x, 0) / head.length;
  const hy = head.reduce((s, p) => s + p.y, 0) / head.length;
  const mx = (ls.x + rs.x) / 2;
  const my = (ls.y + rs.y) / 2;
  const up = my - hy;
  if (up < 1e-3 && Math.abs(hx - mx) < 1e-3) return null;
  return {
    neckRatio: up / width,
    leanDeg: (Math.atan2(hx - mx, up) * 180) / Math.PI,
  };
}

export class DrowsinessDetector {
  constructor(cfg = DEFAULT_CONFIG) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.recalibrate();
  }

  updateConfig(partialCfg) {
    this.cfg = { ...this.cfg, ...partialCfg };
    const win = Math.max(1, Math.round(this.cfg.earSmoothingWindow));
    if (this._earWindow.length > win) {
      this._earWindow = this._earWindow.slice(-win);
    }
  }

  recalibrate() {
    this.calibrating = true;
    this._calStart = null;
    this._calEar = [];
    this._calPitch = [];
    this._calNeck = [];
    this._calLean = [];
    this.neckBaseline = null;
    this.leanBaseline = null;
    this.earThreshold = this.cfg.earThresholdDefault;
    this.pitchBaseline = 0.0;
    this._calNoFaceSince = null;
    this._resetState();
  }

  _resetState() {
    this._earWindow = [];
    this._closedSince = null;
    this._mouthOpenSince = null;
    this._yawnCounted = false;
    this._yawnTimes = [];
    this._headOffSince = null;
    this._turnSince = null;
    this._slumpSince = null;
    this._leanSince = null;
    this._lastPitchDev = 0.0;
    this._faceLostSince = null;
    this._lostSuspicious = false;
    this._samples = [];
    this._closedCount = 0;
  }

  _calibrate(obs, t) {
    if (this._calStart === null) this._calStart = t;
    if (obs.ear !== null && obs.ear !== undefined) {
      this._calEar.push(obs.ear);
      if (obs.pitch !== null && obs.pitch !== undefined) {
        this._calPitch.push(obs.pitch);
      }
      if (
        obs.neckRatio !== null &&
        obs.neckRatio !== undefined &&
        obs.lean !== null &&
        obs.lean !== undefined
      ) {
        this._calNeck.push(obs.neckRatio);
        this._calLean.push(obs.lean);
      }
    }
    if (t - this._calStart >= this.cfg.calibrationSeconds && this._calEar.length >= 10) {
      const thr = median(this._calEar) * this.cfg.earCalibrationRatio;
      this.earThreshold = Math.min(Math.max(thr, this.cfg.earMinThreshold), this.cfg.earMaxThreshold);
      if (this._calPitch.length > 0) {
        this.pitchBaseline = median(this._calPitch);
      }
      if (this._calNeck.length >= 5 && median(this._calNeck) >= 0.2) {
        this.neckBaseline = median(this._calNeck);
        this.leanBaseline = median(this._calLean);
      }
      this.calibrating = false;
      this._resetState();
    }
  }

  update(obs, t) {
    const cfg = this.cfg;
    const hasEar = obs.ear !== null && obs.ear !== undefined;

    if (this.calibrating) {
      this._calibrate(obs, t);
      if (!this.calibrating) {
        return {
          level: Level.NORMAL,
          reasons: [],
          calibrating: false,
          calibrationProgress: 1,
          earThreshold: this.earThreshold,
          smoothEar: obs.ear ?? null,
          eyesClosedFor: 0,
          perclos: 0,
          yawnCount: 0,
          pitchDelta: null,
          yaw: obs.yaw ?? null,
          neckRel: null,
          leanDelta: null,
        };
      }
      const elapsed = this._calStart === null ? 0 : Math.max(0, t - this._calStart);
      const progress = Math.min(0.99, Math.min(elapsed / Math.max(0.5, cfg.calibrationSeconds), this._calEar.length / 10));

      if (!hasEar) {
        if (this._calNoFaceSince === null) this._calNoFaceSince = t;
        if (t - this._calNoFaceSince >= cfg.calibrationNoFaceSeconds) {
          return {
            level: Level.WARNING,
            reasons: ["no_face_calibration"],
            calibrating: true,
            calibrationProgress: progress,
            earThreshold: this.earThreshold,
            smoothEar: null,
            eyesClosedFor: 0,
            perclos: 0,
            yawnCount: 0,
            pitchDelta: null,
            yaw: obs.yaw ?? null,
            neckRel: null,
            leanDelta: null,
          };
        }
      } else {
        this._calNoFaceSince = null;
      }

      return {
        level: Level.NORMAL,
        reasons: ["calibrating"],
        calibrating: true,
        calibrationProgress: progress,
        earThreshold: this.earThreshold,
        smoothEar: obs.ear ?? null,
        eyesClosedFor: 0,
        perclos: 0,
        yawnCount: 0,
        pitchDelta: null,
        yaw: obs.yaw ?? null,
        neckRel: null,
        leanDelta: null,
      };
    }

    const reasons = [];
    let level = Level.NORMAL;

    const { slumped, leaning, neckRel, leanDelta } = this._posture(obs);
    this._slumpSince = DrowsinessDetector._timer(this._slumpSince, slumped, t);
    this._leanSince = DrowsinessDetector._timer(this._leanSince, leaning, t);
    if (this._slumpSince !== null && t - this._slumpSince >= cfg.slumpSeconds) {
      reasons.push("head_slump");
      level = Level.DANGER;
    }
    if (this._leanSince !== null && t - this._leanSince >= cfg.leanSeconds) {
      reasons.push("head_lean");
      level = Level.DANGER;
    }

    const buildResult = (lvl, smoothEar = null, closedFor = 0, perclos = null, pitchDelta = null) => ({
      level: lvl,
      reasons,
      calibrating: false,
      calibrationProgress: 1,
      earThreshold: this.earThreshold,
      smoothEar,
      eyesClosedFor: closedFor,
      perclos: perclos === null ? this._perclos() : perclos,
      yawnCount: this._yawnTimes.length,
      pitchDelta,
      yaw: obs.yaw ?? null,
      neckRel,
      leanDelta,
    });

    if (!hasEar) {
      this._earWindow = [];
      if (this._faceLostSince === null) {
        this._faceLostSince = t;
        this._lostSuspicious =
          this._closedSince !== null || Math.abs(this._lastPitchDev) >= 0.5 * cfg.headNodDegrees;
      }
      const lostFor = t - this._faceLostSince;
      if (this._lostSuspicious || slumped || leaning) {
        if (lostFor >= cfg.faceDropSeconds) {
          reasons.push("head_drop");
          level = Level.DANGER;
        }
      } else if (lostFor >= cfg.faceLostDangerSeconds) {
        reasons.push("face_lost");
        level = Level.DANGER;
      } else if (lostFor >= cfg.faceLostWarnSeconds) {
        reasons.push("face_lost");
        level = Math.max(level, Level.WARNING);
      }
      this._mouthOpenSince = null;
      this._yawnCounted = false;
      this._headOffSince = null;
      this._turnSince = null;
      this._prune(t);
      return buildResult(level);
    }

    this._faceLostSince = null;
    this._lostSuspicious = false;

    const turned = obs.yaw !== null && obs.yaw !== undefined && obs.yaw >= cfg.yawTurnThreshold;
    if (turned) {
      if (this._turnSince === null) this._turnSince = t;
      const away = t - this._turnSince;
      if (away >= cfg.lookingAwayDangerSeconds) {
        reasons.push("looking_away");
        level = Level.DANGER;
      } else if (away >= cfg.lookingAwayWarnSeconds) {
        reasons.push("looking_away");
        level = Math.max(level, Level.WARNING);
      }
    } else {
      this._turnSince = null;
    }

    const win = Math.max(1, Math.round(cfg.earSmoothingWindow));
    if (!turned) {
      this._earWindow.push(obs.ear);
      if (this._earWindow.length > win) this._earWindow.shift();
    }
    const smoothEar = this._earWindow.length > 0 ? median(this._earWindow) : obs.ear;
    const closed = smoothEar < this.earThreshold && !turned;
    if (closed) {
      if (this._closedSince === null) this._closedSince = t;
    } else {
      this._closedSince = null;
    }
    const closedFor = this._closedSince !== null ? t - this._closedSince : 0.0;
    if (closedFor >= cfg.eyeClosedSeconds) {
      reasons.push("eyes_closed");
      level = Level.DANGER;
    }

    if (!turned) {
      this._samples.push([t, closed]);
      this._closedCount += closed ? 1 : 0;
    }
    this._prune(t);
    const perclos = this._perclos();
    if (this._span() >= cfg.perclosMinDataSeconds) {
      if (perclos >= cfg.perclosDanger) {
        reasons.push("perclos_high");
        level = Level.DANGER;
      } else if (perclos >= cfg.perclosWarn) {
        reasons.push("perclos_warn");
        level = Math.max(level, Level.WARNING);
      }
    }

    if (obs.mar !== null && obs.mar !== undefined && obs.mar > cfg.marThreshold && !turned) {
      if (this._mouthOpenSince === null) this._mouthOpenSince = t;
      if (!this._yawnCounted && t - this._mouthOpenSince >= cfg.yawnMinSeconds) {
        this._yawnTimes.push(t);
        this._yawnCounted = true;
      }
    } else {
      this._mouthOpenSince = null;
      this._yawnCounted = false;
    }
    if (this._yawnTimes.length >= cfg.yawnCountWarn) {
      reasons.push("yawning");
      level = Math.max(level, Level.WARNING);
    }

    let pitchDelta = null;
    if (obs.pitch !== null && obs.pitch !== undefined) {
      pitchDelta = normalizeAngleDelta(obs.pitch - this.pitchBaseline);
      this._lastPitchDev = pitchDelta;
    }
    if (obs.pitch !== null && obs.pitch !== undefined && !turned && this._headOff(pitchDelta)) {
      if (this._headOffSince === null) this._headOffSince = t;
    } else {
      this._headOffSince = null;
    }
    if (this._headOffSince !== null && t - this._headOffSince >= cfg.headNodSeconds) {
      reasons.push("head_nod");
      level = Level.DANGER;
    }

    return buildResult(level, smoothEar, closedFor, perclos, pitchDelta);
  }

  static _timer(since, active, t) {
    if (!active) return null;
    return since === null ? t : since;
  }

  _posture(obs) {
    if (
      obs.neckRatio === null ||
      obs.neckRatio === undefined ||
      obs.lean === null ||
      obs.lean === undefined ||
      this.neckBaseline === null ||
      this.leanBaseline === null
    ) {
      return { slumped: false, leaning: false, neckRel: null, leanDelta: null };
    }
    const neckRel = obs.neckRatio / this.neckBaseline;
    const leanDelta = obs.lean - this.leanBaseline;
    return {
      slumped: neckRel <= this.cfg.slumpRatio,
      leaning: Math.abs(leanDelta) >= this.cfg.leanDegrees,
      neckRel,
      leanDelta,
    };
  }

  _headOff(delta) {
    const { headNodDirection: d, headNodDegrees: thr } = this.cfg;
    if (d === "positive") return delta >= thr;
    if (d === "negative") return delta <= -thr;
    return Math.abs(delta) >= thr;
  }

  _prune(t) {
    while (this._samples.length > 0 && t - this._samples[0][0] > this.cfg.perclosWindowSeconds) {
      const oldest = this._samples.shift();
      if (oldest[1]) this._closedCount -= 1;
    }
    while (this._yawnTimes.length > 0 && t - this._yawnTimes[0] > this.cfg.yawnWindowSeconds) {
      this._yawnTimes.shift();
    }
  }

  _perclos() {
    return this._samples.length > 0 ? this._closedCount / this._samples.length : 0.0;
  }

  _span() {
    if (this._samples.length < 2) return 0.0;
    return this._samples[this._samples.length - 1][0] - this._samples[0][0];
  }
}
