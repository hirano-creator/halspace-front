// サイドバー・ドロワーのナビゲーション用データ取得API（GET）
// 旧 (app)/layout.tsx（Server Component）が行っていた roleLabels・未処理修正申請件数の取得を移植

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { can } from "@/lib/auth/roles";
import { getCompanyIdForDepartment, getRoleLabels } from "@/lib/settings";
import { visibleUsersWhere } from "@/lib/attendance/service";
import { pendingPunchUserWhere } from "@/app/api/corrections/_shared";
import { NO_QR_PENDING } from "@/lib/attendance/clock-service";
import type { NavResponse } from "@/app/(app)/types";

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const user = auth.user;

  const companyId = await getCompanyIdForDepartment(user.departmentId);
  const canReview = can(user.role, "editAttendance");
  const [roleLabels, pendingCorrections, pendingPunches] = await Promise.all([
    getRoleLabels(companyId),
    canReview
      ? prisma.correctionRequest.count({ where: { status: "PENDING", user: visibleUsersWhere(user) } })
      : Promise.resolve(0),
    // 承認待ちのQRなし打刻も「修正申請」の件数に含める
    canReview
      ? prisma.clockEvent.count({ where: { approval: NO_QR_PENDING, user: pendingPunchUserWhere(user) } })
      : Promise.resolve(0),
  ]);

  const body: NavResponse = { roleLabels, pendingCorrections: pendingCorrections + pendingPunches };
  return NextResponse.json(body);
}
