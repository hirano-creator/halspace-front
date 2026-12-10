// GPS＋自撮り打刻API（POST multipart: type, lat, lng, photo）
//
// QR必須のスタッフが、店舗のQRを使えないとき（停電・店舗PCの停止など）に自分のスマホから打刻する経路。
// 本人であることは顔写真で、店舗にいることは位置情報で示す。
// - 打刻先は本人の所属部署。その部署で「GPS＋自撮り打刻」が有効で、座標・許容半径が設定済みであること
// - 位置情報は必須で、許容半径の外なら打刻しない（個人の GPS 判定設定に関係なく確かめる）
// - 写真はキオスクと同じく打刻のコミット後に保存し、保存に失敗しても打刻は成立させる（90日で自動削除）

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { resolveFeatures } from "@/lib/auth/features";
import { distanceMeters } from "@/lib/geo";
import { todayString, nowTimeString } from "@/lib/utils/time";
import { toClockEventType, CLOCK_EVENT_LABELS } from "@/lib/attendance/clock";
import { attachPunchPhoto, readPunchPhoto, registerPunch } from "@/lib/attendance/punch-service";
import { isPhotoStorageReady } from "@/lib/storage/photo-storage";
import { calcLateMinutes } from "../_shared";
import type { SelfiePunchState } from "@/app/(app)/clock/types";

function fail(error: string, status = 200) {
  return NextResponse.json<SelfiePunchState>(
    {
      error,
      success: false,
      punchedLabel: null,
      punchedTime: null,
      lateMinutes: 0,
      eventId: null,
      needsApproval: false,
      photoFailed: false,
    },
    { status },
  );
}

export async function POST(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const me = await prisma.user.findUnique({ where: { id: viewer.id }, include: { department: true } });
  if (!me || !me.isActive) return fail("アカウントが無効です");
  if (resolveFeatures(me.featureOverrides).clockMode === "free") {
    return fail("このアカウントは通常の打刻ボタンで打刻できます");
  }

  const department = me.department;
  if (
    !department?.selfiePunchEnabled ||
    department.latitude == null ||
    department.longitude == null ||
    department.allowedRadiusMeters == null ||
    !isPhotoStorageReady()
  ) {
    return fail("この店舗ではGPS＋自撮り打刻は利用できません");
  }

  const formData = await request.formData();
  const type = toClockEventType(String(formData.get("type") ?? ""));
  if (!type) return fail("不正な打刻種別です", 400);

  const lat = Number(formData.get("lat"));
  const lng = Number(formData.get("lng"));
  if (!formData.get("lat") || !formData.get("lng") || Number.isNaN(lat) || Number.isNaN(lng)) {
    return fail("位置情報を取得できませんでした。位置情報の利用を許可してから、もう一度お試しください");
  }
  const distance = distanceMeters(department.latitude, department.longitude, lat, lng);
  if (distance > department.allowedRadiusMeters) {
    return fail(
      `店舗から離れすぎています（約${Math.round(distance)}m）。店舗の近くでもう一度お試しください。` +
        "建物の中で位置がずれる場合は「QRコードが読めないとき」から承認待ちで打刻できます",
    );
  }

  const photo = await readPunchPhoto(formData.get("photo"));
  if (!photo.ok) return fail(photo.error, 400);

  const time = nowTimeString();
  const date = todayString();

  let eventId: string;
  try {
    const outcome = await registerPunch({
      userId: me.id,
      date,
      time,
      departmentId: department.id,
      choice: { kind: "fixed", type },
      via: "SELFIE",
      latitude: lat,
      longitude: lng,
      distanceMeters: distance,
    });
    if (!outcome.ok) return fail(outcome.reason === "invalid" ? outcome.error : "打刻できませんでした");
    eventId = outcome.eventId;
  } catch (e) {
    console.error("自撮り打刻エラー:", e);
    return fail("打刻に失敗しました", 500);
  }

  const photoFailed = !(await attachPunchPhoto(eventId, date, photo.bytes));
  const lateMinutes = type === "IN" ? await calcLateMinutes(me.id, date, time, department) : 0;

  return NextResponse.json<SelfiePunchState>({
    error: null,
    success: true,
    punchedLabel: CLOCK_EVENT_LABELS[type],
    punchedTime: time,
    lateMinutes,
    eventId,
    needsApproval: false,
    photoFailed,
  });
}
