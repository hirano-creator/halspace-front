// NFC打刻の「打刻用端末」と、タグまわりの共通判定
//
// NFCタグのURLはブラウザの新しいタブで開くので、sessionStorage のログイン（12時間）は使えない。
// 初回だけログインして発行する長期キー（端末キー）を端末の localStorage に置き、それで本人を確かめる。
// DB には sha256 だけを保存する。端末キーで行えるのはNFC打刻とタグ登録だけ。

import { createHash, randomBytes } from "node:crypto";
import type { Department } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { can, toRole } from "@/lib/auth/roles";

const DEVICE_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

/** 新しい端末キー（32バイト・base64url 43文字）とそのハッシュを作る */
export function newDeviceKey(): { key: string; hash: string } {
  const key = randomBytes(32).toString("base64url");
  return { key, hash: hashDeviceKey(key) };
}

export function hashDeviceKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** 端末キーから、有効な端末と在籍中の本人を引く（無効・解除済み・退職者なら null） */
export async function findPunchDevice(key: string) {
  if (!DEVICE_KEY_RE.test(key)) return null;
  const device = await prisma.punchDevice.findUnique({
    where: { tokenHash: hashDeviceKey(key) },
    include: { user: { include: { department: true } } },
  });
  if (!device || device.revokedAt || !device.user.isActive) return null;
  return device;
}

/** タグを登録・削除できる人か（設定の変更権限＝管理者） */
export function canManageTags(user: { role: string }): boolean {
  return can(toRole(user.role), "manageSettings");
}

/**
 * このタグ（店舗）で打刻してよいか。QR打刻（resolveClockDepartment）と同じ考え方で、
 * 所属部署のタグか、所属部署と同じ会社の部署のタグに限る。所属部署が無い人は会社で縛れないので許可する。
 */
export function canPunchAtDepartment(home: Department | null, target: Department): boolean {
  if (!home || home.id === target.id) return true;
  return home.companyId != null && target.companyId != null && home.companyId === target.companyId;
}

/** User-Agent から端末の種類を大まかに決める（管理画面での表示用） */
export function deviceLabelFromUserAgent(ua: string): string {
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Macintosh/i.test(ua)) return "Mac";
  return "その他の端末";
}
