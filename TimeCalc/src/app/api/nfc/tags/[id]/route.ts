// NFCタグの削除API（DELETE、設定の変更権限＝管理者のみ）
// はがした・なくしたタグで打刻できないようにする。同じタグは、もう一度かざせば登録し直せる。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiPermission } from "@/lib/auth/api-guard";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiPermission(request, "manageSettings");
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const deleted = await prisma.nfcTag.deleteMany({ where: { id } });
  if (deleted.count === 0) return NextResponse.json({ error: "タグが見つかりません" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
