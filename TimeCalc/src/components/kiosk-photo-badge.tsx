"use client";

// 写真つき打刻のバッジ。押すと、その日の打刻と撮影写真をモーダルで表示する。
// - 「📷 店舗端末」: スマホを忘れたスタッフが店舗タブレット（キオスク）で打刻した日
// - 「🤳 自撮り」: QRを使えないときに、自分のスマホでGPS＋自撮り打刻した日
// - 「🪪 カード」: スマホのないスタッフが、店舗の端末に打刻カードをかざして打刻した日
// - 「📶 後から送信」: タグにかざしたが通信できず、スマホに控えて後から送った打刻のある日（写真なし）
// 写真APIは Bearer 認証なので <img src> に直接URLは渡せず、apiFetch で取得して blob URL で表示する。

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/auth/api-fetch";
import { CLOCK_EVENT_LABELS, type ClockEventType } from "@/lib/attendance/clock";

export interface KioskPunchInfo {
  eventId: string;
  type: ClockEventType;
  time: string;
  hasPhoto: boolean;
  /** KIOSK=店舗端末 / SELFIE=自撮り打刻 / CARD=カード打刻 / NFC_DELAYED=後から送信（省略時は店舗端末） */
  via?: "KIOSK" | "SELFIE" | "CARD" | "NFC_DELAYED";
  /** 後から送信の打刻が届いた日時（ISO） */
  delayedSentAt?: string;
  /** 自撮り打刻の店舗からの距離（m） */
  distanceMeters?: number | null;
}

const BADGE_KINDS = {
  KIOSK: {
    label: "📷 店舗端末",
    title: "店舗端末での打刻",
    tooltip: "スマホを忘れて店舗の端末で打刻した日です。押すと写真を確認できます",
    className: "bg-sky-100 text-sky-700 hover:bg-sky-200",
  },
  SELFIE: {
    label: "🤳 自撮り",
    title: "自撮り打刻",
    tooltip: "QRを使えないときに、自分のスマホで位置情報と顔写真をつけて打刻した日です。押すと写真を確認できます",
    className: "bg-teal-100 text-teal-700 hover:bg-teal-200",
  },
  CARD: {
    label: "🪪 カード",
    title: "カード打刻",
    tooltip: "店舗の端末に打刻カードをかざして打刻した日です。押すと写真を確認できます",
    className: "bg-indigo-100 text-indigo-700 hover:bg-indigo-200",
  },
  NFC_DELAYED: {
    label: "📶 後から送信",
    title: "後から送信した打刻",
    tooltip:
      "タグにかざしたときに通信できず、スマホに控えて後から送った打刻のある日です。時刻はスマホの時計によるものです",
    className: "bg-amber-100 text-amber-800 hover:bg-amber-200",
  },
} as const;

function formatSentAt(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function KioskPhoto({ eventId }: { eventId: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    apiFetch(`/api/clock-events/${eventId}/photo`)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "写真を表示できませんでした");
        }
        const blob = await res.blob();
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "写真を表示できませんでした");
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [eventId]);

  if (error) return <p className="text-sm text-muted">{error}</p>;
  if (!src) return <p className="text-sm text-muted">読み込み中...</p>;
  // blob URL のため next/image は使えない
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="打刻時の写真" className="max-h-72 w-auto rounded-lg border border-border" />;
}

export function KioskPhotoBadge({ punches, dateLabel }: { punches: KioskPunchInfo[]; dateLabel: string }) {
  const kiosk = punches.filter((p) => (p.via ?? "KIOSK") === "KIOSK");
  return (
    <>
      <PhotoBadge kind="KIOSK" punches={kiosk} dateLabel={dateLabel} />
      {(["SELFIE", "CARD", "NFC_DELAYED"] as const).map((kind) => (
        <PhotoBadge key={kind} kind={kind} punches={punches.filter((p) => p.via === kind)} dateLabel={dateLabel} />
      ))}
    </>
  );
}

function PhotoBadge({
  kind,
  punches,
  dateLabel,
}: {
  kind: keyof typeof BADGE_KINDS;
  punches: KioskPunchInfo[];
  dateLabel: string;
}) {
  const [open, setOpen] = useState(false);
  if (punches.length === 0) return null;
  const meta = BADGE_KINDS[kind];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium print:hidden ${meta.className}`}
        title={meta.tooltip}
      >
        {meta.label}
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 print:hidden"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">
                {dateLabel} {meta.title}
              </h2>
              <button type="button" onClick={() => setOpen(false)} className="text-sm text-primary underline">
                閉じる
              </button>
            </div>
            <ul className="space-y-4">
              {punches.map((p) => (
                <li key={p.eventId}>
                  <p className="mb-1 text-sm font-medium">
                    {CLOCK_EVENT_LABELS[p.type]} {p.time}
                    {p.distanceMeters != null && (
                      <span className="ml-2 text-xs font-normal text-muted">
                        店舗から約{Math.round(p.distanceMeters)}m
                      </span>
                    )}
                  </p>
                  {p.via === "NFC_DELAYED" ? (
                    <p className="text-sm text-muted">
                      タグにかざした時刻（スマホの時計）です。通信できなかったため
                      {p.delayedSentAt ? ` ${formatSentAt(p.delayedSentAt)} に` : "後から"}送信されました。
                    </p>
                  ) : p.hasPhoto ? (
                    <KioskPhoto eventId={p.eventId} />
                  ) : (
                    <p className="text-sm text-muted">写真なし（保存に失敗しました）</p>
                  )}
                </li>
              ))}
            </ul>
            {kind !== "NFC_DELAYED" && <p className="mt-4 text-xs text-muted">写真は撮影から90日で自動削除されます。</p>}
          </div>
        </div>
      )}
    </>
  );
}
