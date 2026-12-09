// 操作ログの書き込み
//
// 「誰が・いつ・何をしたか」だけを残す。氏名・電話・メール・住所などの個人情報は
// detail に入れない（対象は targetType + targetId で指し、表示時にその都度引く）。
// 閲覧は管理者のみ（権限 log.view、/api/audit-logs）。

import { prisma } from "@/lib/db";
import type { AuditAction } from "@/lib/audit-actions";

export interface AuditEntry {
  /** 操作した人。ホームページからの予約など、ログインしていない操作は null */
  staffId: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  /** 補足（個人情報は入れない） */
  detail?: string | null;
}

/**
 * 操作ログを 1 件書く。
 * 書き込みに失敗しても本来の操作は成功として返す。ここで 500 にすると、
 * 保存できているのに「失敗した」と見えて押し直され、二重登録になるため。
 */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        staffId: entry.staffId,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        detail: entry.detail ?? null,
      },
    });
  } catch {
    // 上記の理由で握りつぶす
  }
}
