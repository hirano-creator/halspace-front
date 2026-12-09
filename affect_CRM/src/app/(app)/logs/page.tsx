"use client";

// 操作ログ（管理者のみ）
//
// 誰が・いつ・何をしたかを新しい順に出す。閲覧の可否は API（権限 log.view）で止める。
// スマホでも読めるよう、表ではなく日付ごとの縦の並びにする。

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetchJson } from "@/lib/auth/api-fetch";
import { useAuth } from "@/lib/auth/client";
import { can } from "@/lib/auth/roles";
import { AUDIT_CATEGORIES } from "@/lib/audit-actions";
import { formatJstShort, parseJstDateTime } from "@/lib/utils/time";
import { Empty, buttonSecondaryClass, filterClass, inputClass } from "@/components/ui";
import type { AuditLogItem, AuditLogListResponse } from "./types";

export default function LogsPage() {
  const { user, status } = useAuth();
  const [category, setCategory] = useState("");
  const [staffId, setStaffId] = useState("");
  const [date, setDate] = useState("");

  const [logs, setLogs] = useState<AuditLogItem[] | null>(null);
  const [staffs, setStaffs] = useState<AuditLogListResponse["staffs"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 絞り込みを素早く切り替えたとき、古い応答で新しい表示を上書きしないための連番
  const requestSeq = useRef(0);

  const query = useCallback(
    (cursor?: string) => {
      const p = new URLSearchParams();
      if (category) p.set("category", category);
      if (staffId) p.set("staffId", staffId);
      if (date) p.set("date", date);
      if (cursor) p.set("cursor", cursor);
      return `/api/audit-logs?${p}`;
    },
    [category, staffId, date],
  );

  const allowed = user ? can(user.role, "log.view") : false;

  useEffect(() => {
    if (status !== "authenticated" || !allowed) return;
    const seq = ++requestSeq.current;
    apiFetchJson<AuditLogListResponse>(query())
      .then((res) => {
        if (seq !== requestSeq.current) return;
        setLogs(res.logs);
        setStaffs(res.staffs);
        setNextCursor(res.nextCursor);
        setError(null);
      })
      // 再取得に失敗しても表示中の内容は消さない
      .catch((e: Error) => {
        if (seq === requestSeq.current) setError(e.message);
      });
  }, [status, allowed, query]);

  async function loadMore() {
    if (!nextCursor) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const res = await apiFetchJson<AuditLogListResponse>(query(nextCursor));
      if (seq !== requestSeq.current) return;
      setLogs((prev) => [...(prev ?? []), ...res.logs]);
      setNextCursor(res.nextCursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : "読み込めませんでした");
    } finally {
      setLoadingMore(false);
    }
  }

  if (user && !allowed) {
    return <Empty>操作ログは管理者のみ閲覧できます</Empty>;
  }

  const filtered = Boolean(category || staffId || date);
  const groups = groupByDate(logs ?? []);

  return (
    <div className="pb-10">
      <div className="px-5 pt-6 sm:px-8">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">操作ログ</h1>
        <p className="mt-1.5 text-xs text-gray-soft sm:text-[13px]">
          誰が・いつ・何をしたかの記録です（管理者だけが見られます）
        </p>
      </div>

      <div className="mt-4 flex gap-1.5 overflow-x-auto px-5 pb-1 sm:px-8">
        <button type="button" onClick={() => setCategory("")} className={filterClass(category === "")}>
          すべて
        </button>
        {AUDIT_CATEGORIES.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setCategory(c.key)}
            className={filterClass(category === c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 px-5 sm:flex sm:px-8">
        <select
          aria-label="操作した人"
          className={`${inputClass} sm:w-48`}
          value={staffId}
          onChange={(e) => setStaffId(e.target.value)}
        >
          <option value="">全員</option>
          {staffs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.isActive ? "" : "（無効）"}
            </option>
          ))}
        </select>
        <input
          type="date"
          aria-label="日付"
          className={`${inputClass} sm:w-44`}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        {filtered && (
          <button
            type="button"
            onClick={() => {
              setCategory("");
              setStaffId("");
              setDate("");
            }}
            className={`${buttonSecondaryClass} col-span-2 sm:col-span-1`}
          >
            絞り込みを解除
          </button>
        )}
      </div>

      {error && (
        <p className="mx-5 mt-4 rounded-md bg-red-50 px-4 py-2.5 text-[13px] font-medium text-danger sm:mx-8">
          {error}
        </p>
      )}

      {!logs ? (
        <Empty>読み込んでいます…</Empty>
      ) : logs.length === 0 ? (
        <Empty>{filtered ? "条件に合う記録がありません" : "まだ記録がありません"}</Empty>
      ) : (
        <>
          {groups.map(([day, items]) => (
            <section key={day} className="mt-5">
              <h2 className="px-5 pb-2 text-xs font-semibold tracking-wide text-gray-soft sm:px-8">
                {dayLabel(day)}
              </h2>
              <div className="border-y border-line bg-card">
                {items.map((log) => (
                  <LogRow key={log.id} log={log} />
                ))}
              </div>
            </section>
          ))}

          {nextCursor && (
            <div className="mt-5 px-5 sm:px-8">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className={`${buttonSecondaryClass} w-full sm:w-auto`}
              >
                {loadingMore ? "読み込んでいます…" : "さらに表示"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LogRow({ log }: { log: AuditLogItem }) {
  return (
    <div className="flex gap-3 border-b border-line-2 px-5 py-3 last:border-b-0 sm:gap-5 sm:px-8">
      <span className="tabular w-11 flex-none pt-px text-[12.5px] text-gray-soft">{log.time}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px]">
          <span className="font-semibold">{log.staffName ?? staffFallback(log.action)}</span>
          <span className="mx-1.5 text-gray-faint">が</span>
          <span className={log.notable ? "font-semibold text-danger" : ""}>{log.actionLabel}</span>
        </p>
        {(log.target || log.detail) && (
          <p className="mt-0.5 text-[12.5px] break-words text-gray-soft">
            {log.target &&
              (log.target.href ? (
                <Link href={log.target.href} className="text-accent hover:underline">
                  {log.target.label}
                </Link>
              ) : (
                <span>{log.target.label}</span>
              ))}
            {log.target && log.detail && <span className="mx-1 text-gray-faint">／</span>}
            {log.detail && <span>{log.detail}</span>}
          </p>
        )}
      </div>
    </div>
  );
}

/** 操作者のいない記録の表示（ホームページからの予約・存在しないアカウントへのログイン失敗など） */
function staffFallback(action: string): string {
  if (action === "reservation.create") return "ホームページ";
  if (action === "auth.login_failed") return "未登録のアカウント";
  return "（削除されたスタッフ）";
}

function groupByDate(logs: AuditLogItem[]): [string, AuditLogItem[]][] {
  const map = new Map<string, AuditLogItem[]>();
  for (const log of logs) {
    const list = map.get(log.date);
    if (list) list.push(log);
    else map.set(log.date, [log]);
  }
  return [...map];
}

function dayLabel(day: string): string {
  const d = parseJstDateTime(day);
  return d ? `${day.slice(0, 4)}年 ${formatJstShort(d)}` : day;
}
