// NFCタグの登録API（POST form: e, c, deviceKey, departmentId, label）
//
// 管理者が、自分の打刻用端末で未登録のタグにかざしたときに /t の画面から呼ぶ。
// 実物のタグをかざした読み取り（SUN）でしか登録できないので、UID の打ち間違いや、
// 手元にないタグの登録は起きない。登録時の読み取りカウンターを保存し、以降はそれより新しい読み取りだけ受け付ける。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sunKeysFromEnv, verifySun } from "@/lib/nfc/sun";
import { canManageTags, findPunchDevice } from "@/lib/nfc/device";
import type { NfcTagRegisterResponse } from "@/app/t/types";

const fail = (error: string, status = 200) =>
  NextResponse.json<NfcTagRegisterResponse>({ ok: false, error }, { status });

export async function POST(request: Request) {
  const keys = sunKeysFromEnv();
  if (!keys) return fail("NFCタグでの打刻は準備中です", 503);

  const formData = await request.formData();
  const device = await findPunchDevice(String(formData.get("deviceKey") ?? ""));
  if (!device) return fail("この端末は打刻用に登録されていません", 401);
  if (!canManageTags(device.user)) return fail("タグを登録できるのは管理者だけです", 403);

  const sun = verifySun(String(formData.get("e") ?? ""), String(formData.get("c") ?? ""), keys.metaKey, keys.fileKey);
  if (!sun.ok) return fail(sun.error);

  const label = String(formData.get("label") ?? "").trim().slice(0, 50);
  if (!label) return fail("貼る場所（例: 正面入口）を入力してください");
  const department = await prisma.department.findUnique({
    where: { id: String(formData.get("departmentId") ?? "") },
  });
  if (!department) return fail("部署を選んでください");

  try {
    await prisma.nfcTag.create({
      data: {
        uid: sun.reading.uid,
        departmentId: department.id,
        label,
        lastCounter: sun.reading.counter,
        lastDeviceId: device.id,
        lastUsedAt: new Date(),
      },
    });
  } catch (e) {
    // uid の一意制約: 同じタグを2回登録しようとした
    if ((e as { code?: string }).code === "P2002") return fail("このタグはすでに登録されています");
    console.error("NFCタグの登録エラー:", e);
    return fail("タグの登録に失敗しました", 500);
  }

  return NextResponse.json<NfcTagRegisterResponse>({ ok: true, label, departmentName: department.name });
}
