// スマホ忘れ打刻：店舗タブレットからの顔写真つき打刻（POST multipart: userId, type, photo, cardCode?）
// cardCode つき = 打刻カードをかざして本人を選んだ（カードの持ち主と userId が一致すること。via="CARD"）
//
// 本人の端末ではないので、代わりの打刻の抑止として撮影写真を必須にする（顔の照合はしない）。
// 打刻そのものは /api/clock/punch と同じく、ユーザー単位の advisory lock を取った1つの
// トランザクションで「状態確認→登録→導出」を行う。時刻はサーバー時刻。
// 写真はコミット後に保存し、保存に失敗しても打刻は成立させる（photoKey=null で「写真なし」と表示）。

import { NextResponse } from "next/server";
import { clientIp } from "@/lib/auth/login-throttle";
import { todayString, nowTimeString } from "@/lib/utils/time";
import { toClockEventType, CLOCK_EVENT_LABELS } from "@/lib/attendance/clock";
import { attachPunchPhoto, readPunchPhoto, registerPunch } from "@/lib/attendance/punch-service";
import { calcLateMinutes } from "../../../clock/_shared";
import { prisma } from "@/lib/db";
import { findActiveCard, normalizeCardCode } from "@/lib/attendance/punch-card";
import { findKioskStaff, kioskPunchThrottle, resolveKioskDepartment } from "../../_shared";
import type { KioskPunchResponse } from "@/app/qr/[kioskKey]/punch/types";

function fail(error: string, status = 200) {
  return NextResponse.json<KioskPunchResponse>(
    { error, success: false, punchedLabel: null, punchedTime: null, lateMinutes: 0, photoFailed: false },
    { status },
  );
}

export async function POST(request: Request, { params }: { params: Promise<{ kioskKey: string }> }) {
  const ip = clientIp(request);
  const lockedFor = kioskPunchThrottle.lockedFor(ip);
  if (lockedFor !== null) {
    return fail(`打刻が続けて行われたため一時的に受け付けを停止しています。約${Math.ceil(lockedFor / 60)}分後にお試しください`, 429);
  }
  kioskPunchThrottle.recordFailure(ip);

  const { kioskKey } = await params;
  const ctx = await resolveKioskDepartment(kioskKey);
  if (!ctx.ok) return ctx.response;
  const { department } = ctx;

  const formData = await request.formData();
  const type = toClockEventType(String(formData.get("type") ?? ""));
  if (!type) return fail("不正な打刻種別です", 400);

  const photo = await readPunchPhoto(formData.get("photo"));
  if (!photo.ok) return fail(photo.error, 400);

  const user = await findKioskStaff(department, String(formData.get("userId") ?? "").trim());
  if (!user) return fail("このスタッフはこの店舗では打刻できません", 403);

  const cardRaw = String(formData.get("cardCode") ?? "");
  let cardId: string | null = null;
  if (cardRaw) {
    const code = normalizeCardCode(cardRaw);
    const card = code ? await findActiveCard(code) : null;
    if (!card || card.userId !== user.id) return fail("カードを確かめられませんでした。もう一度かざしてください", 403);
    cardId = card.id;
  }

  const time = nowTimeString();
  const date = todayString();

  let eventId: string;
  try {
    const outcome = await registerPunch({
      userId: user.id,
      date,
      time,
      departmentId: department.id,
      choice: { kind: "fixed", type },
      via: cardId ? "CARD" : "KIOSK",
    });
    if (!outcome.ok) return fail(outcome.reason === "invalid" ? outcome.error : "打刻できませんでした");
    eventId = outcome.eventId;
  } catch (e) {
    console.error("キオスク打刻エラー:", e);
    return fail("打刻に失敗しました", 500);
  }

  if (cardId) await prisma.punchCard.update({ where: { id: cardId }, data: { lastUsedAt: new Date() } });
  const photoFailed = !(await attachPunchPhoto(eventId, date, photo.bytes));

  const lateMinutes = type === "IN" ? await calcLateMinutes(user.id, date, time, department) : 0;

  return NextResponse.json<KioskPunchResponse>({
    error: null,
    success: true,
    punchedLabel: CLOCK_EVENT_LABELS[type],
    punchedTime: time,
    lateMinutes,
    photoFailed,
  });
}
