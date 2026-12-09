// 修正申請ページの共有型（Route Handler / クライアントコンポーネント両方から使う）

import type { ReviewRow } from "./review-list";

export interface ReviewState {
  error: string | null;
  success: boolean;
}

export interface ResolvedRow {
  id: string;
  userName: string;
  date: string;
  clockIn: string | null;
  clockOut: string | null;
  breakMinutes: number;
  status: string; // "APPROVED" | "REJECTED"
  reviewedByName: string | null;
  reviewedAtLabel: string | null;
  reviewNote: string | null;
}

/** QRなし打刻の承認・却下の結果（count = 処理できた打刻の件数） */
export interface PunchReviewState {
  error: string | null;
  success: boolean;
  count: number;
}

/** 承認待ちのQRなし打刻 */
export interface PendingPunchRow {
  id: string;
  userId: string;
  userName: string;
  employeeCode: string;
  departmentName: string | null;
  date: string;
  type: string; // "IN" | "OUT" | "OUT_START" | "OUT_END"
  time: string;
  /** 打刻した場所と所属店舗の距離（m）。位置情報が取れない・店舗の座標が未設定なら null */
  distanceMeters: number | null;
  reason: string | null;
}

export interface CorrectionsPageResponse {
  pending: ReviewRow[];
  resolved: ResolvedRow[];
  pendingPunches: PendingPunchRow[];
}
