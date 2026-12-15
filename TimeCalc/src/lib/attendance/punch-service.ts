// 打刻の登録を1か所にまとめたサービス層
//
// QR（ボタン）・スキャン即打刻・スマホ忘れ打刻（キオスク）・自撮り打刻・NFCタグ打刻は、
// どれも「ユーザー単位の advisory lock → 現在の状態を確認 → 打刻を登録 → 1日分の勤怠を導出」を
// 1つのトランザクションで行う。経路ごとの違い（どの種別を打つか・記録する付帯情報）だけを引数で受ける。

import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { ClockEventType } from "./clock";
import {
  deriveAndSaveAttendance,
  getClockStatus,
  validatePunch,
  type ClockStatus,
} from "./clock-service";
import { MAX_PHOTO_BYTES, isJpeg, photoKeyFor, putPhoto } from "@/lib/storage/photo-storage";

/** 直近の打刻からこの時間内は自動打刻を実行しない（リロード・連続タップによる誤打刻防止） */
export const AUTO_PUNCH_GUARD_MS = 2 * 60 * 1000;

/** 打刻の経路（ClockEvent.via） */
export type PunchVia = "SELF" | "KIOSK" | "SELFIE" | "NFC" | "CARD";

/** どの種別を打つか: 指定（ボタン） / 自動判定（スキャン即打刻・NFC） */
export type PunchChoice =
  | { kind: "fixed"; type: ClockEventType }
  | {
      kind: "auto";
      /** 直近の打刻から間もなくても打刻する（「もう一度打刻する」を押したとき） */
      force: boolean;
      /** 外出中に退勤してよいと確認済み */
      confirmed: boolean;
    };

export interface PunchInput {
  userId: string;
  date: string;
  time: string;
  departmentId: string | null;
  choice: PunchChoice;
  via?: PunchVia;
  reason?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  distanceMeters?: number | null;
  /** QRなし打刻の承認状態（null=通常の打刻） */
  approval?: string | null;
  /**
   * 通信できずにスマホに控え、後から送られた打刻（NFC）のとき: かざした瞬間。
   * 打刻の timestamp をこの時刻にし、delayedSentAt に受付日時を残す。
   * この時刻以降にすでに別の打刻があるときは、順番が崩れるので登録しない。
   */
  tappedAt?: Date | null;
}

export type PunchOutcome =
  | { ok: true; eventId: string; type: ClockEventType }
  /** 今の状態では打てない（例: 出勤中に出勤） */
  | { ok: false; reason: "invalid"; error: string }
  /** 自動判定: 直近に打刻したばかりなので打たなかった */
  | { ok: false; reason: "recent"; last: NonNullable<ClockStatus["lastEvent"]> }
  /** 自動判定: 外出中なので、退勤してよいか本人の確認が要る */
  | { ok: false; reason: "confirmOut" }
  /** 後から送られた打刻: その時刻より後にすでに別の打刻がある */
  | { ok: false; reason: "laterExists" };

/**
 * 自動判定（スキャン即打刻・NFC）で打つ種別を決める。
 * 勤務外→出勤、出勤中→退勤、外出中→確認（退勤の意図か戻り忘れかを機械的に決められないため）。
 * 打刻忘れで日付が変わった場合も当日は「勤務外」から始まるため（getClockStatus 参照）、
 * 前日の未退勤を引きずって初回が退勤になることはない。
 */
export function decideAutoPunch(
  status: Pick<ClockStatus, "phase" | "lastEvent">,
  opts: { force: boolean; confirmed: boolean },
  now: number = Date.now(),
):
  | { type: ClockEventType }
  | { recent: NonNullable<ClockStatus["lastEvent"]> }
  | { confirmOut: true } {
  const last = status.lastEvent;
  if (last && !opts.force && now - last.timestamp.getTime() < AUTO_PUNCH_GUARD_MS) {
    return { recent: last };
  }
  switch (status.phase) {
    case "beforeWork":
    case "offWork":
      return { type: "IN" };
    case "working":
      return { type: "OUT" };
    default:
      return opts.confirmed ? { type: "OUT" } : { confirmOut: true };
  }
}

/** 打刻を1件登録して勤怠を導出する（経路共通） */
export async function registerPunch(input: PunchInput): Promise<PunchOutcome> {
  return prisma.$transaction<PunchOutcome>(
    async (tx) => {
      await lockUserForPunch(tx, input.userId);
      const status = await getClockStatus(input.userId, input.date, tx);
      const tappedAt = input.tappedAt ?? null;
      if (tappedAt && status.lastEvent && status.lastEvent.timestamp.getTime() >= tappedAt.getTime()) {
        return { ok: false, reason: "laterExists" };
      }

      let type: ClockEventType;
      if (input.choice.kind === "fixed") {
        const error = validatePunch(status, input.choice.type);
        if (error) return { ok: false, reason: "invalid", error };
        type = input.choice.type;
      } else {
        const decided = decideAutoPunch(status, input.choice, tappedAt?.getTime());
        if ("recent" in decided) return { ok: false, reason: "recent", last: decided.recent };
        if ("confirmOut" in decided) return { ok: false, reason: "confirmOut" };
        type = decided.type;
      }

      const created = await tx.clockEvent.create({
        data: {
          userId: input.userId,
          type,
          reason: input.reason ?? null,
          date: input.date,
          time: input.time,
          latitude: input.latitude ?? null,
          longitude: input.longitude ?? null,
          distanceMeters: input.distanceMeters ?? null,
          departmentId: input.departmentId,
          via: input.via ?? "SELF",
          approval: input.approval ?? null,
          ...(tappedAt ? { timestamp: tappedAt, delayedSentAt: new Date() } : {}),
        },
      });
      await deriveAndSaveAttendance(input.userId, input.date, tx);
      return { ok: true, eventId: created.id, type };
    },
    { maxWait: 5_000, timeout: 15_000 },
  );
}

/**
 * 同じユーザーの打刻処理をトランザクション内で直列化する（PostgreSQL の advisory lock）。
 * 同じキーで待っている別のトランザクションは、先行側がコミット/ロールバックするまで進めない。
 * ロックはトランザクション終了で自動的に外れる。行ロックと違い対象行が無くても（初回の打刻でも）効く。
 */
export async function lockUserForPunch(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  // pg_advisory_xact_lock は void を返し $queryRaw では読み取れない（P2010）ので $executeRaw で実行する
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
}

/**
 * フォームの写真（顔写真）を検証して取り出す。キオスク・自撮り打刻で共通。
 * 長辺480pxのJPEGに縮小して送られる前提（通常は数十KB）。
 */
export async function readPunchPhoto(
  photo: FormDataEntryValue | null,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  if (!(photo instanceof Blob) || photo.size === 0) {
    return { ok: false, error: "写真を撮影してから打刻してください" };
  }
  if (photo.size > MAX_PHOTO_BYTES) return { ok: false, error: "写真のサイズが大きすぎます" };
  const bytes = new Uint8Array(await photo.arrayBuffer());
  if (!isJpeg(bytes)) return { ok: false, error: "写真の形式が正しくありません" };
  return { ok: true, bytes };
}

/**
 * 打刻に写真を添付する（打刻のコミット後に呼ぶ）。
 * 保存に失敗しても打刻は成立させ、false を返す（photoKey=null のまま「写真なし」と表示される）。
 */
export async function attachPunchPhoto(eventId: string, date: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const key = photoKeyFor(eventId, date);
    await putPhoto(key, bytes);
    await prisma.clockEvent.update({ where: { id: eventId }, data: { photoKey: key } });
    return true;
  } catch (e) {
    console.error("打刻写真の保存エラー:", e);
    return false;
  }
}
