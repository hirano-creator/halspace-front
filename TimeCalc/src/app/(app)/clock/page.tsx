"use client";

// 打刻画面（PC/スマホ共通、QRコード経由の ?dept=&token= クエリにも対応）
// タイムレコーダーの体験を再現する: リアルタイム時計を見ながらワンタップで打刻する。

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRequireAuth } from "@/lib/auth/client";
import { apiFetchJson } from "@/lib/auth/api-fetch";
import type { ClockPhase } from "@/lib/attendance/clock";
import { Card, buttonSecondaryClass } from "@/components/ui";
import { ClockButtons } from "./clock-buttons";
import { AutoPunch } from "./auto-punch";
import { RealtimeClock } from "@/components/realtime-clock";
import { Timeline } from "./timeline";
import { SelfiePunch } from "./selfie-punch";
import { NfcQueueNotice } from "./nfc-queue-notice";
import type { ClockStatusResponse } from "./types";

/** フェーズごとの状態表示（ラベルと色） */
function phaseBadge(phase: ClockPhase, hasEventsToday: boolean) {
  switch (phase) {
    case "working":
      return { label: "出勤中", className: "bg-emerald-100 text-emerald-700" };
    case "outing":
      return { label: "外出中", className: "bg-amber-100 text-amber-700" };
    case "offWork":
      return hasEventsToday
        ? { label: "退勤済み", className: "bg-violet-100 text-violet-700" }
        : { label: "未出勤", className: "bg-gray-100 text-gray-600" };
    default:
      return { label: "未出勤", className: "bg-gray-100 text-gray-600" };
  }
}

/** "YYYY-MM-DD" を "7/30(水)" 形式にする（打刻忘れの案内用） */
function formatUnclosedDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const weekday = ["日", "月", "火", "水", "木", "金", "土"][new Date(y, m - 1, d).getDay()];
  return `${m}/${d}(${weekday})`;
}

/**
 * QRが読めないとき（停電・店舗PCの停止など）の打刻。
 * 押した時刻で記録し、管理者・店長の承認後に勤怠へ反映される。普段は閉じておく。
 */
function NoQrPunch({
  status,
  useLocation,
  onPunched,
}: {
  status: ClockStatusResponse["status"];
  useLocation: boolean;
  onPunched: () => void;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full text-center text-xs text-muted underline underline-offset-2 hover:text-foreground"
      >
        QRコードが読めないとき（停電・店舗の画面が消えている など）
      </button>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3">
      <div className="text-sm text-amber-900">
        <p className="font-semibold">QRなしで打刻する</p>
        <p className="mt-1 text-xs leading-relaxed">
          押した時刻で記録し、<span className="font-semibold">管理者・店長の承認後</span>
          に勤怠へ反映されます。QRコードが読めるときは、いつもどおりQRで打刻してください。
        </p>
      </div>
      <ClockButtons
        departmentId={null}
        token={null}
        mode="full"
        noQr
        useLocation={useLocation}
        canClockIn={status.canClockIn}
        canClockOut={status.canClockOut}
        canOutStart={status.canOutStart}
        canOutEnd={status.canOutEnd}
        onPunched={onPunched}
      />
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="w-full text-center text-xs text-muted hover:underline"
      >
        閉じる
      </button>
    </div>
  );
}

export default function ClockPage() {
  const { status: authStatus } = useRequireAuth();
  const searchParams = useSearchParams();
  const dept = searchParams.get("dept") ?? "";
  const token = searchParams.get("token") ?? "";
  const kind = searchParams.get("kind") ?? "";

  const [data, setData] = useState<ClockStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const refetch = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const qs = new URLSearchParams();
    if (dept) qs.set("dept", dept);
    if (token) qs.set("token", token);
    if (kind) qs.set("kind", kind);

    let cancelled = false;
    apiFetchJson<ClockStatusResponse>(`/api/clock/status?${qs.toString()}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [authStatus, dept, token, kind, refreshKey]);

  // 別画面で勤怠が修正されている可能性があるため、タブに戻ったタイミングで取り直す
  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") refetch();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [authStatus, refetch]);

  if (authStatus === "unauthenticated") return null;
  if (authStatus === "loading" || !data) {
    return <p className="py-8 text-center text-sm text-muted">読み込み中...</p>;
  }
  if (error) {
    return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>;
  }

  const badge = phaseBadge(data.status.phase, data.events.length > 0);

  return (
    <div className="mx-auto max-w-md">
      <NfcQueueNotice onSent={refetch} />
      <Card className="space-y-6">
        <RealtimeClock />

        <div className="flex items-center justify-center gap-3">
          <p className="text-sm font-medium">{data.viewer.name}さん</p>
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold ${badge.className}`}
          >
            {badge.label}
          </span>
        </div>
        {data.department && (
          <p className="-mt-4 text-center text-xs text-muted">{data.department.name}</p>
        )}

        {/* 打刻忘れの日があっても当日は通常どおり出勤から打刻できる。
            後から修正できるよう、押し忘れた日をここで知らせる */}
        {data.unclosedDate && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <p className="font-medium">
              {formatUnclosedDate(data.unclosedDate)}の退勤打刻がありません
            </p>
            <p className="mt-0.5 text-xs">
              本日はそのまま出勤から打刻できます。押し忘れた日は
              <Link href="/my" className="mx-1 underline">
                マイページ
              </Link>
              から修正してください
            </p>
          </div>
        )}

        {data.qrTokenError ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{data.qrTokenError}</p>
        ) : data.needsGuidance ? (
          <div className="space-y-3">
            <p className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-muted">
              店舗の「出勤・退勤」または「外出・戻り」QRコードを読み取ってください
            </p>
            <Link href="/clock/scan" className={`${buttonSecondaryClass} w-full`}>
              📷 QRコードを読み取る
            </Link>
          </div>
        ) : data.clockMode === "qrScan" && data.qrKind === "attend" ? (
          <AutoPunch
            departmentId={data.requestedDeptId as string}
            token={token || null}
            useLocation={data.useLocation}
            onPunched={refetch}
          />
        ) : (
          <ClockButtons
            departmentId={data.requestedDeptId}
            token={token || null}
            kind={data.qrKind}
            mode={data.qrKind ?? "full"}
            useLocation={data.useLocation}
            canClockIn={data.status.canClockIn}
            canClockOut={data.status.canClockOut}
            canOutStart={data.status.canOutStart}
            canOutEnd={data.status.canOutEnd}
            onPunched={refetch}
          />
        )}

        {data.clockMode !== "free" && !data.needsGuidance && (
          <Link href="/clock/scan" className={`${buttonSecondaryClass} w-full`}>
            📷 QRコードを読み取る
          </Link>
        )}

        {/* QR必須の設定のスタッフが、QRを読めずに打刻画面を開いたときの逃げ道。
            確かめられる順に「自撮り（位置＋顔写真ですぐ反映）」→「承認待ち」を出す */}
        {data.clockMode !== "free" && (data.needsGuidance || data.qrTokenError) && (
          <>
            {data.selfiePunchAvailable && <SelfiePunch status={data.status} onPunched={refetch} />}
            <NoQrPunch status={data.status} useLocation={data.noQrUseLocation} onPunched={refetch} />
          </>
        )}
      </Card>

      <Card className="mt-6">
        <h2 className="mb-3 text-sm font-semibold text-muted">本日の打刻</h2>
        <Timeline events={data.events} />
      </Card>
    </div>
  );
}
