// QRなし打刻（承認待ち）の承認・却下で共有するロジック
// （route.ts以外はNext.jsのルーティング対象にならないため、ここに集約する）

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { attendanceScope, canEditOthersAttendance, canViewEmployee } from "@/lib/auth/guard";
import type { SessionUser } from "@/lib/auth/session";
import { CLOCK_EVENT_LABELS, type ClockEventType } from "@/lib/attendance/clock";
import { NO_QR_PENDING } from "@/lib/attendance/clock-service";

/** 承認・却下の対象として読み込む打刻（担当範囲の判定に使う所属情報つき） */
export async function findPendingPunches(ids: string[]) {
  return prisma.clockEvent.findMany({
    where: { id: { in: ids }, approval: NO_QR_PENDING },
    include: {
      user: { select: { id: true, departmentId: true, department: { select: { companyId: true } } } },
    },
    orderBy: { timestamp: "asc" },
  });
}

/**
 * 他人の勤怠を直せる人で、かつその社員が担当範囲（店長は自部署・会社権限者は自社）か。
 * 自分のQRなし打刻は、全社を見られる管理者を除き自分では承認・却下できない
 * （店長が自分の打刻を自分で通せると、QR必須にしている意味がなくなるため）。
 */
export function canReviewPunch(
  viewer: SessionUser,
  user: { id: string; departmentId: string | null; department: { companyId: string | null } | null },
): boolean {
  if (viewer.id === user.id && attendanceScope(viewer) !== "all") return false;
  return (
    canEditOthersAttendance(viewer) &&
    canViewEmployee(viewer, {
      id: user.id,
      departmentId: user.departmentId,
      companyId: user.department?.companyId ?? null,
    })
  );
}

/** 修正履歴に残す打刻の説明（例: "出勤 09:02・退勤 18:10"） */
export function describePunches(events: { type: string; time: string }[]): string {
  return events
    .map((e) => `${CLOCK_EVENT_LABELS[e.type as ClockEventType] ?? e.type} ${e.time}`)
    .join("・");
}

/** 修正履歴（AttendanceLog）用の勤怠スナップショット */
export function snapshot(
  a: { clockIn: string | null; clockOut: string | null; breakMinutes: number } | null,
): string | null {
  return a ? JSON.stringify({ clockIn: a.clockIn, clockOut: a.clockOut, breakMinutes: a.breakMinutes }) : null;
}

export type Tx = Prisma.TransactionClient;
