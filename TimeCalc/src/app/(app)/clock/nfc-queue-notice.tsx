"use client";

// NFCタグ打刻で通信できずに控えた打刻を、打刻画面を開いたときに送る（lib/nfc/offline-queue.ts）
// 控えがなければ何も表示しない。

import { useEffect, useRef, useState } from "react";
import { flushNfcQueue, readDeviceKey, readQueue, tapTimeLabel, type FlushedTap } from "@/lib/nfc/offline-queue";

export function NfcQueueNotice({ onSent }: { onSent: () => void }) {
  const [sent, setSent] = useState<FlushedTap[]>([]);
  const [remaining, setRemaining] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const deviceKey = readDeviceKey();
    if (!deviceKey || readQueue().length === 0) return;
    void flushNfcQueue(deviceKey).then((r) => {
      setSent(r.sent);
      setRemaining(r.remaining);
      if (r.sent.length > 0) onSent();
    });
  }, [onSent]);

  if (sent.length === 0 && remaining === 0) return null;
  return (
    <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-sm text-amber-900">
      {sent.length > 0 && (
        <>
          <p className="font-semibold">タグで控えていた打刻を送りました</p>
          <ul className="mt-1 space-y-0.5">
            {sent.map(({ tap, result }) => (
              <li key={tap.e} className={result.status === "punched" || result.status === "recent" ? "" : "text-red-600"}>
                <span className="font-mono tabular-nums">{tapTimeLabel(tap)}</span>
                {"　"}
                {result.status === "punched"
                  ? `${result.punchedLabel}を記録しました`
                  : result.status === "recent"
                    ? "打刻済みでした"
                    : "error" in result
                      ? result.error
                      : "送れませんでした"}
              </li>
            ))}
          </ul>
        </>
      )}
      {remaining > 0 && <p className="mt-1">まだ送れていない控えが{remaining}件あります（通信できるようになったら送ります）</p>}
    </div>
  );
}
