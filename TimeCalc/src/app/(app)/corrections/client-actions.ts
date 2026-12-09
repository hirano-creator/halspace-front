// 修正申請の承認・却下フォームから呼ぶクライアント側アクション
// 旧Server Action(corrections/actions.ts)を、Bearerトークン付きfetchでRoute Handlerを叩く形に置き換えたもの。

import { apiFetch } from "@/lib/auth/api-fetch";
import type { PunchReviewState, ReviewState } from "./types";

export async function approveCorrectionAction(
  _prev: ReviewState,
  formData: FormData,
): Promise<ReviewState> {
  const id = String(formData.get("id") ?? "");
  const res = await apiFetch(`/api/corrections/${id}/approve`, { method: "POST", body: formData });
  return res.json();
}

export async function rejectCorrectionAction(
  _prev: ReviewState,
  formData: FormData,
): Promise<ReviewState> {
  const id = String(formData.get("id") ?? "");
  const res = await apiFetch(`/api/corrections/${id}/reject`, { method: "POST", body: formData });
  return res.json();
}

/** QRなし打刻の承認（id を複数入れるとまとめて承認） */
export async function approvePunchesAction(
  _prev: PunchReviewState,
  formData: FormData,
): Promise<PunchReviewState> {
  const res = await apiFetch("/api/clock-events/approve", { method: "POST", body: formData });
  return res.json();
}

/** QRなし打刻の却下（打刻は削除され、修正履歴に残る） */
export async function rejectPunchAction(
  _prev: PunchReviewState,
  formData: FormData,
): Promise<PunchReviewState> {
  const id = String(formData.get("id") ?? "");
  const res = await apiFetch(`/api/clock-events/${id}/reject`, { method: "POST", body: formData });
  return res.json();
}
