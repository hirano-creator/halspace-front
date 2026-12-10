// 打刻用端末の解除API（DELETE、他人の勤怠を直せる人のみ。担当範囲の社員の端末だけ）
// 紛失・機種変更・退職時に、その端末からNFC打刻できないようにする。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { canEditOthersAttendance, canViewEmployee } from "@/lib/auth/guard";
import { todayString } from "@/lib/utils/time";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;
  const { id } = await params;

  const device = await prisma.punchDevice.findUnique({
    where: { id },
    include: { user: { include: { department: true } } },
  });
  if (!device || device.revokedAt) {
    return NextResponse.json({ error: "端末が見つかりません（解除済みの可能性があります）" }, { status: 404 });
  }
  const target = {
    id: device.user.id,
    departmentId: device.user.departmentId,
    companyId: device.user.department?.companyId ?? null,
  };
  if (!canEditOthersAttendance(viewer) || !canViewEmployee(viewer, target)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  await prisma.$transaction([
    prisma.punchDevice.update({ where: { id }, data: { revokedAt: new Date() } }),
    prisma.attendanceLog.create({
      data: {
        userId: device.userId,
        date: todayString(),
        actorId: viewer.id,
        action: "DEVICE_REVOKE",
        note: `NFC打刻用の端末を解除（${device.label}）`,
      },
    }),
  ]);
  return NextResponse.json({ ok: true });
}
