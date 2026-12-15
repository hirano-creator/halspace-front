// NFCタグ打刻の「控え」（ブラウザ側だけで使う）
//
// 圏外・サーバー停止などで /api/nfc/punch に届かなかった読み取り（e, c）を、かざした時刻と一緒に
// localStorage に控えておき、次にタグにかざしたとき（/t）や打刻画面（/clock）を開いたときに古い順に送る。
// タグの暗号（SUN）が「その時そのタグにかざした」証拠になるので、後から送っても代わりに打つことはできない。
// サーバー側の受付条件は src/app/api/nfc/punch/route.ts の handleDelayed。

import type { NfcPunchResponse } from "@/app/t/types";

/** 端末キーの保存先（この端末のこのブラウザだけ。sessionStorage のログインとは別） */
export const DEVICE_KEY_STORAGE = "timecalc_punch_device";
const QUEUE_STORAGE = "timecalc_nfc_queue";
/** 控えておく上限（壊れたときに増え続けないように） */
const MAX_QUEUE = 20;

export interface QueuedTap {
  e: string;
  c: string;
  /** かざした時刻（ISO） */
  tappedAt: string;
}

export interface FlushedTap {
  tap: QueuedTap;
  result: NfcPunchResponse;
}

export function readDeviceKey(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY_STORAGE);
  } catch {
    return null;
  }
}

export function readQueue(): QueuedTap[] {
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_STORAGE) ?? "[]") as unknown;
    return Array.isArray(raw) ? (raw as QueuedTap[]).filter((t) => t && t.e && t.c && t.tappedAt) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedTap[]) {
  try {
    if (queue.length === 0) localStorage.removeItem(QUEUE_STORAGE);
    else localStorage.setItem(QUEUE_STORAGE, JSON.stringify(queue.slice(-MAX_QUEUE)));
  } catch {
    // 保存できない（プライベートブラウズ等）ときは控えられない
  }
}

/** 控えに足す（同じ読み取りは1回だけ） */
export function enqueueTap(tap: QueuedTap): boolean {
  const queue = readQueue();
  if (!queue.some((t) => t.e === tap.e)) queue.push(tap);
  writeQueue(queue);
  return readQueue().some((t) => t.e === tap.e);
}

/**
 * 応答が「サーバーに届かなかった」ものか。届かなかった読み取りは控えて後で送る。
 * 503（鍵が未設定＝機能オフ）は届いているので控えない。
 */
export function isUnreachable(res: Response | null, body: unknown): boolean {
  if (!res) return true;
  if (res.status === 503) return false;
  if (res.status >= 500) return true;
  return !body || typeof body !== "object" || !("status" in body);
}

/** 1件送る。届かなかったら null */
export async function sendTap(
  form: { e: string; c: string; deviceKey: string; tappedAt?: string; force?: boolean; confirm?: boolean },
): Promise<{ res: Response; body: NfcPunchResponse } | null> {
  const fd = new FormData();
  fd.set("e", form.e);
  fd.set("c", form.c);
  fd.set("deviceKey", form.deviceKey);
  if (form.tappedAt) fd.set("tappedAt", form.tappedAt);
  if (form.force) fd.set("force", "on");
  if (form.confirm) fd.set("confirm", "on");
  let res: Response | null = null;
  let body: unknown = null;
  try {
    res = await fetch("/api/nfc/punch", { method: "POST", body: fd });
    body = await res.json().catch(() => null);
  } catch {
    return null;
  }
  if (isUnreachable(res, body)) return null;
  return { res: res!, body: body as NfcPunchResponse };
}

/**
 * 控えを古い順に送る。届かなかったらそこで止め、残りは控えたままにする。
 * 端末の登録が解除されていたら（deviceInvalid）止めて控えは残す（ログインし直した後に送れる）。
 */
export async function flushNfcQueue(deviceKey: string): Promise<{ sent: FlushedTap[]; remaining: number; deviceInvalid: boolean }> {
  const queue = readQueue();
  const sent: FlushedTap[] = [];
  let deviceInvalid = false;
  while (queue.length > 0) {
    const tap = queue[0];
    const r = await sendTap({ e: tap.e, c: tap.c, deviceKey, tappedAt: tap.tappedAt });
    if (!r) break;
    if (r.body.status === "deviceInvalid") {
      deviceInvalid = true;
      break;
    }
    queue.shift();
    writeQueue(queue);
    sent.push({ tap, result: r.body });
  }
  return { sent, remaining: queue.length, deviceInvalid };
}

/** かざした時刻を "8:52" の形で表示する */
export function tapTimeLabel(tap: QueuedTap): string {
  const d = new Date(tap.tappedAt);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
