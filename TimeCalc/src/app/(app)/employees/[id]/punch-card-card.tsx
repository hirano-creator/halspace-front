"use client";

// 打刻カード（スマホのない人がキオスクでかざす）の登録・解除。
// 「カードを登録」を押してから、キオスクと同じ機種のカードリーダーにカードをかざす。

import { useState } from "react";
import { apiFetch } from "@/lib/auth/api-fetch";
import { Card } from "@/components/ui";
import { useCardReader } from "@/components/card-reader";
import type { EmployeeDetailResponse } from "./types";

export function PunchCardCard({
  userId,
  name,
  card,
  onChanged,
}: {
  userId: string;
  name: string;
  card: EmployeeDetailResponse["punchCard"];
  onChanged: () => void;
}) {
  const [waiting, setWaiting] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function register(code: string) {
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/employees/${userId}/punch-card`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "登録に失敗しました");
        return;
      }
      setWaiting(false);
      setDone(true);
      onChanged();
    } finally {
      setPending(false);
    }
  }

  async function revoke() {
    if (!confirm(`${name}さんの打刻カードを解除しますか？\nそのカードでは打刻できなくなります。`)) return;
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/employees/${userId}/punch-card`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "解除に失敗しました");
        return;
      }
      setDone(false);
      onChanged();
    } finally {
      setPending(false);
    }
  }

  useCardReader(waiting && !pending, (code) => void register(code));

  return (
    <Card className="mt-6 print:hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <h2 className="font-semibold text-muted">打刻カード</h2>
        {card ? (
          <>
            <span>番号の末尾 {card.codeTail}</span>
            <span className="text-xs text-muted">
              登録 {card.createdAtLabel}・最後に使用 {card.lastUsedAtLabel ?? "なし"}
            </span>
          </>
        ) : (
          <span className="text-xs text-muted">未登録（スマホのない方が、店舗の端末にかざして打刻するためのカード）</span>
        )}
        <div className="ml-auto flex gap-3">
          {!waiting && (
            <button
              type="button"
              onClick={() => {
                setWaiting(true);
                setDone(false);
                setError(null);
              }}
              disabled={pending}
              className="text-xs text-primary hover:underline disabled:opacity-50"
            >
              {card ? "別のカードに替える" : "カードを登録"}
            </button>
          )}
          {card && !waiting && (
            <button
              type="button"
              onClick={() => void revoke()}
              disabled={pending}
              className="text-xs text-red-500 hover:underline disabled:opacity-50"
            >
              カードを解除
            </button>
          )}
        </div>
      </div>
      {waiting && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border-2 border-dashed border-primary/40 bg-primary/5 px-4 py-3 text-sm">
          <span className="font-semibold">
            {pending ? "登録しています..." : `${name}さんのカードを、カードリーダーにかざしてください`}
          </span>
          <span className="text-xs text-muted">店舗の端末と同じ機種のリーダーを使ってください</span>
          <button type="button" onClick={() => setWaiting(false)} className="ml-auto text-xs text-muted underline">
            やめる
          </button>
        </div>
      )}
      {done && <p className="mt-2 text-sm text-emerald-700">カードを登録しました</p>}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  );
}
