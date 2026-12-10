// 打刻用端末の登録API（POST、ログイン必須）
//
// NFCタグの画面（/t）で初回だけログインしたあとに呼ぶ。端末キーを発行して返し、
// 本人の以前の端末はすべて無効にする（有効な端末は1人1台。機種変更・別のブラウザで登録し直した場合も同じ）。
// 端末キーは応答でだけ返し、DB にはハッシュを保存する。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { todayString } from "@/lib/utils/time";
import { deviceLabelFromUserAgent, newDeviceKey } from "@/lib/nfc/device";
import type { NfcDeviceResponse } from "@/app/t/types";

export async function POST(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const label = deviceLabelFromUserAgent(request.headers.get("user-agent") ?? "");
  const { key, hash } = newDeviceKey();

  try {
    await prisma.$transaction(async (tx) => {
      const revoked = await tx.punchDevice.updateMany({
        where: { userId: viewer.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.punchDevice.create({ data: { userId: viewer.id, tokenHash: hash, label } });
      await tx.attendanceLog.create({
        data: {
          userId: viewer.id,
          date: todayString(),
          actorId: viewer.id,
          action: "DEVICE_REGISTER",
          note:
            revoked.count > 0
              ? `NFC打刻用の端末を登録（${label}）。以前の端末は使えなくなりました`
              : `NFC打刻用の端末を登録（${label}）`,
        },
      });
    });
  } catch (e) {
    console.error("打刻用端末の登録エラー:", e);
    return NextResponse.json<NfcDeviceResponse>({ ok: false, error: "端末の登録に失敗しました" }, { status: 500 });
  }

  return NextResponse.json<NfcDeviceResponse>({ ok: true, deviceKey: key, userName: viewer.name });
}
