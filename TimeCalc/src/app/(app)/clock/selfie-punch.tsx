"use client";

// GPS＋自撮り打刻（QR必須のスタッフが、店舗のQRを使えないときに自分のスマホから打刻する）
// 種別を選ぶ → 位置情報の取得と前面カメラを同時に始める → 3秒数えて撮影 → 位置と写真を送る。
// 位置が店舗の許容半径の外ならサーバーが拒否する。普段は閉じておく。

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/auth/api-fetch";
import { captureJpeg } from "@/lib/photo/capture";
import { CLOCK_EVENT_LABELS, type ClockEventType } from "@/lib/attendance/clock";
import type { ClockStatusResponse, SelfiePunchState } from "./types";

const COUNTDOWN_SECONDS = 3;

type Step =
  | { kind: "closed" }
  | { kind: "choose" }
  | { kind: "camera"; type: ClockEventType; count: number }
  | { kind: "sending"; type: ClockEventType }
  | { kind: "done"; result: SelfiePunchState };

type Position = { lat: number; lng: number } | null;

/** 位置情報を1回取得する（取れなければ null。サーバー側で「位置情報が必要」と案内される） */
function locate(): Promise<Position> {
  if (!("geolocation" in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

const TYPE_BUTTONS: { type: ClockEventType; className: string; enabledBy: keyof ClockStatusResponse["status"] }[] = [
  { type: "IN", className: "border-emerald-600 bg-emerald-600 text-white", enabledBy: "canClockIn" },
  { type: "OUT", className: "border-primary bg-primary text-white", enabledBy: "canClockOut" },
  { type: "OUT_START", className: "border-amber-300 bg-amber-50 text-amber-700", enabledBy: "canOutStart" },
  { type: "OUT_END", className: "border-sky-300 bg-sky-50 text-sky-700", enabledBy: "canOutEnd" },
];

export function SelfiePunch({
  status,
  onPunched,
}: {
  status: ClockStatusResponse["status"];
  onPunched: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "closed" });
  const [message, setMessage] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
  }, []);

  // 画面を離れたらカメラを止める
  useEffect(() => stopCamera, [stopCamera]);

  const attachVideo = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    if (el && streamRef.current && el.srcObject !== streamRef.current) {
      el.srcObject = streamRef.current;
      void el.play().catch(() => {});
    }
  }, []);

  async function send(type: ClockEventType, photo: Blob, position: Position) {
    setStep({ kind: "sending", type });
    const form = new FormData();
    form.set("type", type);
    if (position) {
      form.set("lat", String(position.lat));
      form.set("lng", String(position.lng));
    }
    form.set("photo", photo, "photo.jpg");
    try {
      const res = await apiFetch("/api/clock/selfie-punch", { method: "POST", body: form });
      const result = (await res.json()) as SelfiePunchState;
      if (result.success) {
        setStep({ kind: "done", result });
        onPunched();
      } else {
        setStep({ kind: "choose" });
        setMessage(result.error ?? "打刻できませんでした");
      }
    } catch {
      setStep({ kind: "choose" });
      setMessage("通信に失敗しました。打刻されていない可能性があるので、本日の打刻を確認してください");
    }
  }

  async function start(type: ClockEventType) {
    setMessage(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMessage("この端末ではカメラを使えません");
      return;
    }
    // 位置情報はカメラの準備と並行して取る（撮り終わるころには取れていることが多い）
    const positionPromise = locate();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "user" } }, audio: false });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      setMessage(
        name === "NotAllowedError"
          ? "カメラの利用が許可されていません。ブラウザの設定でカメラを許可してください"
          : "カメラを起動できませんでした",
      );
      return;
    }
    streamRef.current = stream;
    setStep({ kind: "camera", type, count: COUNTDOWN_SECONDS });

    let remaining = COUNTDOWN_SECONDS;
    timerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setStep({ kind: "camera", type, count: remaining });
        return;
      }
      if (timerRef.current !== null) clearInterval(timerRef.current);
      timerRef.current = null;
      const video = videoRef.current;
      void (video ? captureJpeg(video) : Promise.resolve(null)).then(async (blob) => {
        stopCamera();
        if (!blob) {
          setStep({ kind: "choose" });
          setMessage("撮影できませんでした。もう一度お試しください");
          return;
        }
        setStep({ kind: "sending", type });
        void send(type, blob, await positionPromise);
      });
    }, 1000);
  }

  if (step.kind === "closed") {
    return (
      <button
        type="button"
        onClick={() => setStep({ kind: "choose" })}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-white px-4 py-3 text-sm font-medium hover:bg-gray-50"
      >
        📸 自撮りで打刻する（位置情報と顔写真）
      </button>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/60 p-3">
      <div className="text-sm text-sky-950">
        <p className="font-semibold">自撮りで打刻する</p>
        <p className="mt-1 text-xs leading-relaxed">
          店舗の近くにいるか位置情報で確かめ、顔写真を1枚撮って記録します（写真は90日で自動削除）。
        </p>
      </div>

      {step.kind === "choose" && (
        <div className="grid grid-cols-2 gap-3">
          {TYPE_BUTTONS.filter(
            (b) => b.type === "IN" || b.type === "OUT" || status.canOutStart || status.canOutEnd,
          ).map((b) => (
            <button
              key={b.type}
              type="button"
              onClick={() => void start(b.type)}
              disabled={!status[b.enabledBy]}
              className={`min-h-16 rounded-xl border text-base font-semibold transition disabled:cursor-not-allowed disabled:opacity-35 disabled:saturate-0 ${b.className}`}
            >
              {CLOCK_EVENT_LABELS[b.type]}
            </button>
          ))}
        </div>
      )}

      {step.kind === "camera" && (
        <div className="relative overflow-hidden rounded-xl bg-black">
          {/* 前面カメラは鏡写しの方が自然に見える（保存する写真は反転しない） */}
          <video ref={attachVideo} playsInline muted className="aspect-[3/4] w-full -scale-x-100 object-cover" />
          <div className="absolute inset-x-0 top-0 bg-black/40 px-3 py-2 text-center text-sm text-white">
            {CLOCK_EVENT_LABELS[step.type]}：顔を枠に入れてください
          </div>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-7xl font-black text-white drop-shadow-lg">{step.count}</span>
          </div>
        </div>
      )}

      {step.kind === "sending" && (
        <p className="py-6 text-center text-sm text-muted">
          {CLOCK_EVENT_LABELS[step.type]}を送信しています...（位置情報を確認中）
        </p>
      )}

      {step.kind === "done" && (
        <div className="rounded-lg bg-emerald-50 px-3 py-3 text-center text-emerald-700">
          <p>
            <span className="font-semibold">{step.result.punchedLabel}</span>
            <span className="mx-1 font-mono text-lg font-semibold tabular-nums">{step.result.punchedTime}</span>
            を記録しました
          </p>
          {step.result.photoFailed && (
            <p className="mt-1 text-xs text-amber-700">写真の保存に失敗しましたが、打刻は記録されています</p>
          )}
        </div>
      )}

      {message && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{message}</p>}

      {step.kind !== "camera" && step.kind !== "sending" && (
        <button
          type="button"
          onClick={() => {
            setStep({ kind: "closed" });
            setMessage(null);
          }}
          className="w-full text-center text-xs text-muted hover:underline"
        >
          閉じる
        </button>
      )}
    </div>
  );
}
