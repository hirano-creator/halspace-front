// 打刻カードの登録（POST json: { code }）と解除（DELETE）。他人の勤怠を直せる人のみ・担当範囲の社員だけ
//
// 有効なカードは1人1枚。登録し直すと前のカードは無効になる。
// 別の人に登録済みのカードは登録できない（先にその人のカードを解除する）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { canEditOthersAttendance, canViewEmployee } from "@/lib/auth/guard";
import { findActiveCard, normalizeCardCode } from "@/lib/attendance/punch-card";
import { todayString } from "@/lib/utils/time";

async function authorize(request: Request, id: string) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return { ok: false as const, response: auth.response };
  const viewer = auth.user;
  const user = await prisma.user.findUnique({ where: { id }, include: { department: true } });
  if (!user) {
    return { ok: false as const, response: NextResponse.json({ error: "社員が見つかりません" }, { status: 404 }) };
  }
  const target = { id: user.id, departmentId: user.departmentId, companyId: user.department?.companyId ?? null };
  if (!canEditOthersAttendance(viewer) || !canViewEmployee(viewer, target)) {
    return { ok: false as const, response: NextResponse.json({ error: "権限がありません" }, { status: 403 }) };
  }
  return { ok: true as const, viewer, user };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await authorize(request, id);
  if (!ctx.ok) return ctx.response;

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = normalizeCardCode(String(body?.code ?? ""));
  if (!code) {
    return NextResponse.json({ error: "カードの番号を読み取れませんでした。もう一度かざしてください" }, { status: 400 });
  }

  const existing = await findActiveCard(code);
  if (existing && existing.userId !== id) {
    return NextResponse.json(
      { error: `このカードは ${existing.user.name} さんに登録されています。先にそちらを解除してください` },
      { status: 409 },
    );
  }
  if (existing) return NextResponse.json({ ok: true });

  const now = new Date();
  await prisma.$transaction([
    prisma.punchCard.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } }),
    prisma.punchCard.create({ data: { userId: id, code } }),
    prisma.attendanceLog.create({
      data: {
        userId: id,
        date: todayString(),
        actorId: ctx.viewer.id,
        action: "CARD_REGISTER",
        note: `打刻カードを登録（番号の末尾 ${code.slice(-4)}）`,
      },
    }),
  ]);
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await authorize(request, id);
  if (!ctx.ok) return ctx.response;

  const revoked = await prisma.punchCard.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (revoked.count === 0) {
    return NextResponse.json({ error: "登録されているカードがありません" }, { status: 404 });
  }
  await prisma.attendanceLog.create({
    data: { userId: id, date: todayString(), actorId: ctx.viewer.id, action: "CARD_REVOKE", note: "打刻カードを解除" },
  });
  return NextResponse.json({ ok: true });
}
