// QRなし打刻の却下API（POST、管理者・店長のみ）
//
// 却下した打刻は削除し、修正履歴（AttendanceLog）に内容と理由を残す。
// 承認待ちの打刻は勤怠の計算に入っていないため、勤怠そのものは変わらない。

import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/api-guard";
import { prisma } from "@/lib/db";
import { NO_QR_PENDING } from "@/lib/attendance/clock-service";
import { lockUserForPunch } from "../../../clock/_shared";
import { canReviewPunch, describePunches, findPendingPunches } from "../../_shared";
import type { PunchReviewState } from "@/app/(app)/corrections/types";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;
  const { id } = await params;

  const formData = await request.formData();
  const reviewNote = String(formData.get("reviewNote") ?? "").trim().slice(0, 500) || null;

  const [event] = await findPendingPunches([id]);
  if (!event) {
    return NextResponse.json<PunchReviewState>({ error: "この打刻は処理済みです", success: false, count: 0 });
  }
  if (!canReviewPunch(viewer, event.user)) {
    return NextResponse.json<PunchReviewState>({
      error: "担当範囲外、またはご自身の打刻のため却下できません",
      success: false,
      count: 0,
    });
  }

  try {
    const removed = await prisma.$transaction(
      async (tx) => {
        await lockUserForPunch(tx, event.userId);
        const deleted = await tx.clockEvent.deleteMany({ where: { id, approval: NO_QR_PENDING } });
        if (deleted.count === 0) return 0;
        await tx.attendanceLog.create({
          data: {
            userId: event.userId,
            date: event.date,
            actorId: viewer.id,
            action: "PUNCH_REJECT",
            before: null,
            after: null,
            note: `QRなし打刻を却下: ${describePunches([event])}${reviewNote ? `（理由: ${reviewNote}）` : ""}`,
          },
        });
        return deleted.count;
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
    if (removed === 0) {
      return NextResponse.json<PunchReviewState>({ error: "この打刻は処理済みです", success: false, count: 0 });
    }
  } catch (e) {
    console.error("QRなし打刻の却下エラー:", e);
    return NextResponse.json<PunchReviewState>({ error: "却下に失敗しました", success: false, count: 0 }, { status: 500 });
  }

  return NextResponse.json<PunchReviewState>({ error: null, success: true, count: 1 });
}
