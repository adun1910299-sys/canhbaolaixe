/**
 * Tăng sáng thích nghi nhẹ cho khung hình thiếu sáng (tương đương mục tiêu của CLAHE trong main.py),
 * tối ưu LUT 256 phần tử để chạy mượt trên CPU/GPU điện thoại.
 */
export class LowLightEnhancer {
  constructor(maxWidth = 360) {
    this.maxWidth = maxWidth;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this._sampleCanvas = document.createElement("canvas");
    this._sampleCanvas.width = 48;
    this._sampleCanvas.height = 36;
    this._sampleCtx = this._sampleCanvas.getContext("2d", { willReadFrequently: true });
    this._lastLuma = 128;
    this._lastActive = false;
    this._frameCount = 0;
    this._lutCache = new Map();
  }

  _getLut(gamma) {
    const key = gamma.toFixed(2);
    let lut = this._lutCache.get(key);
    if (!lut) {
      lut = new Uint8ClampedArray(256);
      const invGamma = 1 / gamma;
      for (let i = 0; i < 256; i++) {
        // Gamma boost + mild S-contrast stretch so eye rims stay crisp
        let v = Math.pow(i / 255, invGamma);
        v = (v - 0.5) * 1.12 + 0.5;
        lut[i] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
      if (this._lutCache.size > 16) this._lutCache.clear();
      this._lutCache.set(key, lut);
    }
    return lut;
  }

  measureLuma(video) {
    this._sampleCtx.drawImage(video, 0, 0, 48, 36);
    const data = this._sampleCtx.getImageData(0, 0, 48, 36).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      // Rec.601 Y channel matching OpenCV YCrCb
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return sum / (48 * 36);
  }

  /**
   * Trả về { input, active, luma } — nếu đủ sáng trả thẳng phần tử <video> để khỏi copy pixel.
   */
  process(video, enabled, threshold = 75) {
    if (!enabled) {
      this._lastActive = false;
      return { input: video, active: false, luma: this._lastLuma };
    }

    // Đo độ sáng mỗi 6 khung hình để tiết kiệm CPU
    if (this._frameCount % 6 === 0) {
      this._lastLuma = this.measureLuma(video);
      this._lastActive = this._lastLuma < threshold;
    }
    this._frameCount += 1;

    if (!this._lastActive) {
      return { input: video, active: false, luma: this._lastLuma };
    }

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const scale = Math.min(1, this.maxWidth / vw);
    const w = Math.max(16, Math.round(vw * scale));
    const h = Math.max(16, Math.round(vh * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    this.ctx.drawImage(video, 0, 0, w, h);
    const img = this.ctx.getImageData(0, 0, w, h);
    const d = img.data;
    // Gamma tự điều chỉnh theo mức tối (càng tối càng nâng mạnh, tối đa 2.2)
    const gamma = Math.min(2.2, Math.max(1.25, threshold / Math.max(22, this._lastLuma) * 1.15));
    const lut = this._getLut(gamma);
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]];
      d[i + 1] = lut[d[i + 1]];
      d[i + 2] = lut[d[i + 2]];
    }
    this.ctx.putImageData(img, 0, 0);
    return { input: this.canvas, active: true, luma: this._lastLuma };
  }
}
