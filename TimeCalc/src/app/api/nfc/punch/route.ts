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
//
// tappedAt つき = 通信できずにスマホに控え、後から送られた読み取り（handleDelayed）。
// 他の人のタップが先に届いてカウンターが追い越されていることがあるので、「前回より大きい」ではなく
// 「そのカウンターがまだ使われていない」（NfcTagRead の一意制約）で使い回しを防ぎ、
// かざした時刻が前後のカウンターの受付時刻と矛盾しないことを確かめる。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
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
  const tappedAtRaw = String(formData.get("tappedAt") ?? "");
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

  if (tappedAtRaw) return handleDelayed({ tag, user, deviceId: device.id, counter, tappedAtRaw });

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
    await prisma.nfcTagRead.create({ data: { tagId: tag.id, counter, readAt: now } });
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
    // 打刻できなかった読み取りは、スマホの控えから後で送り直せるように未使用へ戻す
    if (!continuing) await prisma.nfcTagRead.deleteMany({ where: { tagId: tag.id, counter } }).catch(() => {});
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
    if (outcome.reason === "invalid") return reply({ status: "error", error: outcome.error });
    return reply({ status: "error", error: "打刻できませんでした" });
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

/** 後から送られた読み取りの、かざした時刻として受け付ける範囲 */
const DELAYED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** スマホの時計とサーバーの時計のずれとして許す幅 */
const CLOCK_SKEW_MS = 2 * 60 * 1000;

type TagWithDepartment = Prisma.NfcTagGetPayload<{ include: { department: true } }>;

/**
 * 通信できずにスマホに控えた読み取りを、後から受け付ける。
 * 打刻の時刻は「かざした時刻（スマホの時計）」。勤怠には「後から送信」の印が付く（ClockEvent.delayedSentAt）。
 * 外出中の確認や「もう一度打刻」はできないので、そうなる場合は申請へ案内する。
 */
async function handleDelayed(args: {
  tag: TagWithDepartment;
  user: { id: string; name: string };
  deviceId: string;
  counter: number;
  tappedAtRaw: string;
}) {
  const { tag, user, counter } = args;
  const tappedAt = new Date(args.tappedAtRaw);
  const now = Date.now();
  const failed = (error: string) => reply({ status: "error", error });
  if (Number.isNaN(tappedAt.getTime())) return failed("控えの打刻の時刻が正しくありません");
  if (tappedAt.getTime() > now + CLOCK_SKEW_MS) return failed("控えの打刻の時刻が正しくありません（スマホの時計を確かめてください）");
  if (now - tappedAt.getTime() > DELAYED_MAX_AGE_MS) {
    return failed("24時間以上前の控えは送れません。「QRコードが読めないとき」から申請してください");
  }

  // 前後のカウンターの受付時刻と矛盾しないこと（時計をずらした送信を防ぐ）
  const [prev, next] = await Promise.all([
    prisma.nfcTagRead.findFirst({ where: { tagId: tag.id, counter: { lt: counter } }, orderBy: { counter: "desc" } }),
    prisma.nfcTagRead.findFirst({ where: { tagId: tag.id, counter: { gt: counter } }, orderBy: { counter: "asc" } }),
  ]);
  if (
    (prev && prev.readAt.getTime() > tappedAt.getTime() + CLOCK_SKEW_MS) ||
    (next && next.readAt.getTime() < tappedAt.getTime() - CLOCK_SKEW_MS)
  ) {
    return failed("控えの打刻の時刻が、タグの記録と合いません。「QRコードが読めないとき」から申請してください");
  }

  try {
    await prisma.nfcTagRead.create({ data: { tagId: tag.id, counter, readAt: tappedAt, delayed: true } });
  } catch {
    return failed("この控えはすでに送信済みです");
  }
  await prisma.nfcTag.updateMany({ where: { id: tag.id, lastCounter: { lt: counter } }, data: { lastCounter: counter } });
  await prisma.punchDevice.update({ where: { id: args.deviceId }, data: { lastUsedAt: new Date() } });

  const date = todayString(tappedAt);
  const time = nowTimeString(tappedAt);
  let outcome;
  try {
    outcome = await registerPunch({
      userId: user.id,
      date,
      time,
      departmentId: tag.departmentId,
      choice: { kind: "auto", force: false, confirmed: false },
      via: "NFC",
      tappedAt,
    });
  } catch (err) {
    console.error("NFC打刻（控え）エラー:", err);
    await prisma.nfcTagRead.deleteMany({ where: { tagId: tag.id, counter } }).catch(() => {});
    return reply({ status: "error", error: "打刻に失敗しました" }, 500);
  }

  if (!outcome.ok) {
    switch (outcome.reason) {
      case "recent":
        return reply({
          status: "recent",
          userName: user.name,
          punchedLabel: CLOCK_EVENT_LABELS[outcome.last.type],
          punchedTime: outcome.last.time,
        });
      case "laterExists":
        return failed(`${time} の控えより後に、すでに別の打刻があるため登録しませんでした。必要なら打刻修正を申請してください`);
      case "confirmOut":
        return failed(`${time} の控えは、外出中だったため登録しませんでした。必要なら打刻修正を申請してください`);
      default:
        return failed(outcome.error);
    }
  }
  return reply({
    status: "punched",
    userName: user.name,
    departmentName: tag.department.name,
    punchedLabel: CLOCK_EVENT_LABELS[outcome.type],
    punchedTime: time,
    lateMinutes: 0,
    delayed: true,
  });
}
