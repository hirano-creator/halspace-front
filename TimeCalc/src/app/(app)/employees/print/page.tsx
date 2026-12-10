"use client";

// 勤怠の一括印刷（管理者向け）。社員管理のダイアログ／チェックした社員から開く。
// 対象者ごとに社員詳細と同じAPI（/api/employees/[id]/detail）を引いて、1人A4横1枚で並べ、
// 揃ったらブラウザの印刷画面を開く（送信先を「PDFに保存」にすればPDFになる）。
// 集計は社員詳細と同じ値を使うため、画面と紙で数字が食い違わない。

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRequireAuth } from "@/lib/auth/client";
import { apiFetchJson } from "@/lib/auth/api-fetch";
import { buttonPrimaryClass, buttonSecondaryClass } from "@/components/ui";
import type { EmployeesPageResponse } from "../types";
import type { EmployeeDetailResponse } from "../[id]/types";
import { AttendancePrintSheet } from "./attendance-print-sheet";
import { sortSheets, toPrintOrder } from "./print-params";

// 集計が重いAPIなので、同時に投げる数を絞る（社員詳細の定期再取得と同じ配慮）
const CONCURRENCY = 3;

interface Failure {
  id: string;
  message: string;
}

/** 会社・部署・在籍の条件に合う社員IDを全ページぶん集める */
async function fetchTargetIds(company: string, department: string, includeInactive: boolean): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const qs = new URLSearchParams();
    if (company) qs.set("company", company);
    if (department) qs.set("department", department);
    if (!includeInactive) qs.set("status", "active");
    qs.set("page", String(page));
    const res = await apiFetchJson<EmployeesPageResponse>(`/api/employees?${qs.toString()}`);
    ids.push(...res.employees.map((e) => e.id));
    if (page >= res.totalPages) return ids;
  }
}

function nowLabel(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function BulkPrintPage() {
  const { status: authStatus } = useRequireAuth();
  const searchParams = useSearchParams();
  const monthParam = searchParams.get("month") ?? "";
  const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : "";
  const idsParam = searchParams.get("ids") ?? "";
  const company = searchParams.get("company") ?? "";
  const department = searchParams.get("department") ?? "";
  const includeInactive = searchParams.get("inactive") === "1";
  const order = toPrintOrder(searchParams.get("order"));

  const [targetCount, setTargetCount] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<EmployeeDetailResponse[]>([]);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printedAt] = useState(nowLabel);
  const autoPrinted = useRef(false);

  useEffect(() => {
    if (authStatus !== "authenticated" || !month) return;
    let cancelled = false;
    setLoaded([]);
    setFailures([]);
    setDone(false);
    setError(null);
    (async () => {
      try {
        const ids = idsParam
          ? idsParam.split(",").filter(Boolean)
          : await fetchTargetIds(company, department, includeInactive);
        if (cancelled) return;
        setTargetCount(ids.length);
        let next = 0;
        const worker = async () => {
          while (!cancelled && next < ids.length) {
            const id = ids[next++];
            try {
              const sheet = await apiFetchJson<EmployeeDetailResponse>(
                `/api/employees/${encodeURIComponent(id)}/detail?month=${month}`,
              );
              if (!cancelled) setLoaded((prev) => [...prev, sheet]);
            } catch (e) {
              if (!cancelled) setFailures((prev) => [...prev, { id, message: (e as Error).message }]);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
        if (!cancelled) setDone(true);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authStatus, month, idsParam, company, department, includeInactive]);

  const sheets = useMemo(() => sortSheets(loaded, order), [loaded, order]);

  // 全員そろったら一度だけ印刷画面を開く（描画が終わってから呼ぶ）
  useEffect(() => {
    if (!done || sheets.length === 0 || autoPrinted.current) return;
    autoPrinted.current = true;
    const timer = window.setTimeout(() => window.print(), 400);
    return () => window.clearTimeout(timer);
  }, [done, sheets.length]);

  if (authStatus === "unauthenticated") return null;
  if (!month) {
    return (
      <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
        月度が指定されていません。社員管理の「勤怠を一括印刷」から開いてください。
      </p>
    );
  }

  const [y, m] = month.split("-").map(Number);
  const total = targetCount ?? 0;
  const finished = loaded.length + failures.length;

  return (
    <>
      <div className="mb-5 print:hidden">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-foreground pb-2">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h1 className="text-xl font-semibold tracking-tight">勤怠の一括印刷</h1>
            <span className="text-xs text-gray-700">
              {y}年{m}月度
              {targetCount !== null && `・${targetCount}名`}・A4横 1人1枚
            </span>
          </div>
          <div className="flex gap-2">
            <Link href="/employees" className={buttonSecondaryClass}>
              社員管理に戻る
            </Link>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={!done || sheets.length === 0}
              className={buttonPrimaryClass}
            >
              🖨 印刷・PDFに保存
            </button>
          </div>
        </div>

        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}

        {!error && !done && (
          <div className="mt-3 text-sm text-muted">
            勤怠を集計しています…（{finished} / {targetCount ?? "?"}名）
            <div className="mt-1.5 h-1.5 max-w-md overflow-hidden rounded-full bg-gray-200">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${total > 0 ? (finished / total) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}

        {done && (
          <p className="mt-3 text-sm text-muted">
            {sheets.length === 0
              ? "印刷できる社員がいません。"
              : `${sheets.length}名分を用意しました。印刷画面で送信先を「PDFに保存」にするとPDFになります（用紙はA4横に自動で合わせます）。`}
          </p>
        )}

        {failures.length > 0 && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {failures.length}名分は取得できなかったため含めていません（{failures[0].message}
            {failures.length > 1 ? " ほか" : ""}）。
          </p>
        )}
      </div>

      <div className="bps-stack">
        {sheets.map((sheet, i) => (
          <AttendancePrintSheet
            key={sheet.employee.id}
            data={sheet}
            page={i + 1}
            pageCount={sheets.length}
            printedAt={printedAt}
          />
        ))}
      </div>
    </>
  );
}
