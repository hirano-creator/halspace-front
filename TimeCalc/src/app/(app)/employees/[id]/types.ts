// 社員詳細ページの共有型（Route Handler / クライアントコンポーネント両方から使う）

import type { Role } from "@/lib/auth/roles";
import type { WeeklyBucket, WeeklyTotals } from "@/lib/attendance/types";
import type { DailyRow } from "./attendance-editor";

export interface AttendanceEditState {
  error: string | null;
  success: boolean;
}

export interface AttendanceLogRow {
  id: string;
  date: string;
  action: string; // "EDIT" | "DELETE" | "APPROVE" | "REJECT" | "PUNCH_APPROVE" | "PUNCH_REJECT"
  before: string | null;
  after: string | null;
  note: string | null;
  actorName: string | null;
  createdAtLabel: string;
}

export interface EmployeeDetailResponse {
  employee: {
    id: string;
    name: string;
    employeeCode: string;
    departmentName: string | null;
    /** 所属会社名（勤怠の一括印刷で帳票の見出しに使う） */
    companyName: string | null;
    hourlyWage: number;
    isActive: boolean;
    role: Role;
  };
  roleLabels: Record<Role, string>;
  showMoney: boolean;
  editable: boolean;
  month: string;
  year: number;
  monthNum: number;
  periodRangeLabel: string;
  closingDay: number;
  rows: DailyRow[];
  summary: {
    workDays: number;
    /** 法定外残業の月度合計（分）。日ごとに法定勤務時間を超えた分だけを累計した値 */
    legalOvertimeMinutes: number;
    lateCount: number;
    earlyLeaveCount: number;
    lateMinutes: number;
    earlyLeaveMinutes: number;
  };
  monthTotal: {
    workMinutes: number;
    earlyOvertimeMinutes: number;
    overtimeMinutes: number;
    /** 控除時間の月度合計（分）。日別「控除時間」列（実外出＋遅刻＋早退）の合計 */
    deductionMinutes: number;
  };
  payTotal: { basePay: number; premiumPay: number; totalPay: number };
  /** 所属会社が週単位管理か（統計カードと列見出しの出し分けに使う） */
  weeklyEnabled: boolean;
  /** 週別集計（週単位管理でなければ空配列） */
  weeks: WeeklyBucket[];
  /** 週別集計の月度合計（週単位管理でなければ null） */
  weeklyTotals: WeeklyTotals | null;
  logs: AttendanceLogRow[];
  /** NFC打刻用に登録された端末（なければ null。勤怠を編集できる人にだけ返す） */
  punchDevice: { id: string; label: string; createdAtLabel: string; lastUsedAtLabel: string | null } | null;
  /** 打刻カード（スマホのない人がキオスクでかざす）。編集できる人にだけ返す */
  punchCard: { codeTail: string; createdAtLabel: string; lastUsedAtLabel: string | null } | null;
}
