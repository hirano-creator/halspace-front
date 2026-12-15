// 出勤・退勤QRのスキャン即打刻API（POST、「スキャン即打刻」設定のスタッフ専用）
// 旧 clock/actions.ts の autoPunchAction をそのまま移植
//
// 状態の確認から打刻の登録・導出までは punch と同じくユーザー単位の advisory lock 付き
// トランザクションで行う（QR画面を続けて2回開いた場合などの同時送信で重複しないように）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { resolveFeatures } from "@/lib/auth/features";
import { todayString, nowTimeString } from "@/lib/utils/time";
import { CLOCK_EVENT_LABELS, type ClockEventType } from "@/lib/attendance/clock";
import { registerPunch } from "@/lib/attendance/punch-service";
import { resolveClockDepartment, checkGps, calcLateMinutes } from "../_shared";
import type { AutoPunchState } from "@/app/(app)/clock/types";

const emptyAutoState: Omit<AutoPunchState, "error" | "success"> = {
  punchedLabel: null,
  punchedTime: null,
  lateMinutes: 0,
  eventId: null,
  alreadyPunched: false,
  confirmOut: false,
};

export async function POST(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const formData = await request.formData();

  const me = await prisma.user.findUnique({ where: { id: viewer.id } });
  if (!me || !me.isActive) {
    return NextResponse.json<AutoPunchState>({
      error: "アカウントが無効です",
      success: false,
      ...emptyAutoState,
    });
  }
  const features = resolveFeatures(me.featureOverrides);
  if (features.clockMode !== "qrScan") {
    return NextResponse.json<AutoPunchState>({
      error: "この操作は「スキャン即打刻」設定のスタッフのみ利用できます",
      success: false,
      ...emptyAutoState,
    });
  }

  const requestedDepartmentId = String(formData.get("departmentId") ?? "").trim() || null;
  const token = String(formData.get("token") ?? "").trim() || null;
  const force = formData.get("force") === "on";
  const confirmed = formData.get("confirm") === "on";

  const ctx = await resolveClockDepartment(features.clockMode, requestedDepartmentId, me.departmentId, token);
  if (!ctx.ok) {
    return NextResponse.json<AutoPunchState>({ error: ctx.error, success: false, ...emptyAutoState });
  }
  const { department } = ctx;

  const latRaw = formData.get("lat");
  const lngRaw = formData.get("lng");
  const lat = latRaw !== null && latRaw !== "" ? Number(latRaw) : null;
  const lng = lngRaw !== null && lngRaw !== "" ? Number(lngRaw) : null;

  const gps = checkGps(me, department, lat, lng);
  if (!gps.ok) {
    return NextResponse.json<AutoPunchState>({ error: gps.error, success: false, ...emptyAutoState });
  }

  const time = nowTimeString();
  const date = todayString();

  let eventId: string;
  let type: ClockEventType;
  try {
    const outcome = await registerPunch({
      userId: viewer.id,
      date,
      time,
      departmentId: department?.id ?? null,
      choice: { kind: "auto", force, confirmed },
      latitude: lat,
      longitude: lng,
      distanceMeters: gps.distance,
    });
    if (!outcome.ok) {
      if (outcome.reason === "recent") {
        return NextResponse.json<AutoPunchState>({
          error: null,
          success: false,
          punchedLabel: CLOCK_EVENT_LABELS[outcome.last.type],
          punchedTime: outcome.last.time,
          lateMinutes: 0,
          eventId: outcome.last.id,
          alreadyPunched: true,
          confirmOut: false,
        });
      }
      if (outcome.reason === "confirmOut") {
        return NextResponse.json<AutoPunchState>({ error: null, success: false, ...emptyAutoState, confirmOut: true });
      }
      const error = outcome.reason === "invalid" ? outcome.error : "打刻できませんでした";
      return NextResponse.json<AutoPunchState>({ error, success: false, ...emptyAutoState });
    }
    eventId = outcome.eventId;
    type = outcome.type;
  } catch (e) {
    console.error("自動打刻エラー:", e);
    return NextResponse.json<AutoPunchState>({
      error: "打刻に失敗しました",
      success: false,
      ...emptyAutoState,
    }, { status: 500 });
  }

  const lateMinutes = type === "IN" ? await calcLateMinutes(viewer.id, date, time, department) : 0;

  return NextResponse.json<AutoPunchState>({
    error: null,
    success: true,
    punchedLabel: CLOCK_EVENT_LABELS[type],
    punchedTime: time,
    lateMinutes,
    eventId,
    alreadyPunched: false,
    confirmOut: false,
  });
}
