// 打刻カード（スマホのない人がキオスクでかざす）
//
// 入口の端末にキーボード入力型の USB ICカードリーダーをつなぐと、カードをかざしたときに
// カード番号＋Enter が打ち込まれる。その番号（code）で本人を見分ける。
// 番号の書き方（10進/16進・桁数）はリーダーの機種で違うので、登録とキオスクは同じ機種のリーダーで行う。
// 有効なカードは1人1枚（登録し直すと古いカードは revokedAt を入れて無効）。

import { prisma } from "@/lib/db";

/** リーダーが打つ番号の正規化（英数字だけ・大文字）。使えない形なら null */
export function normalizeCardCode(raw: string): string | null {
  const code = raw.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  return code.length >= 4 && code.length <= 32 ? code : null;
}

/** 有効なカードを番号から探す */
export function findActiveCard(code: string) {
  return prisma.punchCard.findFirst({ where: { code, revokedAt: null }, include: { user: true } });
}
