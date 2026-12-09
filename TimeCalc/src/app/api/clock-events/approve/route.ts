// QRなし打刻の承認API（POST、管理者・店長のみ。id を複数送るとまとめて承認する）
//
// 承認した打刻は approval="APPROVED" にして勤怠の計算に入れ、その日の勤怠を導出し直す。
// 社員×日ごとに、打刻APIと同じユーザー単位の advisory lock を取ったトランザクションで行う
// （承認と本人の打刻が同時に走っても、導出が古い状態で上書きされないように）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { deriveAndSaveAttendance, NO_QR_APPROVED, NO_QR_PENDING } from "@/lib/attendance/clock-service";
import { lockUserForPunch } from "../../clock/_shared";
import { canReviewPunch, describePunches, findPendingPunches, snapshot } from "../_shared";
import type { PunchReviewState } from "@/app/(app)/corrections/types";

export async function POST(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const formData = await request.formData();
  const ids = [...new Set(formData.getAll("id").map(String).filter(Boolean))].slice(0, 500);
  if (ids.length === 0) {
    return NextResponse.json<PunchReviewState>({ error: "承認する打刻を選んでください", success: false, count: 0 });
  }

  const events = await findPendingPunches(ids);
  if (events.length === 0) {
    return NextResponse.json<PunchReviewState>({ error: "この打刻は処理済みです", success: false, count: 0 });
  }
  if (events.some((e) => !canReviewPunch(viewer, e.user))) {
    return NextResponse.json<PunchReviewState>({
      error: "担当範囲外、またはご自身の打刻が含まれているため承認できません",
      success: false,
      count: 0,
    });
  }

  // 社員×日ごとにまとめて処理する（導出と修正履歴は1日1回）
  const groups = new Map<string, typeof events>();
  for (const e of events) {
    const key = `${e.userId} ${e.date}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }

  let approved = 0;
  try {
    for (const group of groups.values()) {
      const { userId, date } = group[0];
      approved += await prisma.$transaction(
        async (tx) => {
          await lockUserForPunch(tx, userId);
          // PENDING のものだけを APPROVED にする（同時クリックで二重に処理しない）
          const claimed = await tx.clockEvent.updateMany({
            where: { id: { in: group.map((e) => e.id) }, approval: NO_QR_PENDING },
            data: { approval: NO_QR_APPROVED },
          });
          if (claimed.count === 0) return 0;

          const before = await tx.attendance.findUnique({ where: { userId_date: { userId, date } } });
          await deriveAndSaveAttendance(userId, date, tx);
          const after = await tx.attendance.findUnique({ where: { userId_date: { userId, date } } });

          await tx.attendanceLog.create({
            data: {
              userId,
              date,
              actorId: viewer.id,
              action: "PUNCH_APPROVE",
              before: snapshot(before),
              after: snapshot(after),
              note: `QRなし打刻を承認: ${describePunches(group)}`,
            },
          });
          return claimed.count;
        },
        { maxWait: 5_000, timeout: 15_000 },
      );
    }
  } catch (e) {
    console.error("QRなし打刻の承認エラー:", e);
    return NextResponse.json<PunchReviewState>(
      { error: "承認に失敗しました。時間をおいてもう一度お試しください", success: false, count: approved },
      { status: 500 },
    );
  }

  return NextResponse.json<PunchReviewState>({ error: null, success: true, count: approved });
}
