"use client";

// 社員管理（一覧・検索・ページング）※管理者のみ

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRequireAuth } from "@/lib/auth/client";
import { apiFetchJson } from "@/lib/auth/api-fetch";
import {
  Badge,
  Card,
  TableCard,
  buttonPrimaryClass,
  buttonSecondaryClass,
  inputClass,
  tdClass,
  thClass,
} from "@/components/ui";
import { SheetHeader } from "@/components/attendance-sheet-header";
import { DeleteEmployeeButton } from "./delete-button";
import { BulkPrintDialog } from "./bulk-print-dialog";
import type { EmployeesPageResponse } from "./types";

export default function EmployeesPage() {
  const { status: authStatus } = useRequireAuth();
  const searchParams = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const departmentId = searchParams.get("department") ?? "";
  const companyId = searchParams.get("company") ?? "";
  const status = searchParams.get("status") ?? "";
  const page = Math.max(1, Number(searchParams.get("page")) || 1);

  const [data, setData] = useState<EmployeesPageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refetch = useCallback(() => setRefreshKey((k) => k + 1), []);
  // 勤怠の一括印刷用に一覧でチェックした社員（ページを移っても保持する）
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [printDialog, setPrintDialog] = useState<"selected" | "filter" | null>(null);
  const closePrintDialog = useCallback(() => setPrintDialog(null), []);
  const toggleSelected = (ids: string[], checked: boolean) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const qs = new URLSearchParams();
    if (query) qs.set("q", query);
    if (departmentId) qs.set("department", departmentId);
    if (companyId) qs.set("company", companyId);
    if (status) qs.set("status", status);
    if (page > 1) qs.set("page", String(page));

    let cancelled = false;
    apiFetchJson<EmployeesPageResponse>(`/api/employees?${qs.toString()}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [authStatus, query, departmentId, companyId, status, page, refreshKey]);

  if (authStatus === "unauthenticated") return null;
  if (authStatus === "loading" || !data) {
    return <p className="py-8 text-center text-sm text-muted">読み込み中...</p>;
  }
  if (error) {
    return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>;
  }

  const pageUrl = (p: number) => {
    const qs = new URLSearchParams();
    if (query) qs.set("q", query);
    if (departmentId) qs.set("department", departmentId);
    if (companyId) qs.set("company", companyId);
    if (status) qs.set("status", status);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return `/employees${s ? `?${s}` : ""}`;
  };

  const showMoney = data.showMoney;
  const pageIds = data.employees.map((e) => e.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));

  return (
    <>
      <div className="mb-3">
        <SheetHeader
          name="社員管理"
          meta={
            <span>
              全{data.total}名
              {data.totalPages > 1 ? `（${data.page}/${data.totalPages}ページ）` : ""}
            </span>
          }
          actions={
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setPrintDialog(selectedIds.size > 0 ? "selected" : "filter")}
                className={buttonSecondaryClass}
              >
                🖨 勤怠を一括印刷
              </button>
              <Link href="/employees/bulk" className={buttonSecondaryClass}>
                CSV一括登録
              </Link>
              <Link href="/employees/new" className={buttonPrimaryClass}>
                社員を登録
              </Link>
            </div>
          }
        />
      </div>

      <Card className="mb-6">
        <form method="get" className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="q" className="mb-1 block text-xs font-medium text-muted">
              社員検索
            </label>
            <input
              id="q"
              type="text"
              name="q"
              defaultValue={query}
              placeholder="氏名・社員番号"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="company" className="mb-1 block text-xs font-medium text-muted">
              会社
            </label>
            <select id="company" name="company" defaultValue={companyId} className={inputClass}>
              <option value="">すべての会社</option>
              {data.companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="department" className="mb-1 block text-xs font-medium text-muted">
              部署
            </label>
            <select id="department" name="department" defaultValue={departmentId} className={inputClass}>
              <option value="">すべての部署</option>
              {data.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="status" className="mb-1 block text-xs font-medium text-muted">
              在籍状況
            </label>
            <select id="status" name="status" defaultValue={status} className={inputClass}>
              <option value="">すべて</option>
              <option value="active">在籍中のみ</option>
              <option value="inactive">退職済のみ</option>
            </select>
          </div>
          <button type="submit" className={buttonSecondaryClass}>
            検索
          </button>
        </form>
      </Card>

      <TableCard>
        <table className="w-full min-w-[640px]">
          <thead className="border-b border-border bg-gray-50/50">
            <tr>
              <th className={`${thClass} w-10 pr-0`}>
                <input
                  type="checkbox"
                  aria-label="このページの社員をすべて選ぶ"
                  checked={allOnPageSelected}
                  onChange={(e) => toggleSelected(pageIds, e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
              </th>
              <th className={thClass}>社員番号</th>
              <th className={thClass}>氏名</th>
              <th className={thClass}>メール</th>
              <th className={thClass}>部署</th>
              <th className={thClass}>権限</th>
              {showMoney && <th className={`${thClass} text-right`}>時給</th>}
              <th className={thClass}>状態</th>
              <th className={thClass}></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.employees.length === 0 && (
              <tr>
                <td colSpan={showMoney ? 9 : 8} className={`${tdClass} py-10 text-center text-muted`}>
                  該当する社員がいません
                </td>
              </tr>
            )}
            {data.employees.map((e) => (
              <tr
                key={e.id}
                className={`transition hover:bg-gray-50/60 ${selectedIds.has(e.id) ? "bg-primary/5" : ""}`}
              >
                <td className={`${tdClass} w-10 pr-0`}>
                  <input
                    type="checkbox"
                    aria-label={`${e.name}を選ぶ`}
                    checked={selectedIds.has(e.id)}
                    onChange={(ev) => toggleSelected([e.id], ev.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                </td>
                <td className={tdClass}>{e.employeeCode}</td>
                <td className={tdClass}>
                  <Link href={`/employees/${e.id}`} className="font-medium text-primary hover:underline">
                    {e.name}
                  </Link>
                </td>
                <td className={`${tdClass} text-muted`}>{e.email ?? "-"}</td>
                <td className={`${tdClass} text-muted`}>{e.departmentLabel ?? "-"}</td>
                <td className={tdClass}>
                  <Badge tone="purple">{data.roleLabels[e.role]}</Badge>
                </td>
                {showMoney && (
                  <td className={`${tdClass} text-right`}>
                    {e.hourlyWage > 0 ? (
                      `¥${e.hourlyWage.toLocaleString("ja-JP")}`
                    ) : (
                      <span className="text-xs text-amber-600">未設定</span>
                    )}
                  </td>
                )}
                <td className={tdClass}>
                  <Badge tone={e.isActive ? "green" : "red"}>{e.isActive ? "在籍中" : "退職済"}</Badge>
                </td>
                <td className={`${tdClass} text-right`}>
                  <span className="whitespace-nowrap">
                    <Link href={`/employees/${e.id}/edit`} className="text-sm text-primary hover:underline">
                      編集
                    </Link>
                    {e.id !== data.viewerId && (
                      <span className="ml-3">
                        <DeleteEmployeeButton employeeId={e.id} employeeName={e.name} onDeleted={refetch} />
                      </span>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>

      {data.totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          {data.page > 1 ? (
            <Link href={pageUrl(data.page - 1)} className={buttonSecondaryClass}>
              前へ
            </Link>
          ) : (
            <span className={`${buttonSecondaryClass} pointer-events-none opacity-40`}>前へ</span>
          )}
          <span className="text-muted">
            {data.page} / {data.totalPages}
          </span>
          {data.page < data.totalPages ? (
            <Link href={pageUrl(data.page + 1)} className={buttonSecondaryClass}>
              次へ
            </Link>
          ) : (
            <span className={`${buttonSecondaryClass} pointer-events-none opacity-40`}>次へ</span>
          )}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div className="sticky bottom-4 z-30 mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-foreground px-4 py-2.5 text-white shadow-xl print:hidden">
          <span className="text-sm font-semibold">
            <b className="text-lg tabular-nums">{selectedIds.size}</b> 名を選択中
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="rounded-lg border border-white/30 px-3 py-1.5 text-sm hover:bg-white/10"
          >
            選択を解除
          </button>
          <button
            type="button"
            onClick={() => setPrintDialog("selected")}
            className={buttonPrimaryClass}
          >
            🖨 選んだ人の勤怠を印刷
          </button>
        </div>
      )}

      {printDialog && (
        <BulkPrintDialog
          companies={data.companies}
          departments={data.departments}
          selectedIds={[...selectedIds]}
          initialMode={printDialog}
          initialCompany={companyId}
          onClose={closePrintDialog}
        />
      )}
    </>
  );
}
