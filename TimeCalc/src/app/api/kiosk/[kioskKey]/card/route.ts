// カード打刻：かざしたカードの持ち主を返す（POST json: { code }）
//
// キオスク画面はこの結果を、名前を押したときと同じ流れ（今の状態の確認 → 顔写真 → 打刻）に渡す。
// その店舗で打刻できる人（kioskStaffWhere）のカードだけを受け付ける。
// 知らない番号は回数制限に数える（番号の総当たりを防ぐ）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { clientIp } from "@/lib/auth/login-throttle";
import { findActiveCard, normalizeCardCode } from "@/lib/attendance/punch-card";
import { findKioskStaff, kioskPunchThrottle, resolveKioskDepartment } from "../../_shared";
import type { KioskCardResponse } from "@/app/qr/[kioskKey]/punch/types";

export async function POST(request: Request, { params }: { params: Promise<{ kioskKey: string }> }) {
  const ip = clientIp(request);
  const lockedFor = kioskPunchThrottle.lockedFor(ip);
  if (lockedFor !== null) {
    return NextResponse.json<KioskCardResponse>(
      { staff: null, error: `受け付けを一時停止しています。約${Math.ceil(lockedFor / 60)}分後にお試しください` },
      { status: 429 },
    );
  }

  const { kioskKey } = await params;
  const ctx = await resolveKioskDepartment(kioskKey);
  if (!ctx.ok) return ctx.response;
  const { department } = ctx;

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = normalizeCardCode(String(body?.code ?? ""));
  const card = code ? await findActiveCard(code) : null;
  const user = card ? await findKioskStaff(department, card.userId) : null;
  if (!card || !user) {
    kioskPunchThrottle.recordFailure(ip);
    return NextResponse.json<KioskCardResponse>({
      staff: null,
      error: card ? "このカードの方は、この店舗では打刻できません" : "登録されていないカードです。管理者に登録を頼んでください",
    });
  }

  const userWithDept = await prisma.user.findUnique({
    where: { id: user.id },
    select: { department: { select: { name: true } } },
  });
  return NextResponse.json<KioskCardResponse>({
    staff: {
      id: user.id,
      name: user.name,
      employeeCode: user.employeeCode,
      departmentName: userWithDept?.department?.name ?? null,
      home: user.departmentId === department.id,
    },
    error: null,
  });
}

