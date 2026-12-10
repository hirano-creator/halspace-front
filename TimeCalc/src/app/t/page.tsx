// NFCタグ打刻の画面（ログイン不要。タグにスマホをかざすとブラウザでこのURLが開く）
// URL: /t?e=<暗号化したUIDとカウンター>&c=<MAC>（タグが読み取りのたびに書き換える）
// 端末キー（初回だけログインして発行）で本人を確かめ、そのまま自動で打刻する。

import type { Metadata } from "next";
import { NfcPunch } from "./nfc-punch";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "タグで打刻 | TimeCalc",
  robots: { index: false, follow: false },
};

export default async function NfcPunchPage({
  searchParams,
}: {
  searchParams: Promise<{ e?: string | string[]; c?: string | string[] }>;
}) {
  const { e, c } = await searchParams;
  return <NfcPunch e={typeof e === "string" ? e : ""} c={typeof c === "string" ? c : ""} />;
}
