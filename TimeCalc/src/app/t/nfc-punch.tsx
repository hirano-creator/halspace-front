"use client";

// NFCタグ打刻の画面
// 端末キーがあれば、開いた瞬間に打刻して結果を大きく出す。なければ初回だけログインして端末を登録し、
// 同じ読み取り（e, c）でそのまま打刻する。タグの読み取りは1回しか使えないので、終わったらURLから外す。
// 通信できなかったときは読み取りをスマホに控え（lib/nfc/offline-queue.ts）、次にかざしたときに先に送る。

import { useCallback, useEffect, useRef, useState } from "react";
import { inputClass, labelClass } from "@/components/ui";
import {
  DEVICE_KEY_STORAGE,
  enqueueTap,
  flushNfcQueue,
  readDeviceKey,
  readQueue,
  sendTap,
  tapTimeLabel,
  type FlushedTap,
} from "@/lib/nfc/offline-queue";
import type { NfcDeviceResponse, NfcPunchResponse, NfcTagRegisterResponse } from "./types";

type View =
  | { kind: "noTag" }
  | { kind: "sending" }
  | { kind: "login"; notice: string | null }
  | { kind: "result"; result: NfcPunchResponse }
  | { kind: "registered"; label: string; departmentName: string }
  /** 通信できなかったので控えた */
  | { kind: "queued"; time: string; saved: boolean };

export function NfcPunch({ e, c }: { e: string; c: string }) {
  const [view, setView] = useState<View>(() => (e && c ? { kind: "sending" } : { kind: "noTag" }));
  const started = useRef(false);
  /** かざした時刻（この画面が開いた時刻）。控えるときに使う */
  const tappedAt = useRef(new Date().toISOString());
  const [flushed, setFlushed] = useState<FlushedTap[]>([]);

  const punch = useCallback(
    async (extra: { force?: boolean; confirm?: boolean } = {}) => {
      const deviceKey = readDeviceKey();
      if (!deviceKey) {
        setView({ kind: "login", notice: null });
        return;
      }
      setView({ kind: "sending" });

      // 前に控えた読み取りがあれば、かざした順を守るために先に送る
      if (readQueue().length > 0) {
        const f = await flushNfcQueue(deviceKey);
        if (f.sent.length > 0) setFlushed((prev) => [...prev, ...f.sent]);
        if (f.deviceInvalid) {
          localStorage.removeItem(DEVICE_KEY_STORAGE);
          setView({ kind: "login", notice: "この端末の登録が解除されています。もう一度ログインしてください" });
          return;
        }
      }

      const sent = await sendTap({ e, c, deviceKey, force: extra.force, confirm: extra.confirm });
      if (!sent) {
        if (extra.force || extra.confirm) {
          setView({
            kind: "result",
            result: { status: "error", error: "通信に失敗しました。電波の良い場所で、もう一度タグにかざしてください" },
          });
          return;
        }
        const tap = { e, c, tappedAt: tappedAt.current };
        const saved = enqueueTap(tap);
        if (saved) window.history.replaceState(null, "", "/t");
        setView({ kind: "queued", time: tapTimeLabel(tap), saved });
        return;
      }
      const result = sent.body;
      if (result.status === "deviceInvalid") {
        localStorage.removeItem(DEVICE_KEY_STORAGE);
        setView({ kind: "login", notice: "この端末の登録が解除されています。もう一度ログインしてください" });
        return;
      }
      // 打刻できたら読み取り内容をURLから外す（再読み込みで「使用済み」と出さないように）
      if (result.status === "punched") window.history.replaceState(null, "", "/t");
      setView({ kind: "result", result });
    },
    [e, c],
  );

  useEffect(() => {
    if (started.current || !e || !c) return;
    started.current = true;
    void punch();
  }, [e, c, punch]);

  return (
    <main className="flex min-h-dvh flex-1 flex-col bg-gray-50">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 py-8">
        <p className="mb-6 text-center text-sm font-semibold tracking-wider text-primary">TimeCalc タグで打刻</p>
        {flushed.length > 0 && <FlushedList items={flushed} />}
        {view.kind === "queued" && (
          <Panel className={view.saved ? "border-2 border-amber-400" : ""}>
            {view.saved ? (
              <>
                <p className="text-lg font-semibold text-amber-700">通信できないので控えました</p>
                <p className="mt-3 font-mono text-3xl font-semibold tabular-nums">{view.time.split(" ")[1]}</p>
                <p className="mt-3 text-sm">
                  かざした時刻をこのスマホに控えました。次にタグにかざしたときや、TimeCalc の打刻画面を開いたときに、自動で送ります。
                </p>
                <p className="mt-3 text-xs text-muted">この画面は閉じてかまいません。24時間以内に送れなかったときは、「QRコードが読めないとき」から申請してください。</p>
              </>
            ) : (
              <>
                <p className="text-lg font-semibold text-red-600">打刻できませんでした</p>
                <p className="mt-2 text-sm">通信できず、このスマホに控えることもできませんでした。電波の良い場所で、もう一度タグにかざしてください。</p>
              </>
            )}
          </Panel>
        )}
        {view.kind === "noTag" && (
          <Panel>
            <p className="text-lg font-semibold">タグにスマホをかざしてください</p>
            <p className="mt-2 text-sm text-muted">
              店舗に貼ってある打刻用のタグに、スマホの上の方をかざすと、この画面が開いて打刻されます。
            </p>
          </Panel>
        )}
        {view.kind === "sending" && (
          <Panel>
            <p className="py-6 text-center text-lg text-muted">打刻しています...</p>
          </Panel>
        )}
        {view.kind === "login" && (
          <LoginForm
            notice={view.notice}
            onRegistered={() => void punch()}
          />
        )}
        {view.kind === "result" && (
          <ResultView
            result={view.result}
            e={e}
            c={c}
            onForce={() => void punch({ force: true })}
            onConfirmOut={() => void punch({ confirm: true })}
            onRegistered={(label, departmentName) => setView({ kind: "registered", label, departmentName })}
          />
        )}
        {view.kind === "registered" && (
          <Panel>
            <p className="text-lg font-semibold text-emerald-700">タグを登録しました</p>
            <p className="mt-2 text-sm">
              {view.departmentName}・{view.label}
            </p>
            <p className="mt-3 text-sm text-muted">次にかざしたときから、このタグで打刻できます。</p>
          </Panel>
        )}
      </div>
    </main>
  );
}

/** 控えていた打刻を送った結果 */
function FlushedList({ items }: { items: FlushedTap[] }) {
  return (
    <section className="mb-4 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <p className="font-semibold">控えていた打刻を送りました</p>
      <ul className="mt-2 space-y-1">
        {items.map(({ tap, result }) => (
          <li key={tap.e} className={result.status === "punched" || result.status === "recent" ? "" : "text-red-600"}>
            <span className="font-mono tabular-nums">{tapTimeLabel(tap)}</span>
            {"　"}
            {result.status === "punched"
              ? `${result.punchedLabel}を記録しました`
              : result.status === "recent"
                ? "打刻済みでした"
                : result.status === "error" || result.status === "deviceInvalid"
                  ? result.error
                  : "送れませんでした。「QRコードが読めないとき」から申請してください"}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-2xl bg-white p-6 shadow-sm ${className}`}>{children}</section>;
}

/** 初回だけのログイン → 打刻用端末の登録 */
function LoginForm({ notice, onRegistered }: { notice: string | null; onRegistered: () => void }) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setError(null);
    setPending(true);
    try {
      const loginRes = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      });
      const login = (await loginRes.json()) as { token?: string; error?: string };
      if (!login.token) {
        setError(login.error ?? "ログインできませんでした");
        return;
      }
      const devRes = await fetch("/api/nfc/devices", {
        method: "POST",
        headers: { authorization: `Bearer ${login.token}` },
      });
      const dev = (await devRes.json()) as NfcDeviceResponse & { code?: string };
      if (dev.code === "PASSWORD_CHANGE_REQUIRED") {
        setError("最初のパスワード変更がまだです。TimeCalcのアプリでパスワードを変更してから、もう一度タグにかざしてください");
        return;
      }
      if (!dev.ok) {
        setError(dev.error ?? "端末の登録に失敗しました");
        return;
      }
      localStorage.setItem(DEVICE_KEY_STORAGE, dev.deviceKey);
      onRegistered();
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setPending(false);
    }
  }

  return (
    <Panel>
      <p className="text-lg font-semibold">はじめに、この端末を登録します</p>
      <p className="mt-2 text-sm text-muted">
        最初の1回だけ、TimeCalcのログイン情報を入力してください。次からはタグにかざすだけで打刻できます。
      </p>
      {notice && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{notice}</p>}
      <form onSubmit={submit} className="mt-4 space-y-3">
        <div>
          <label className={labelClass} htmlFor="nfc-id">
            社員番号またはメールアドレス
          </label>
          <input
            id="nfc-id"
            className={inputClass}
            value={identifier}
            onChange={(ev) => setIdentifier(ev.target.value)}
            autoComplete="username"
            required
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="nfc-pw">
            パスワード
          </label>
          <input
            id="nfc-pw"
            type="password"
            className={inputClass}
            value={password}
            onChange={(ev) => setPassword(ev.target.value)}
            autoComplete="current-password"
            required
          />
        </div>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={pending}
          className="flex min-h-12 w-full items-center justify-center rounded-xl bg-primary text-base font-semibold text-white disabled:opacity-50"
        >
          {pending ? "登録しています..." : "登録して打刻する"}
        </button>
      </form>
      <p className="mt-4 text-xs leading-relaxed text-muted">
        登録できる端末は1人1台です。別のスマホで登録すると、前のスマホでは打刻できなくなります。
        長くお休みした後などは、もう一度ログインが必要になることがあります。
      </p>
    </Panel>
  );
}

const RESULT_COLORS: Record<string, string> = {
  出勤: "bg-emerald-600",
  退勤: "bg-violet-600",
};

function ResultView({
  result,
  e,
  c,
  onForce,
  onConfirmOut,
  onRegistered,
}: {
  result: NfcPunchResponse;
  e: string;
  c: string;
  onForce: () => void;
  onConfirmOut: () => void;
  onRegistered: (label: string, departmentName: string) => void;
}) {
  switch (result.status) {
    case "punched":
      return (
        <section className={`rounded-2xl p-8 text-center text-white shadow-sm ${RESULT_COLORS[result.punchedLabel] ?? "bg-primary"}`}>
          <p className="text-sm opacity-90">
            {result.userName}さん・{result.departmentName}
          </p>
          <p className="mt-4 text-5xl font-black">{result.punchedLabel}</p>
          <p className="mt-2 font-mono text-4xl font-semibold tabular-nums">{result.punchedTime}</p>
          <p className="mt-4 text-base">を記録しました</p>
          {result.lateMinutes > 0 && (
            <p className="mt-4 rounded-lg bg-white/20 px-3 py-2 text-sm">
              始業時刻より{result.lateMinutes}分遅い打刻です。遅刻理由はマイページから記入できます
            </p>
          )}
          <p className="mt-6 text-xs opacity-80">この画面は閉じてかまいません</p>
        </section>
      );
    case "recent":
      return (
        <Panel>
          <p className="text-lg font-semibold">さっき打刻したばかりです</p>
          <p className="mt-2 text-sm">
            {result.userName}さんは
            <span className="mx-1 font-semibold">
              {result.punchedLabel} {result.punchedTime}
            </span>
            を記録済みです。
          </p>
          <p className="mt-2 text-sm text-muted">間違えて2回かざした場合は、このまま閉じてください。</p>
          <button
            type="button"
            onClick={onForce}
            className="mt-5 flex min-h-12 w-full items-center justify-center rounded-xl border border-border bg-white text-base font-semibold"
          >
            もう一度打刻する
          </button>
        </Panel>
      );
    case "confirmOut":
      return (
        <Panel>
          <p className="text-lg font-semibold">外出中です</p>
          <p className="mt-2 text-sm">
            {result.userName}さんは外出中になっています。このまま退勤しますか？
          </p>
          <p className="mt-2 text-sm text-muted">外出から戻っただけなら、アプリの打刻画面で「戻り」を押してください。</p>
          <button
            type="button"
            onClick={onConfirmOut}
            className="mt-5 flex min-h-12 w-full items-center justify-center rounded-xl bg-violet-600 text-base font-semibold text-white"
          >
            退勤する
          </button>
        </Panel>
      );
    case "unregistered":
      return result.canRegister ? (
        <RegisterTag result={result} e={e} c={c} onRegistered={onRegistered} />
      ) : (
        <Panel>
          <p className="text-lg font-semibold">このタグはまだ使えません</p>
          <p className="mt-2 text-sm text-muted">打刻用に登録されていないタグです。管理者に確認してください。</p>
        </Panel>
      );
    case "error":
    case "deviceInvalid":
      return (
        <Panel>
          <p className="text-lg font-semibold text-red-600">打刻できませんでした</p>
          <p className="mt-2 text-sm">{result.error}</p>
          <p className="mt-3 text-xs text-muted">
            続けて打刻できないときは、アプリの打刻画面（QR・自撮り・「QRコードが読めないとき」）をお使いください。
          </p>
        </Panel>
      );
  }
}

/** 管理者が未登録のタグにかざしたとき: 部署と貼る場所を決めて登録する */
function RegisterTag({
  result,
  e,
  c,
  onRegistered,
}: {
  result: Extract<NfcPunchResponse, { status: "unregistered" }>;
  e: string;
  c: string;
  onRegistered: (label: string, departmentName: string) => void;
}) {
  const [departmentId, setDepartmentId] = useState(result.departments[0]?.id ?? "");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData();
    form.set("e", e);
    form.set("c", c);
    form.set("deviceKey", readDeviceKey() ?? "");
    form.set("departmentId", departmentId);
    form.set("label", label);
    try {
      const res = await fetch("/api/nfc/tags", { method: "POST", body: form });
      const body = (await res.json()) as NfcTagRegisterResponse;
      if (body.ok) {
        window.history.replaceState(null, "", "/t");
        onRegistered(body.label, body.departmentName);
      } else {
        setError(body.error);
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setPending(false);
    }
  }

  return (
    <Panel>
      <p className="text-lg font-semibold">未登録のタグです</p>
      <p className="mt-2 text-sm text-muted">
        管理者の端末でかざしたので、このタグを打刻用に登録できます。（タグ番号 {result.uid}）
      </p>
      <form onSubmit={submit} className="mt-4 space-y-3">
        <div>
          <label className={labelClass} htmlFor="tag-dept">
            部署（店舗・工場）
          </label>
          <select
            id="tag-dept"
            className={inputClass}
            value={departmentId}
            onChange={(ev) => setDepartmentId(ev.target.value)}
            required
          >
            {result.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="tag-label">
            貼る場所
          </label>
          <input
            id="tag-label"
            className={inputClass}
            value={label}
            onChange={(ev) => setLabel(ev.target.value)}
            placeholder="例: 正面入口・更衣室前"
            maxLength={50}
            required
          />
        </div>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={pending || !departmentId}
          className="flex min-h-12 w-full items-center justify-center rounded-xl bg-primary text-base font-semibold text-white disabled:opacity-50"
        >
          {pending ? "登録しています..." : "このタグを登録する"}
        </button>
      </form>
    </Panel>
  );
}
