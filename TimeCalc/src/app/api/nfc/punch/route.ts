// NFCタグ打刻API（POST form: e, c, deviceKey, force?, confirm?）
//
// 1. 端末キーで本人を確かめる（ログインの代わり。/api/nfc/devices で発行）
// 2. タグの SUN（e, c）を検証し、UID と読み取りカウンターを得る（lib/nfc/sun.ts）
// 3. カウンターが前回より大きいこと＝今まさにかざされたことを確かめ、保存する（使い回し防止）
// 4. タグの部署（本人と同じ会社に限る）で、スキャン即打刻と同じ自動判定で打刻する
//    （勤務外→出勤、出勤中→退勤、外出中→確認、2分以内の連続タップは打たない）
//
// 「外出中なので確認」「さっき打刻済み」のあとの操作（confirm / force）は、同じ読み取りの続きとして
// 同じカウンターでも受け付ける。ただし同じ端末から・2分以内に限る（別の端末でURLを使い回せないように）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { todayString, nowTimeString } from "@/lib/utils/time";
import { CLOCK_EVENT_LABELS } from "@/lib/attendance/clock";
import { AUTO_PUNCH_GUARD_MS, registerPunch } from "@/lib/attendance/punch-service";
import { sunKeysFromEnv, verifySun } from "@/lib/nfc/sun";
import { canManageTags, canPunchAtDepartment, findPunchDevice } from "@/lib/nfc/device";
import { calcLateMinutes } from "../../clock/_shared";
import type { NfcPunchResponse } from "@/app/t/types";

const reply = (body: NfcPunchResponse, status = 200) => NextResponse.json<NfcPunchResponse>(body, { status });

export async function POST(request: Request) {
  const keys = sunKeysFromEnv();
  if (!keys) return reply({ status: "error", error: "NFCタグでの打刻は準備中です" }, 503);

  const formData = await request.formData();
  const e = String(formData.get("e") ?? "");
  const c = String(formData.get("c") ?? "");
  const force = formData.get("force") === "on";
  const confirmed = formData.get("confirm") === "on";

  const device = await findPunchDevice(String(formData.get("deviceKey") ?? ""));
  if (!device) {
    return reply(
      { status: "deviceInvalid", error: "この端末は打刻用に登録されていないか、登録が解除されています" },
      401,
    );
  }
  const user = device.user;

  const sun = verifySun(e, c, keys.metaKey, keys.fileKey);
  if (!sun.ok) return reply({ status: "error", error: sun.error });
  const { uid, counter } = sun.reading;

  const tag = await prisma.nfcTag.findUnique({ where: { uid }, include: { department: true } });
  if (!tag) {
    const canRegister = canManageTags(user);
    const departments = canRegister
      ? await prisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } })
      : [];
    return reply({ status: "unregistered", uid, canRegister, departments });
  }

  if (!canPunchAtDepartment(user.department, tag.department)) {
    return reply({ status: "error", error: "所属している会社以外の店舗のタグでは打刻できません" });
  }

  // 読み取りカウンターの確認（使い回し防止）
  const now = new Date();
  const continuing =
    (force || confirmed) &&
    counter === tag.lastCounter &&
    tag.lastDeviceId === device.id &&
    tag.lastUsedAt !== null &&
    now.getTime() - tag.lastUsedAt.getTime() < AUTO_PUNCH_GUARD_MS;
  if (!continuing) {
    // 「前回より大きいときだけ更新」を1文で行い、同時に届いた同じ読み取りは片方だけ通す
    const claimed = await prisma.nfcTag.updateMany({
      where: { id: tag.id, lastCounter: { lt: counter } },
      data: { lastCounter: counter, lastDeviceId: device.id, lastUsedAt: now },
    });
    if (claimed.count === 0) {
      return reply({
        status: "error",
        error: "この読み取りは使用済みです。もう一度タグにスマホをかざしてください",
      });
    }
  }
  await prisma.punchDevice.update({ where: { id: device.id }, data: { lastUsedAt: now } });

  const time = nowTimeString();
  const date = todayString();
  let outcome;
  try {
    outcome = await registerPunch({
      userId: user.id,
      date,
      time,
      departmentId: tag.departmentId,
      choice: { kind: "auto", force, confirmed },
      via: "NFC",
    });
  } catch (err) {
    console.error("NFC打刻エラー:", err);
    return reply({ status: "error", error: "打刻に失敗しました" }, 500);
  }

  if (!outcome.ok) {
    if (outcome.reason === "recent") {
      return reply({
        status: "recent",
        userName: user.name,
        punchedLabel: CLOCK_EVENT_LABELS[outcome.last.type],
        punchedTime: outcome.last.time,
      });
    }
    if (outcome.reason === "confirmOut") return reply({ status: "confirmOut", userName: user.name });
    return reply({ status: "error", error: outcome.error });
  }

  const lateMinutes =
    outcome.type === "IN" ? await calcLateMinutes(user.id, date, time, tag.department) : 0;
  return reply({
    status: "punched",
    userName: user.name,
    departmentName: tag.department.name,
    punchedLabel: CLOCK_EVENT_LABELS[outcome.type],
    punchedTime: time,
    lateMinutes,
  });
}
