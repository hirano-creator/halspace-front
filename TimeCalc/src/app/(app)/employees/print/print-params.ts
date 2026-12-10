// 勤怠の一括印刷（/employees/print）に渡す条件。
// 社員管理のダイアログ（URLを組み立てる側）と印刷ページ（読む側）で同じ形を使う。

import type { EmployeeDetailResponse } from "../[id]/types";

/** 帳票を並べる順番 */
export type PrintOrder = "code" | "department" | "name";

export const PRINT_ORDER_LABELS: Record<PrintOrder, string> = {
  code: "社員番号順",
  department: "部署ごと",
  name: "氏名順",
};

export interface BulkPrintParams {
  /** 月度（YYYY-MM）。締め期間は社員の会社の締め日で決まる */
  month: string;
  /** チェックした社員だけを出すとき。指定があれば会社・部署・在籍の条件は使わない */
  ids?: string[];
  company?: string;
  department?: string;
  /** true なら退職者も含める（既定は在籍中のみ） */
  includeInactive?: boolean;
  order: PrintOrder;
}

export function buildBulkPrintUrl(p: BulkPrintParams): string {
  const qs = new URLSearchParams();
  qs.set("month", p.month);
  if (p.ids && p.ids.length > 0) {
    qs.set("ids", p.ids.join(","));
  } else {
    if (p.company) qs.set("company", p.company);
    if (p.department) qs.set("department", p.department);
    if (p.includeInactive) qs.set("inactive", "1");
  }
  qs.set("order", p.order);
  return `/employees/print?${qs.toString()}`;
}

export function toPrintOrder(value: string | null): PrintOrder {
  return value === "department" || value === "name" ? value : "code";
}

/** 取得した帳票データを指定の順番に並べ替える（元の配列は変えない） */
export function sortSheets(sheets: EmployeeDetailResponse[], order: PrintOrder): EmployeeDetailResponse[] {
  const byCode = (a: EmployeeDetailResponse, b: EmployeeDetailResponse) =>
    a.employee.employeeCode.localeCompare(b.employee.employeeCode, "ja", { numeric: true });
  const list = [...sheets];
  if (order === "name") {
    list.sort((a, b) => a.employee.name.localeCompare(b.employee.name, "ja") || byCode(a, b));
  } else if (order === "department") {
    const dept = (s: EmployeeDetailResponse) =>
      `${s.employee.companyName ?? "￿"} / ${s.employee.departmentName ?? "￿"}`;
    list.sort((a, b) => dept(a).localeCompare(dept(b), "ja") || byCode(a, b));
  } else {
    list.sort(byCode);
  }
  return list;
}
