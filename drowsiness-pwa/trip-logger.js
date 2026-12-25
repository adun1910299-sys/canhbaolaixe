/**
 * Ghi nhật ký phiên lái & xuất CSV chuẩn UTF-8 (có BOM để Excel mở tiếng Việt không lỗi font).
 */
const HISTORY_KEY = "safedrive_ai_trips_v1";
const MAX_SAVED_TRIPS = 20;

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function formatDateTimeVi(isoString) {
  try {
    const d = new Date(isoString);
    return d.toLocaleString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return isoString || "--";
  }
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export class TripLogger {
  constructor(storage = null) {
    this._storage = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    this.activeTrip = null;
    this._prevLevel = 0;
    this._prevReasonsKey = "";
    this._prevYawnCount = 0;
    this._earSum = 0;
    this._earCount = 0;
    this._sampleBuffer = []; // downsample ~1Hz for compact CSV
    this._lastSampleSec = -1;
  }

  start(mode = "camera", nowMs = Date.now()) {
    this.activeTrip = {
      id: `trip_${nowMs}`,
      mode, // "camera" | "video"
      startedAt: new Date(nowMs).toISOString(),
      endedAt: null,
      durationSec: 0,
      warningCount: 0,
      dangerCount: 0,
      yawnTotal: 0,
      maxClosedSec: 0,
      avgEar: null,
      minEar: null,
      earThreshold: null,
      events: [], // { tSec, timestamp, level, reasons, ear, mar, perclos }
      samples: [], // { tSec, ear, mar, perclos, level }
    };
    this._prevLevel = 0;
    this._prevReasonsKey = "";
    this._prevYawnCount = 0;
    this._earSum = 0;
    this._earCount = 0;
    this._lastSampleSec = -1;
    this._startMs = nowMs;
  }

  recordFrame(res, obs, effectiveLevel, elapsedSec, nowMs = Date.now()) {
    const trip = this.activeTrip;
    if (!trip || res.calibrating) return;

    trip.durationSec = Math.max(trip.durationSec, elapsedSec);
    trip.earThreshold = res.earThreshold;

    const ear = res.smoothEar !== null && res.smoothEar !== undefined ? res.smoothEar : obs.ear;
    if (ear !== null && ear !== undefined && !Number.isNaN(ear)) {
      this._earSum += ear;
      this._earCount += 1;
      trip.avgEar = this._earSum / this._earCount;
      trip.minEar = trip.minEar === null ? ear : Math.min(trip.minEar, ear);
    }

    if ((res.eyesClosedFor || 0) > trip.maxClosedSec) {
      trip.maxClosedSec = res.eyesClosedFor;
    }

    // Đếm ngáp mới tăng (vì res.yawnCount là cửa sổ trượt 120s)
    if ((res.yawnCount || 0) > this._prevYawnCount) {
      trip.yawnTotal += res.yawnCount - this._prevYawnCount;
    }
    this._prevYawnCount = res.yawnCount || 0;

    // Ghi mẫu 1 giây/lần để xuất chuỗi thời gian cho biểu đồ STEM
    if (elapsedSec - this._lastSampleSec >= 1.0) {
      this._lastSampleSec = elapsedSec;
      if (trip.samples.length < 3600) {
        trip.samples.push({
          tSec: Number(elapsedSec.toFixed(1)),
          ear: ear === null || ear === undefined ? null : Number(ear.toFixed(3)),
          mar: obs.mar === null || obs.mar === undefined ? null : Number(obs.mar.toFixed(3)),
          perclos: Number(((res.perclos || 0) * 100).toFixed(1)),
          level: effectiveLevel,
        });
      }
    }

    // Ghi sự kiện khi chuyển mức cảnh báo hoặc đổi lý do
    const reasonsKey = (res.reasons || []).join("|");
    if (effectiveLevel > 0 && (effectiveLevel !== this._prevLevel || reasonsKey !== this._prevReasonsKey)) {
      if (effectiveLevel === 1 && this._prevLevel < 1) trip.warningCount += 1;
      if (effectiveLevel === 2 && this._prevLevel < 2) trip.dangerCount += 1;

      if (trip.events.length < 250) {
        trip.events.push({
          tSec: Number(elapsedSec.toFixed(1)),
          timestamp: new Date(nowMs).toISOString(),
          level: effectiveLevel,
          reasons: [...(res.reasons || [])],
          ear: ear === null || ear === undefined ? null : Number(ear.toFixed(3)),
          mar: obs.mar === null || obs.mar === undefined ? null : Number(obs.mar.toFixed(3)),
          perclos: Number(((res.perclos || 0) * 100).toFixed(1)),
        });
      }
    }

    this._prevLevel = effectiveLevel;
    this._prevReasonsKey = reasonsKey;
  }

  stop(nowMs = Date.now(), minDurationSec = 3) {
    const trip = this.activeTrip;
    if (!trip) return null;
    trip.endedAt = new Date(nowMs).toISOString();
    trip.durationSec = Math.max(trip.durationSec, (nowMs - (this._startMs || nowMs)) / 1000);
    this.activeTrip = null;

    if (trip.durationSec < minDurationSec && trip.events.length === 0) {
      return null;
    }

    // Giới hạn samples khi lưu vào localStorage để tránh đầy bộ nhớ
    const toSave = {
      ...trip,
      samples: trip.samples.slice(-600),
    };
    const history = this.getHistory();
    history.unshift(toSave);
    this._saveHistory(history.slice(0, MAX_SAVED_TRIPS));
    return toSave;
  }

  getHistory() {
    if (!this._storage) return [];
    try {
      const raw = this._storage.getItem(HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  clearHistory() {
    if (!this._storage) return;
    try {
      this._storage.removeItem(HISTORY_KEY);
    } catch {
      // ignore
    }
  }

  _saveHistory(list) {
    if (!this._storage) return;
    try {
      this._storage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch {
      // Nếu đầy bộ nhớ thì bỏ bớt dữ liệu mẫu chi tiết
      try {
        const compact = list.slice(0, 10).map((t) => ({ ...t, samples: [] }));
        this._storage.setItem(HISTORY_KEY, JSON.stringify(compact));
      } catch {
        // ignore
      }
    }
  }
}

export function buildTripCsv(trip, reasonMap = {}) {
  const lines = [];
  lines.push(["THONG_TIN_PHIEN", "GIA_TRI"].map(escapeCsvCell).join(","));
  lines.push(["Mã phiên", trip.id].map(escapeCsvCell).join(","));
  lines.push(["Nguồn", trip.mode === "video" ? "File video demo" : "Camera trực tiếp"].map(escapeCsvCell).join(","));
  lines.push(["Bắt đầu", formatDateTimeVi(trip.startedAt)].map(escapeCsvCell).join(","));
  lines.push(["Kết thúc", trip.endedAt ? formatDateTimeVi(trip.endedAt) : "Đang chạy"].map(escapeCsvCell).join(","));
  lines.push(["Thời lượng (giây)", (trip.durationSec || 0).toFixed(1)].map(escapeCsvCell).join(","));
  lines.push(["Số lần CẢNH BÁO", trip.warningCount || 0].map(escapeCsvCell).join(","));
  lines.push(["Số lần NGUY HIỂM", trip.dangerCount || 0].map(escapeCsvCell).join(","));
  lines.push(["Tổng số lần ngáp", trip.yawnTotal || 0].map(escapeCsvCell).join(","));
  lines.push(["Nhắm mắt lâu nhất (giây)", (trip.maxClosedSec || 0).toFixed(2)].map(escapeCsvCell).join(","));
  lines.push(["EAR trung bình", trip.avgEar !== null && trip.avgEar !== undefined ? trip.avgEar.toFixed(3) : ""].map(escapeCsvCell).join(","));
  lines.push(["EAR thấp nhất", trip.minEar !== null && trip.minEar !== undefined ? trip.minEar.toFixed(3) : ""].map(escapeCsvCell).join(","));
  lines.push(["Ngưỡng EAR hiệu chuẩn", trip.earThreshold !== null && trip.earThreshold !== undefined ? trip.earThreshold.toFixed(3) : ""].map(escapeCsvCell).join(","));

  lines.push("");
  lines.push(["NHAT_KY_SU_KIEN", "Giây thứ", "Thời điểm", "Mức độ", "Lý do", "EAR", "MAR", "PERCLOS (%)"].map(escapeCsvCell).join(","));
  for (const ev of trip.events || []) {
    const levelName = ev.level === 2 ? "NGUY HIỂM" : ev.level === 1 ? "CẢNH BÁO" : "BÌNH THƯỜNG";
    const reasonText = (ev.reasons || []).map((r) => reasonMap[r] || r).join("; ");
    lines.push(
      [
        "SU_KIEN",
        ev.tSec,
        formatDateTimeVi(ev.timestamp),
        levelName,
        reasonText,
        ev.ear ?? "",
        ev.mar ?? "",
        ev.perclos ?? "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  lines.push("");
  lines.push(["CHUOI_THOI_GIAN_1S", "Giây thứ", "EAR", "MAR", "PERCLOS (%)", "Mức độ"].map(escapeCsvCell).join(","));
  for (const sp of trip.samples || []) {
    lines.push(
      ["MAU", sp.tSec, sp.ear ?? "", sp.mar ?? "", sp.perclos ?? "", sp.level ?? 0]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  // UTF-8 BOM để Microsoft Excel đọc đúng dấu tiếng Việt
  return "\uFEFF" + lines.join("\r\n");
}

export function buildAllTripsSummaryCsv(trips) {
  const header = [
    "Mã phiên",
    "Nguồn",
    "Bắt đầu",
    "Thời lượng (giây)",
    "CẢNH BÁO",
    "NGUY HIỂM",
    "Số lần ngáp",
    "Nhắm mắt lâu nhất (s)",
    "EAR trung bình",
    "EAR thấp nhất",
    "Ngưỡng EAR",
  ];
  const lines = [header.map(escapeCsvCell).join(",")];
  for (const t of trips || []) {
    lines.push(
      [
        t.id,
        t.mode === "video" ? "Video demo" : "Camera",
        formatDateTimeVi(t.startedAt),
        (t.durationSec || 0).toFixed(1),
        t.warningCount || 0,
        t.dangerCount || 0,
        t.yawnTotal || 0,
        (t.maxClosedSec || 0).toFixed(2),
        t.avgEar !== null && t.avgEar !== undefined ? t.avgEar.toFixed(3) : "",
        t.minEar !== null && t.minEar !== undefined ? t.minEar.toFixed(3) : "",
        t.earThreshold !== null && t.earThreshold !== undefined ? t.earThreshold.toFixed(3) : "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}

export function downloadCsv(filename, csvContent) {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
