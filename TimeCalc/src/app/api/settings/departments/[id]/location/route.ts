// 部署ごとの「打刻で現在地を使う」ON/OFF設定API（PATCH）
//
// OFFの部署では、普段の打刻（ボタン・QR・スキャン即打刻・QRが読めないとき）で現在地を取得も保存もしない。
// 登録済みの緯度・経度・許容半径は消さないので、ONに戻せば元の範囲チェックに戻る。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiPermission } from "@/lib/auth/api-guard";
import type { SettingsFormState } from "@/app/(app)/settings/types";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiPermission(request, "manageSettings");
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const formData = await request.formData();
  const locationEnabled = formData.get("locationEnabled") === "on";

  try {
    await prisma.department.update({ where: { id }, data: { locationEnabled } });
  } catch (e) {
    console.error("部署の現在地設定エラー:", e);
    return NextResponse.json<SettingsFormState>(
      { error: "現在地の設定の保存に失敗しました", success: false },
      { status: 500 },
    );
  }

  return NextResponse.json<SettingsFormState>({ error: null, success: true });
}
