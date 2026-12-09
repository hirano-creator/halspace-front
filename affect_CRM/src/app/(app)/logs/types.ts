export interface AuditLogItem {
  id: string;
  /** "2026-12-09"（JST） */
  date: string;
  /** "14:20"（JST） */
  time: string;
  action: string;
  actionLabel: string;
  /** 削除・ログイン失敗・CSV 出力など、目立たせる操作か */
  notable: boolean;
  /** 操作した人。null はホームページからの操作か、削除されたスタッフ */
  staffName: string | null;
  /** 操作の対象。表示時に引き直すので、消えたものは「削除済み」になる */
  target: { label: string; href: string | null } | null;
  detail: string | null;
}

export interface AuditLogListResponse {
  logs: AuditLogItem[];
  /** 続きがあるときだけ入る。次の取得で cursor に渡す */
  nextCursor: string | null;
  /** 絞り込み用のスタッフ一覧（無効のスタッフも含む） */
  staffs: { id: string; name: string; isActive: boolean }[];
}
