// カメラ映像から打刻用の顔写真（JPEG）を作る（ブラウザ専用）
// スマホ忘れ打刻（店舗タブレット）と自撮り打刻で共通。

/** 撮影画像の長辺（px）。顔が判別できれば十分なので小さくして通信量を抑える */
export const PHOTO_MAX_SIDE = 480;
/** サーバーの上限（MAX_PHOTO_BYTES）と同じ */
export const PHOTO_MAX_BYTES = 300 * 1024;

/** video 要素の現在のフレームを長辺480pxのJPEGにする。大きすぎれば画質を落として作り直す */
export function captureJpeg(video: HTMLVideoElement): Promise<Blob | null> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const toBlob = (quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  return toBlob(0.7).then((blob) => (blob && blob.size > PHOTO_MAX_BYTES ? toBlob(0.4) : blob));
}
