"use client";

// 社員詳細（締め期間の日別勤務・残業・金額の一覧と月度合計）

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { useRequireAuth } from "@/lib/auth/client";
import { apiFetch, apiFetchJson } from "@/lib/auth/api-fetch";
import { formatYen } from "@/lib/attendance/calculator";
import { Badge, Card, TableCard } from "@/components/ui";
import { MonthPicker } from "@/components/month-picker";
import {
  MetaItem,
  SheetHeader,
  SummaryStrip,
  monthSummaryItems,
} from "@/components/attendance-sheet-header";
import { AttendanceEditor } from "./attendance-editor";
import { PrintButton } from "./print-button";
import { PunchCardCard } from "./punch-card-card";
import type { EmployeeDetailResponse } from "./types";

/** 修正履歴の変更内容を「前 → 後」で表示する */
function formatLogChange(before: string | null, after: string | null): string {
  const fmt = (json: string | null): string => {
    if (!json) return "なし";
    try {
      const v = JSON.parse(json) as { clockIn?: string; clockOut?: string; breakMinutes?: number };
      return `${v.clockIn ?? "?"}〜${v.clockOut ?? "?"}・休憩${v.breakMinutes ?? 0}分`;
    } catch {
      return "?";
    }
  };
  // QRなし打刻の却下など、勤怠そのものは変わらない記録
  if (!before && !after) return "";
  return `${fmt(before)} → ${fmt(after)}`;
}

/** 修正履歴の種類ごとの表示 */
const LOG_ACTIONS: Record<string, { label: string; tone: "gray" | "green" | "red" }> = {
  EDIT: { label: "修正", tone: "gray" },
  DELETE: { label: "削除", tone: "red" },
  APPROVE: { label: "申請承認", tone: "green" },
  REJECT: { label: "申請却下", tone: "red" },
  PUNCH_APPROVE: { label: "QRなし打刻承認", tone: "green" },
  PUNCH_REJECT: { label: "QRなし打刻却下", tone: "red" },
  DEVICE_REGISTER: { label: "打刻用端末の登録", tone: "gray" },
  DEVICE_REVOKE: { label: "打刻用端末の解除", tone: "red" },
  CARD_REGISTER: { label: "打刻カードの登録", tone: "gray" },
  CARD_REVOKE: { label: "打刻カードの解除", tone: "red" },
};

/** NFCタグ打刻用に登録された端末。紛失・機種変更のときに管理者が解除できる */
function PunchDeviceCard({
  device,
  name,
  onChanged,
}: {
  device: NonNullable<EmployeeDetailResponse["punchDevice"]>;
  name: string;
  onChanged: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    if (!confirm(`${name}さんの打刻用端末（${device.label}）を解除しますか？\nその端末ではNFCタグで打刻できなくなります（本人がもう一度ログインすれば登録し直せます）。`)) return;
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/nfc/devices/${device.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "解除に失敗しました");
        return;
      }
      onChanged();
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="mt-6 print:hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <h2 className="font-semibold text-muted">NFC打刻用の端末</h2>
        <span>{device.label}</span>
        <span className="text-xs text-muted">
          登録 {device.createdAtLabel}・最後に使用 {device.lastUsedAtLabel ?? "なし"}
        </span>
        <button
          type="button"
          onClick={() => void revoke()}
          disabled={pending}
          className="ml-auto text-xs text-red-500 hover:underline disabled:opacity-50"
        >
          {pending ? "解除中..." : "端末を解除"}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  );
}

export default function EmployeeDetailPage() {
  const { status: authStatus } = useRequireAuth();
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const month = searchParams.get("month") ?? "";

  const [data, setData] = useState<EmployeeDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refetch = useCallback(() => setRefreshKey((k) => k + 1), []);
  // 「すでに表示できている内容があるか」を再取得の失敗時に参照する
  // （取得の effect の依存配列に data を入れると再取得ループになるため ref で持つ）
  const hasDataRef = useRef(false);
  useEffect(() => {
    hasDataRef.current = data !== null;
  }, [data]);
  // 取得中かどうか。サーバーが遅いときに定期再取得が前回の応答を待たずに重なり、
  // 開きっぱなしのタブが未応答リクエストを積み上げていくのを防ぐ
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const qs = new URLSearchParams();
    if (month) qs.set("month", month);

    let cancelled = false;
    inFlightRef.current = true;
    apiFetchJson<EmployeeDetailResponse>(`/api/employees/${params.id}/detail?${qs.toString()}`)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setError(null);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        // 定期再取得が一時的に失敗しただけなら、表示中の内容を消さずに次回へ回す
        // （画面がまるごとエラーに置き換わると、読めていた勤怠まで見えなくなるため）
        if (hasDataRef.current) {
          console.warn("勤怠の再取得に失敗しました（表示は前回の内容を維持します）", e);
          return;
        }
        setError(e.message);
      })
      .finally(() => {
        if (!cancelled) inFlightRef.current = false;
      });
    return () => {
      cancelled = true;
      inFlightRef.current = false;
    };
  }, [authStatus, params.id, month, refreshKey]);

  // 他端末での打刻をほぼリアルタイムに反映するため、表示中は定期的に再取得する
  // （間隔を詰めすぎると重い集計が並行して走り、サーバー側が詰まりやすくなる）
  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const interval = setInterval(() => {
      if (document.visibilityState === "visible" && !inFlightRef.current) refetch();
    }, 30000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refetch();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [authStatus, refetch]);

  // 表を下にたどっても社員名・月度・サマリーを見失わないよう、ページ上部を画面上端に固定する。
  // 表の高さは「画面の残り」にしたいが、固定部の高さはバッジの折り返しや金額列の有無で変わるため、
  // 実測してCSS変数で渡す（スマホは縦が狭く固定すると表がほとんど見えないのでmd未満は固定しない）。
  const stickyHeadRef = useRef<HTMLDivElement>(null);
  const [stickyHeadHeight, setStickyHeadHeight] = useState(0);
  const isReady = data !== null;
  useEffect(() => {
    const el = stickyHeadRef.current;
    if (!el) return;
    const update = () => setStickyHeadHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isReady]);

  if (authStatus === "unauthenticated") return null;
  if (authStatus === "loading" || !data) {
    return <p className="py-8 text-center text-sm text-muted">読み込み中...</p>;
  }
  if (error) {
    return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>;
  }

  const showMoney = data.showMoney;

  return (
    <div className="print-attendance-sheet">
      <div
        ref={stickyHeadRef}
        className="bg-background md:sticky md:top-0 md:z-30 md:pb-3 print:static print:pb-0"
      >
        <SheetHeader
          name={data.employee.name}
          meta={
            <>
              <MetaItem label="社員番号">{data.employee.employeeCode}</MetaItem>
              <MetaItem label="所属">{data.employee.departmentName ?? "部署未設定"}</MetaItem>
              {showMoney && (
                <MetaItem label="時給">{formatYen(data.employee.hourlyWage)}</MetaItem>
              )}
              <Badge tone={data.employee.isActive ? "green" : "red"}>
                {data.employee.isActive ? "在籍中" : "退職済"}
              </Badge>
              <Badge tone="purple">{data.roleLabels[data.employee.role]}</Badge>
              {showMoney && data.employee.hourlyWage === 0 && (
                <Badge tone="amber">時給未設定（金額は¥0になります）</Badge>
              )}
            </>
          }
          period={`${data.year}年${data.monthNum}月度（${data.periodRangeLabel}・締め${data.closingDay}日）`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <PrintButton />
              <form method="get">
                <MonthPicker defaultValue={data.month} />
              </form>
            </div>
          }
        />

        {/* 固定時の下余白は親の md:pb-3 が持つため、md以上ではこの mb を外す */}
        <SummaryStrip
          className="mb-3 md:mb-0 print:mb-2"
          items={[
            ...monthSummaryItems(data),
            ...(showMoney
              ? [
                  {
                    label: "支給額（概算）",
                    value: formatYen(data.payTotal.totalPay),
                    sub: `金額 ${formatYen(data.payTotal.basePay)} ＋ 残業代 ${formatYen(data.payTotal.premiumPay)}`,
                    tone: "primary" as const,
                  },
                ]
              : []),
          ]}
        />
      </div>

      {/* 表だけを画面の残り高さの中でスクロールさせ、列見出し（表ヘッダー）を上端に固定する。
          印刷時は高さ制限・スクロールを解除し、月度の全日をそのまま複数ページに流し込む
          （表のheadは印刷時もページをまたいで自動的に繰り返される） */}
      <TableCard
        scrollClassName="md:max-h-[var(--tc-table-max-h)] md:overflow-y-auto print:max-h-none! print:overflow-visible!"
        scrollStyle={
          { "--tc-table-max-h": `calc(100vh - ${stickyHeadHeight}px - 4.5rem)` } as CSSProperties
        }
      >
        <AttendanceEditor
          userId={data.employee.id}
          rows={data.rows}
          editable={data.editable}
          showMoney={showMoney}
          weeks={data.weeks}
          onChanged={refetch}
        />
      </TableCard>

      {data.punchDevice && (
        <PunchDeviceCard device={data.punchDevice} name={data.employee.name} onChanged={refetch} />
      )}
      {data.editable && (
        <PunchCardCard userId={data.employee.id} name={data.employee.name} card={data.punchCard} onChanged={refetch} />
      )}

      {/* 修正履歴は監査用の補足情報のため、印刷（月次勤怠表）には含めない */}
      {data.logs.length > 0 && (
        <Card className="mt-6 print:hidden">
          <h2 className="mb-2 text-sm font-semibold text-muted">修正履歴（この月度・直近30件）</h2>
          <ul className="divide-y divide-border">
            {data.logs.map((log) => (
              <li key={log.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="font-medium">{log.date}</span>
                <Badge tone={LOG_ACTIONS[log.action]?.tone ?? "gray"}>
                  {LOG_ACTIONS[log.action]?.label ?? log.action}
                </Badge>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {formatLogChange(log.before, log.after)}
                </span>
                <span className="text-xs text-muted">
                  {log.actorName ?? "（削除済みユーザー）"} ・ {log.createdAtLabel}
                </span>
                {log.note && <span className="text-xs text-muted">（{log.note}）</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
