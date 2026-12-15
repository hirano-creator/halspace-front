// 打刻画面の初期状態取得API（GET）
// 旧 clock/page.tsx（Server Component）が行っていたデータ取得・判定をそのまま移植

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiUser } from "@/lib/auth/api-guard";
import { resolveFeatures } from "@/lib/auth/features";
import {
  findUnclosedDate,
  getClockStatus,
  getTimelineWithCorrections,
} from "@/lib/attendance/clock-service";
import { usesLocation } from "@/lib/geo";
import { todayString } from "@/lib/utils/time";
import { dailyQrToken, toQrKind } from "@/lib/qr";
import { isPhotoStorageReady } from "@/lib/storage/photo-storage";
import type { ClockStatusResponse } from "@/app/(app)/clock/types";

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const url = new URL(request.url);
  const deptParam = url.searchParams.get("dept");
  const tokenParam = url.searchParams.get("token");
  const kindParam = url.searchParams.get("kind");

  const requestedDeptId = deptParam?.trim() || null;
  const departmentId = requestedDeptId ?? viewer.departmentId;
  const qrKind = toQrKind(kindParam);

  const [status, events, department, me, unclosedDate] = await Promise.all([
    getClockStatus(viewer.id),
    getTimelineWithCorrections(viewer.id, todayString()),
    departmentId ? prisma.department.findUnique({ where: { id: departmentId } }) : null,
    prisma.user.findUnique({ where: { id: viewer.id } }),
    findUnclosedDate(viewer.id),
  ]);
  const features = resolveFeatures(me?.featureOverrides);

  // 自由打刻の設定で、かつQR経由（?dept=）でアクセスしていない場合は、
  // 所属部署の日替わりQR設定があっても個人設定（自由打刻）を優先し、トークン検証を行わない
  const bypassDailyQrCheck = features.clockMode === "free" && !requestedDeptId;

  // 日替わりQRが有効な部署は、当日分のトークンと一致しない限り打刻させない
  // ※トークン自体が無い（QRを読まずに画面を開いた）場合はneedsGuidanceの案内に任せ、
  //   ここでは「トークンはあるが本日分ではない」場合のみエラーにする
  const qrTokenError =
    !bypassDailyQrCheck &&
    department?.dailyQrEnabled &&
    tokenParam &&
    tokenParam !== dailyQrToken(department.id, todayString())
      ? "このQRコードは本日分ではありません。店舗に表示されている最新のQRコードを読み取ってください"
      : null;

  // QR経由必須の設定（qrTap/qrScan）は、店舗QR（dept+kindが揃ったURL）からのアクセスのみ許可する
  // 日替わりQRが有効な部署は、free設定のスタッフでもトークンが無ければ同様に案内する
  const needsGuidance =
    (features.clockMode !== "free" && (!qrKind || !requestedDeptId)) ||
    (!bypassDailyQrCheck && !!department?.dailyQrEnabled && !tokenParam);

  // QRが読めないときの打刻は、QRで開いた店舗ではなく所属部署への打刻になる（/api/clock/punch と同じ）
  const homeDepartmentId = me?.departmentId ?? null;
  const homeDepartment =
    homeDepartmentId === (department?.id ?? null)
      ? department
      : homeDepartmentId
        ? await prisma.department.findUnique({ where: { id: homeDepartmentId } })
        : null;
  const locationUser = { gpsCheckEnabled: me?.gpsCheckEnabled ?? true };

  const body: ClockStatusResponse = {
    viewer: { id: viewer.id, name: viewer.name },
    department: department ? { id: department.id, name: department.name } : null,
    status: {
      phase: status.phase,
      canClockIn: status.canClockIn,
      canClockOut: status.canClockOut,
      canOutStart: status.canOutStart,
      canOutEnd: status.canOutEnd,
    },
    unclosedDate,
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      time: e.time,
      reason: e.reason,
      corrected: e.corrected,
      cancelled: e.cancelled,
      approval: e.approval,
    })),
    qrKind,
    requestedDeptId,
    qrTokenError,
    needsGuidance,
    clockMode: features.clockMode,
    useLocation: usesLocation(locationUser, department),
    noQrUseLocation: usesLocation(locationUser, homeDepartment),
    selfiePunchAvailable: await isSelfiePunchAvailable(me?.departmentId ?? null, features.clockMode),
  };

  return NextResponse.json(body);
}

/** GPS＋自撮り打刻を出すか（判定は /api/clock/selfie-punch と同じ条件） */
async function isSelfiePunchAvailable(homeDepartmentId: string | null, clockMode: string): Promise<boolean> {
  if (clockMode === "free" || !homeDepartmentId || !isPhotoStorageReady()) return false;
  const d = await prisma.department.findUnique({ where: { id: homeDepartmentId } });
  return Boolean(
    d?.selfiePunchEnabled && d.latitude != null && d.longitude != null && d.allowedRadiusMeters != null,
  );
}
