// 修正申請一覧の取得API（GET、管理者・店長のみ。店長は自部署の申請のみ）
// 旧 corrections/page.tsx（Server Component）が行っていたデータ取得をそのまま移植

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { canEditOthersAttendance } from "@/lib/auth/guard";
import { visibleUsersWhere } from "@/lib/attendance/service";
import type { ReviewRow } from "@/app/(app)/corrections/review-list";
import type {
  CorrectionsPageResponse,
  PendingPunchRow,
  ResolvedRow,
} from "@/app/(app)/corrections/types";
import { NO_QR_PENDING } from "@/lib/attendance/clock-service";
import { formatDateTime, pendingPunchUserWhere } from "./_shared";

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;
  if (!canEditOthersAttendance(viewer)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const [pending, resolved, punches] = await Promise.all([
    prisma.correctionRequest.findMany({
      where: { status: "PENDING", user: visibleUsersWhere(viewer) },
      include: { user: { include: { department: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.correctionRequest.findMany({
      where: { status: { not: "PENDING" }, user: visibleUsersWhere(viewer) },
      include: { user: { include: { department: true } }, reviewedBy: true },
      orderBy: { reviewedAt: "desc" },
      take: 20,
    }),
    prisma.clockEvent.findMany({
      where: { approval: NO_QR_PENDING, user: pendingPunchUserWhere(viewer) },
      include: { user: { include: { department: true } } },
      orderBy: [{ date: "asc" }, { timestamp: "asc" }],
      take: 500,
    }),
  ]);

  const currents =
    pending.length === 0
      ? []
      : await prisma.attendance.findMany({
          where: { OR: pending.map((r) => ({ userId: r.userId, date: r.date })) },
        });
  const currentByKey = new Map(currents.map((a) => [`${a.userId}:${a.date}`, a]));

  const pendingRows: ReviewRow[] = pending.map((r) => {
    const current = currentByKey.get(`${r.userId}:${r.date}`);
    return {
      id: r.id,
      userName: r.user.name,
      employeeCode: r.user.employeeCode,
      departmentName: r.user.department?.name ?? null,
      date: r.date,
      clockIn: r.clockIn,
      clockOut: r.clockOut,
      breakMinutes: r.breakMinutes,
      reason: r.reason,
      createdAt: formatDateTime(r.createdAt),
      current: current
        ? { clockIn: current.clockIn, clockOut: current.clockOut, breakMinutes: current.breakMinutes }
        : null,
    };
  });

  const resolvedRows: ResolvedRow[] = resolved.map((r) => ({
    id: r.id,
    userName: r.user.name,
    date: r.date,
    clockIn: r.clockIn,
    clockOut: r.clockOut,
    breakMinutes: r.breakMinutes,
    status: r.status,
    reviewedByName: r.reviewedBy?.name ?? null,
    reviewedAtLabel: r.reviewedAt ? formatDateTime(r.reviewedAt) : null,
    reviewNote: r.reviewNote,
  }));

  const pendingPunches: PendingPunchRow[] = punches.map((e) => ({
    id: e.id,
    userId: e.userId,
    userName: e.user.name,
    employeeCode: e.user.employeeCode,
    departmentName: e.user.department?.name ?? null,
    date: e.date,
    type: e.type,
    time: e.time,
    distanceMeters: e.distanceMeters === null ? null : Math.round(e.distanceMeters),
    reason: e.reason,
  }));

  const body: CorrectionsPageResponse = { pending: pendingRows, resolved: resolvedRows, pendingPunches };
  return NextResponse.json(body);
}
