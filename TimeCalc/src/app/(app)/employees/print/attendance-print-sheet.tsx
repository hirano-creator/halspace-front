// 勤怠の一括印刷で使う、1人分の月次勤怠表（A4横1枚）。
// 社員詳細の勤怠表と同じ値（/api/employees/[id]/detail）をそのまま並べ、
// 上段に月度サマリーと確認印欄、下に日別の表（14列）と合計行を置く。
// 見た目は globals.css の .bps-* が担う（画面のプレビューと印刷で同じ寸法）。

import { Fragment } from "react";
import { monthSummaryItems } from "@/components/attendance-sheet-header";
import { groupRowsByWeek, weekRangeLabel } from "@/components/weekly-summary";
import { minutesToHHMM } from "@/lib/utils/time";
import type { DailyRow } from "../[id]/attendance-editor";
import type { EmployeeDetailResponse } from "../[id]/types";

/** 表の本体（合計行まで）に使える高さ(px)。見出し・サマリー・列名・フッターを除いた残り */
const TABLE_BODY_HEIGHT = 560;
const MAX_ROW_HEIGHT = 18;

/** 打刻なし等の "-" は紙では空欄にする（数字だけが目に入るように） */
const blank = (v: string) => (v === "-" ? "" : v);
/** 時間の列は 0:00 も空欄にする */
const blankZero = (v: string) => (v === "-" || v === "0:00" ? "" : v);

function remarks(row: DailyRow): string {
  const items: string[] = [];
  if (row.error) items.push("要確認");
  if (row.isOpen) items.push("退勤未打刻");
  if (row.isClockedIn && !row.isOpen) items.push("出勤中");
  if (row.lateMinutes > 0) items.push("遅刻");
  if (row.earlyLeaveMinutes > 0) items.push("早退");
  if (row.hasPendingRequest) items.push("申請中");
  if (row.kioskPunches.length > 0) items.push("店舗端末で打刻");
  if (row.pendingPunchCount > 0) items.push("QRなし打刻 承認待ち");
  const reasons = [row.lateReason, row.earlyLeaveReason].filter(Boolean).join(" / ");
  if (reasons) items.push(reasons);
  return items.join("・");
}

function weekdayClass(row: DailyRow): string {
  if (row.dayLabel.includes("(日)")) return "bps-sun";
  if (row.dayLabel.includes("(土)")) return "bps-sat";
  return "";
}

export function AttendancePrintSheet({
  data,
  page,
  pageCount,
  printedAt,
}: {
  data: EmployeeDetailResponse;
  page: number;
  pageCount: number;
  /** フッターに出す出力日時（全ページ同じ値） */
  printedAt: string;
}) {
  const weekly = data.weeks.length > 0;
  const { groups, ungrouped } = groupRowsByWeek(data.rows, data.weeks);
  const summaryItems = monthSummaryItems(data);
  const { employee } = data;
  const belongs = [employee.companyName, employee.departmentName].filter(Boolean).join(" / ");

  // 締め期間の日数（28〜31日）と週の小計行の数で行数が変わるため、1枚に収まる行の高さを出す
  const lineCount = data.rows.length + (weekly ? data.weeks.length : 0) + 1;
  const rowHeight = Math.min(MAX_ROW_HEIGHT, Math.floor((TABLE_BODY_HEIGHT / lineCount) * 10) / 10);

  const totalWork = data.weeklyTotals ? data.weeklyTotals.totalMinutes : data.monthTotal.workMinutes;
  const totalCol12 = data.weeklyTotals
    ? data.weeklyTotals.withinLegalOvertimeMinutes
    : data.monthTotal.earlyOvertimeMinutes;
  const totalCol13 = data.weeklyTotals
    ? data.weeklyTotals.overLegalOvertimeMinutes
    : data.monthTotal.overtimeMinutes;

  const renderRow = (row: DailyRow) => (
    <tr key={row.date} className={weekdayClass(row)}>
      <td className="bps-day">{row.dayLabel}</td>
      <td className="bps-mut">{blank(row.actualClockInLabel)}</td>
      <td className="bps-mut">{blank(row.actualClockOutLabel)}</td>
      <td>{blank(row.roundedClockInLabel)}</td>
      <td>{blank(row.roundedClockOutLabel)}</td>
      <td>{blank(row.outingStartLabel)}</td>
      <td>{blank(row.outingEndLabel)}</td>
      <td>{blankZero(row.actualOutingLabel)}</td>
      <td className="bps-am">{blankZero(row.deductionLabel)}</td>
      <td className="bps-strong">{row.error ? <span className="bps-err">エラー</span> : blank(row.workLabel)}</td>
      <td className="bps-am">{blankZero(row.legalOvertimeLabel)}</td>
      <td className="bps-am">{weekly ? "" : blankZero(row.earlyOvertimeLabel)}</td>
      <td className="bps-am">{weekly ? "" : blankZero(row.overtimeLabel)}</td>
      <td className="bps-rm">{remarks(row)}</td>
    </tr>
  );

  return (
    <div className="bps-sheet">
      <div className="bps-head">
        <div>
          <div className="bps-doc">月次勤怠表{belongs ? `　${belongs}` : ""}</div>
          <div className="bps-name">
            {employee.name}
            <small>
              社員番号 {employee.employeeCode}　{data.roleLabels[employee.role]}
              {!employee.isActive && "　（退職済）"}
            </small>
          </div>
        </div>
        <div className="bps-period">
          <b>
            {data.year}年{data.monthNum}月度
          </b>
          {data.periodRangeLabel}・締め{data.closingDay}日
        </div>
      </div>

      <div className="bps-top">
        <div className="bps-sum" style={{ gridTemplateColumns: `repeat(${summaryItems.length}, 1fr)` }}>
          {summaryItems.map((item) => (
            <div key={item.label}>
              <small>{item.label}</small>
              <b>{item.value}</b>
            </div>
          ))}
        </div>
        <div className="bps-stamps">
          {["本人", "上長", "管理者"].map((label) => (
            <div key={label}>
              <span>{label}</span>
              <i />
            </div>
          ))}
        </div>
      </div>

      <table className="bps-table" style={{ ["--bps-row-h" as string]: `${rowHeight}px` }}>
        <colgroup>
          <col style={{ width: "8.4%" }} />
          {Array.from({ length: 12 }, (_, i) => (
            <col key={i} style={{ width: "6.3%" }} />
          ))}
          <col />
        </colgroup>
        <thead>
          <tr>
            <th>日付</th>
            <th>実出勤</th>
            <th>実退勤</th>
            <th>出勤</th>
            <th>退勤</th>
            <th>外出</th>
            <th>戻り</th>
            <th>実外出</th>
            <th>控除時間</th>
            <th>勤務時間</th>
            <th>法定外残業</th>
            <th>{weekly ? "36H超44H以内" : "早出残業"}</th>
            <th>{weekly ? "44H超" : "残業"}</th>
            <th>備考</th>
          </tr>
        </thead>
        <tbody>
          {weekly &&
            groups.map((group) => (
              <Fragment key={group.week.start}>
                <tr className="bps-week">
                  <td colSpan={9}>
                    週計　{weekRangeLabel(group.week)}　{group.week.workDays}日
                    {group.week.isPartial ? "（端数週）" : ""}
                  </td>
                  <td>{minutesToHHMM(group.week.totalMinutes)}</td>
                  <td />
                  <td>{blankZero(minutesToHHMM(group.week.withinLegalOvertimeMinutes))}</td>
                  <td>{blankZero(minutesToHHMM(group.week.overLegalOvertimeMinutes))}</td>
                  <td />
                </tr>
                {group.rows.map(renderRow)}
              </Fragment>
            ))}
          {(weekly ? ungrouped : data.rows).map(renderRow)}
          <tr className="bps-total">
            <td className="bps-day">合計</td>
            <td colSpan={7} className="bps-total-note">
              出勤 {data.summary.workDays}日
            </td>
            <td>{minutesToHHMM(data.monthTotal.deductionMinutes)}</td>
            <td>{minutesToHHMM(totalWork)}</td>
            <td>{minutesToHHMM(data.summary.legalOvertimeMinutes)}</td>
            <td>{minutesToHHMM(totalCol12)}</td>
            <td>{minutesToHHMM(totalCol13)}</td>
            <td />
          </tr>
        </tbody>
      </table>

      <div className="bps-foot">
        <span>TimeCalc　出力 {printedAt}</span>
        <span>
          {employee.companyName ?? ""}　{page} / {pageCount}
        </span>
      </div>
    </div>
  );
}
