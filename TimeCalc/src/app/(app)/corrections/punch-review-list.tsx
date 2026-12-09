"use client";

// QRなし打刻（停電・店舗PCの停止などでQRが読めなかったときの打刻）の承認・却下リスト
// 社員×日ごとにまとめて表示し、1件ずつ・その日の分・表示中すべての3つの単位で承認できる。

import { useActionState, useEffect, useState } from "react";
import { approvePunchesAction, rejectPunchAction } from "./client-actions";
import type { PendingPunchRow, PunchReviewState } from "./types";
import { Badge, buttonPrimaryClass, buttonSecondaryClass, inputClass } from "@/components/ui";

const initialState: PunchReviewState = { error: null, success: false, count: 0 };

const TYPE_STYLES: Record<string, { label: string; className: string }> = {
  IN: { label: "出勤", className: "bg-emerald-100 text-emerald-700" },
  OUT: { label: "退勤", className: "bg-violet-100 text-violet-700" },
  OUT_START: { label: "外出", className: "bg-amber-100 text-amber-700" },
  OUT_END: { label: "戻り", className: "bg-sky-100 text-sky-700" },
};

/** "YYYY-MM-DD" を "12/10(水)" 形式にする */
function formatDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const weekday = ["日", "月", "火", "水", "木", "金", "土"][new Date(y, m - 1, d).getDay()];
  return `${m}/${d}(${weekday})`;
}

function distanceLabel(m: number | null) {
  if (m === null) return "店舗からの距離は不明";
  return m < 1000 ? `店舗から約${m}m` : `店舗から約${(m / 1000).toFixed(1)}km`;
}

/** まとめて承認するボタン（ids の打刻をすべて承認する） */
function ApproveButton({
  ids,
  label,
  confirmText,
  primary = true,
  onResolved,
}: {
  ids: string[];
  label: string;
  /** 押したときに確認を出す文言（なしなら確認しない） */
  confirmText?: string;
  primary?: boolean;
  onResolved?: () => void;
}) {
  const [state, action, pending] = useActionState(approvePunchesAction, initialState);

  useEffect(() => {
    if (state.success) onResolved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
      className="inline-flex flex-col items-start gap-1"
    >
      {ids.map((id) => (
        <input key={id} type="hidden" name="id" value={id} />
      ))}
      <button type="submit" disabled={pending} className={primary ? buttonPrimaryClass : buttonSecondaryClass}>
        {pending ? "処理中..." : label}
      </button>
      {state.error && <span className="text-xs text-red-600">{state.error}</span>}
    </form>
  );
}

function PunchRow({ row, onResolved }: { row: PendingPunchRow; onResolved?: () => void }) {
  const [rejectState, rejectAction, rejectPending] = useActionState(rejectPunchAction, initialState);
  const [rejecting, setRejecting] = useState(false);
  const style = TYPE_STYLES[row.type] ?? { label: row.type, className: "bg-gray-100 text-gray-700" };

  useEffect(() => {
    if (rejectState.success) onResolved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rejectState]);

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          className={`inline-flex w-14 justify-center rounded-full px-2 py-0.5 text-xs font-medium ${style.className}`}
        >
          {style.label}
        </span>
        <span className="font-mono text-base font-semibold tabular-nums">{row.time}</span>
        <span className="text-xs text-muted">{distanceLabel(row.distanceMeters)}</span>
        {row.reason && <span className="text-xs text-muted">理由: {row.reason}</span>}
        {!rejecting && (
          <span className="ml-auto flex items-center gap-2">
            <ApproveButton ids={[row.id]} label="承認" onResolved={onResolved} />
            <button
              type="button"
              onClick={() => setRejecting(true)}
              className={buttonSecondaryClass}
            >
              却下...
            </button>
          </span>
        )}
      </div>
      {rejecting && (
        <form action={rejectAction} className="mt-2 flex flex-wrap items-center gap-2">
          <input type="hidden" name="id" value={row.id} />
          <input
            type="text"
            name="reviewNote"
            placeholder="却下理由（修正履歴に残ります）"
            maxLength={500}
            className={`${inputClass} max-w-md flex-1`}
          />
          <button type="submit" disabled={rejectPending} className={buttonPrimaryClass}>
            {rejectPending ? "処理中..." : "却下する"}
          </button>
          <button type="button" onClick={() => setRejecting(false)} className={buttonSecondaryClass}>
            キャンセル
          </button>
        </form>
      )}
      {rejectState.error && <p className="mt-1 text-xs text-red-600">{rejectState.error}</p>}
    </li>
  );
}

export function PunchReviewList({
  rows,
  onResolved,
}: {
  rows: PendingPunchRow[];
  onResolved?: () => void;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted">承認待ちのQRなし打刻はありません</p>;
  }

  // 社員×日ごとにまとめる（API側で日付→打刻時刻の順に並んでいる）
  const groups: { key: string; rows: PendingPunchRow[] }[] = [];
  for (const r of rows) {
    const key = `${r.userId} ${r.date}`;
    const last = groups[groups.length - 1];
    const existing = last?.key === key ? last : groups.find((g) => g.key === key);
    if (existing) existing.rows.push(r);
    else groups.push({ key, rows: [r] });
  }

  return (
    <div className="space-y-3">
      {rows.length > 1 && (
        <ApproveButton
          ids={rows.map((r) => r.id)}
          label={`表示中のすべてを承認（${rows.length}件）`}
          confirmText={`QRなし打刻${rows.length}件をすべて承認して勤怠に反映します。よろしいですか？`}
          onResolved={onResolved}
        />
      )}
      <ul className="divide-y divide-border">
        {groups.map((g) => {
          const head = g.rows[0];
          return (
            <li key={g.key} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{head.userName}</span>
                <span className="text-xs text-muted">
                  {head.employeeCode}
                  {head.departmentName ? ` ・ ${head.departmentName}` : ""}
                </span>
                <span className="text-sm font-medium">{formatDate(head.date)}</span>
                <Badge tone="amber">QRなし・承認待ち</Badge>
                {g.rows.length > 1 && (
                  <span className="ml-auto">
                    <ApproveButton
                      ids={g.rows.map((r) => r.id)}
                      label="この日の分を承認"
                      primary={false}
                      onResolved={onResolved}
                    />
                  </span>
                )}
              </div>
              <ul className="mt-1 pl-1">
                {g.rows.map((r) => (
                  <PunchRow key={r.id} row={r} onResolved={onResolved} />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
