// 勤怠一覧の備考に出す「打刻のしかた」バッジの元データ（components/kiosk-photo-badge.tsx が表示する）
// 写真つきの打刻（店舗端末・自撮り・カード）と、通信できずに後から送られたタグ打刻が対象。
// 社員詳細（api/employees/[id]/detail）とマイページ（api/my）で共通に使う。

import type { ClockEventType } from "./clock";
import type { KioskPunchInfo } from "@/components/kiosk-photo-badge";

interface EventLike {
  id: string;
  type: string;
  time: string;
  via: string;
  photoKey: string | null;
  distanceMeters: number | null;
  delayedSentAt: Date | null;
}

export function toPunchBadgeInfo(e: EventLike): KioskPunchInfo | null {
  const base = { eventId: e.id, type: e.type as ClockEventType, time: e.time };
  if (e.delayedSentAt) {
    return { ...base, hasPhoto: false, via: "NFC_DELAYED", delayedSentAt: e.delayedSentAt.toISOString() };
  }
  if (e.via === "KIOSK" || e.via === "SELFIE" || e.via === "CARD") {
    return {
      ...base,
      hasPhoto: e.photoKey !== null,
      via: e.via,
      distanceMeters: e.via === "SELFIE" ? e.distanceMeters : null,
    };
  }
  return null;
}
