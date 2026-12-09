// 操作ログ（AuditLog）の操作名と表示名
//
// 画面（クライアント）と API の両方から import するので、prisma を読み込まないこと。
// 操作名は "対象.動作" の形にそろえる。分類（絞り込み）は前半の「対象」で決まる。

export const AUDIT_ACTION_LABELS = {
  "auth.login": "ログイン",
  "auth.login_failed": "ログインに失敗",

  "customer.create": "顧客を登録",
  "customer.update": "顧客を編集",
  "customer.delete": "顧客を削除",

  "visit.create": "来店を登録",
  "visit.update": "来店を編集",
  "visit.delete": "来店を削除",

  "purchase.create": "購入を登録",
  "purchase.delete": "購入を削除",

  "followup.create": "フォローを登録",
  "followup.update": "フォローを更新",
  "followup.delete": "フォローを削除",

  "reservation.create": "予約を登録",
  "reservation.update": "予約の状態を変更",
  "attendance.create": "スクール参加を登録",
  "attendance.update": "スクール評価を記入",
  "attendance.delete": "スクール参加を削除",
  "session.create": "開催枠を作成",
  "session.update": "開催枠を変更",
  "session.delete": "開催枠を削除",
  "course.create": "コースを登録",
  "course.update": "コースを編集",
  "course.delete": "コースを無効化",

  "product.create": "商品を登録",
  "product.update": "商品を編集",
  "product.delete": "商品を無効化",
  "tag.create": "タグを登録",
  "tag.update": "タグを編集",
  "tag.delete": "タグを削除",
  "master.create": "選択肢を追加",
  "master.update": "選択肢を編集",
  "master.delete": "選択肢を無効化",

  "staff.create": "スタッフを追加",
  "staff.update": "スタッフを編集",
  "staff.delete": "スタッフを削除",

  "export.csv": "CSV を出力",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTION_LABELS;

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Record<string, string>)[action] ?? action;
}

/** ログ画面の絞り込み。prefixes に前方一致する操作をまとめて出す */
export const AUDIT_CATEGORIES = [
  { key: "customer", label: "顧客", prefixes: ["customer."] },
  { key: "visit", label: "来店", prefixes: ["visit."] },
  { key: "purchase", label: "購入", prefixes: ["purchase."] },
  { key: "school", label: "スクール・予約", prefixes: ["reservation.", "attendance.", "session.", "course."] },
  { key: "followup", label: "フォロー", prefixes: ["followup."] },
  { key: "master", label: "商品・マスタ", prefixes: ["product.", "tag.", "master."] },
  { key: "staff", label: "スタッフ", prefixes: ["staff."] },
  { key: "auth", label: "ログイン", prefixes: ["auth."] },
  { key: "export", label: "CSV 出力", prefixes: ["export."] },
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number]["key"];

/** 注意して見てほしい操作（削除・失敗・持ち出し） */
export function isNotableAction(action: string): boolean {
  return action.endsWith(".delete") || action === "auth.login_failed" || action === "export.csv";
}
