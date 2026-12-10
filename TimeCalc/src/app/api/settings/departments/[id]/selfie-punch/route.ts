// 部署ごとのGPS＋自撮り打刻のON/OFF設定API（PATCH）
//
// 自撮り打刻は「店舗の半径内にいること」を位置情報で確かめるので、
// 店舗の座標と許容半径が設定されていない部署では有効にできない。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiPermission } from "@/lib/auth/api-guard";
import type { SettingsFormState } from "@/app/(app)/settings/types";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiPermission(request, "manageSettings");
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const formData = await request.formData();
  const selfiePunchEnabled = formData.get("selfiePunchEnabled") === "on";

  const department = await prisma.department.findUnique({ where: { id } });
  if (!department) {
    return NextResponse.json<SettingsFormState>({ error: "部署が見つかりません", success: false });
  }
  if (
    selfiePunchEnabled &&
    (department.latitude == null || department.longitude == null || department.allowedRadiusMeters == null)
  ) {
    return NextResponse.json<SettingsFormState>({
      error: "GPS＋自撮り打刻を使うには、先にこの部署の緯度・経度・許容半径を設定してください",
      success: false,
    });
  }

  try {
    await prisma.department.update({ where: { id }, data: { selfiePunchEnabled } });
  } catch (e) {
    console.error("部署の自撮り打刻設定エラー:", e);
    return NextResponse.json<SettingsFormState>(
      { error: "GPS＋自撮り打刻の設定の保存に失敗しました", success: false },
      { status: 500 },
    );
  }

  return NextResponse.json<SettingsFormState>({ error: null, success: true });
}
