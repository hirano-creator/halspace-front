"use client";

// 社員管理の「勤怠を一括印刷」ダイアログ。
// 対象は「チェックした社員」か「会社・部署・在籍で選ぶ」のどちらか。月度と並び順を選んで
// 印刷ページ（/employees/print）へ進む。帳票は1人A4横1枚。

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetchJson } from "@/lib/auth/api-fetch";
import { buttonPrimaryClass, buttonSecondaryClass, inputClass, labelClass } from "@/components/ui";
import { currentYearMonth } from "@/lib/utils/time";
import type { EmployeesPageResponse } from "./types";
import { PRINT_ORDER_LABELS, buildBulkPrintUrl, type PrintOrder } from "./print/print-params";

type Mode = "selected" | "filter";

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex overflow-hidden rounded-lg border border-border">
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`flex-1 px-2 py-2 text-sm transition ${i > 0 ? "border-l border-border" : ""} ${
            value === o.value ? "bg-primary/10 font-semibold text-primary" : "bg-white text-muted hover:bg-gray-50"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function BulkPrintDialog({
  companies,
  departments,
  selectedIds,
  initialMode,
  initialCompany,
  onClose,
}: {
  companies: EmployeesPageResponse["companies"];
  departments: EmployeesPageResponse["departments"];
  /** 一覧でチェックした社員のID（0件なら「チェックした社員」は選べない） */
  selectedIds: string[];
  initialMode: Mode;
  /** 一覧で会社を絞り込んでいれば、その会社を初期値にする */
  initialCompany: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(selectedIds.length > 0 ? initialMode : "filter");
  const [company, setCompany] = useState(initialCompany);
  const [department, setDepartment] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [month, setMonth] = useState(currentYearMonth());
  const [order, setOrder] = useState<PrintOrder>("code");
  // 人数は条件ごとに取り直すので、どの条件の結果かを一緒に持つ（条件が変わったら古い数は使わない）
  const [filterCount, setFilterCount] = useState<{ query: string; total: number } | null>(null);

  const filterQuery = (() => {
    const qs = new URLSearchParams();
    if (company) qs.set("company", company);
    if (department) qs.set("department", department);
    if (!includeInactive) qs.set("status", "active");
    return qs.toString();
  })();

  const deptOptions = company ? departments.filter((d) => d.companyId === company) : departments;

  // 条件で選ぶときは、対象人数（＝ページ数）を先に見せる
  useEffect(() => {
    if (mode !== "filter") return;
    let cancelled = false;
    apiFetchJson<EmployeesPageResponse>(`/api/employees?${filterQuery}`)
      .then((res) => {
        if (!cancelled) setFilterCount({ query: filterQuery, total: res.total });
      })
      .catch(() => {
        if (!cancelled) setFilterCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, filterQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const count =
    mode === "selected"
      ? selectedIds.length
      : filterCount?.query === filterQuery
        ? filterCount.total
        : null;
  const validMonth = /^\d{4}-\d{2}$/.test(month);

  const submit = () => {
    if (!validMonth || !count) return;
    router.push(
      buildBulkPrintUrl(
        mode === "selected"
          ? { month, ids: selectedIds, order }
          : { month, company, department, includeInactive, order },
      ),
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4 print:hidden"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-print-title"
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-2">
          <h2 id="bulk-print-title" className="text-lg font-semibold">
            🖨 勤怠を一括で印刷・PDFにする
          </h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="閉じる">
            ✕
          </button>
        </div>

        <div className="space-y-4 px-6 py-2">
          {selectedIds.length > 0 && (
            <div>
              <span className={labelClass}>対象</span>
              <Segmented<Mode>
                value={mode}
                onChange={setMode}
                options={[
                  { value: "selected", label: `チェックした${selectedIds.length}名` },
                  { value: "filter", label: "会社・部署で選ぶ" },
                ]}
              />
            </div>
          )}

          {mode === "filter" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bp-company" className={labelClass}>
                    会社
                  </label>
                  <select
                    id="bp-company"
                    value={company}
                    onChange={(e) => {
                      setCompany(e.target.value);
                      setDepartment("");
                    }}
                    className={inputClass}
                  >
                    <option value="">すべての会社</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="bp-department" className={labelClass}>
                    部署
                  </label>
                  <select
                    id="bp-department"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">すべての部署</option>
                    {deptOptions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <span className={labelClass}>在籍</span>
                <Segmented<"active" | "all">
                  value={includeInactive ? "all" : "active"}
                  onChange={(v) => setIncludeInactive(v === "all")}
                  options={[
                    { value: "active", label: "在籍中のみ" },
                    { value: "all", label: "退職者も含める" },
                  ]}
                />
              </div>
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="bp-month" className={labelClass}>
                月度
              </label>
              <input
                id="bp-month"
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="bp-order" className={labelClass}>
                並び順
              </label>
              <select
                id="bp-order"
                value={order}
                onChange={(e) => setOrder(e.target.value as PrintOrder)}
                className={inputClass}
              >
                {(Object.keys(PRINT_ORDER_LABELS) as PrintOrder[]).map((o) => (
                  <option key={o} value={o}>
                    {PRINT_ORDER_LABELS[o]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl bg-background px-4 py-3 text-sm">
            <b className="text-2xl text-primary tabular-nums">{count ?? "…"}</b>
            <div>
              <b>名分・{count ?? "…"}ページ</b>（A4横・1人1枚）
              <div className="text-xs text-muted">
                締め期間は各社員の会社の締め日で決まります。印刷画面で「PDFに保存」を選ぶとPDFになります。
              </div>
            </div>
          </div>
        </div>

        <div className="mt-3 flex justify-end gap-2 border-t border-border px-6 py-4">
          <button type="button" onClick={onClose} className={buttonSecondaryClass}>
            キャンセル
          </button>
          <button type="button" onClick={submit} disabled={!validMonth || !count} className={buttonPrimaryClass}>
            PDFを作成する
          </button>
        </div>
      </div>
    </div>
  );
}
