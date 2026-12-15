"use client";

// キーボード入力型の USB ICカードリーダー（カードをかざすと番号＋Enter を打つもの）を受ける部品。
// キオスクのカード打刻と、社員詳細でのカード登録で使う。
// 日本語入力がオンでも化けないように、文字は e.key ではなく e.code（キーの物理位置）から決める。

import { useEffect, useRef } from "react";

/** カードリーダー（キーボード入力型）の打鍵とみなす間隔。人の手ではこれより速く続けて打てない */
const CARD_KEY_GAP_MS = 50;
const CARD_MIN_LENGTH = 4;

/** キーの物理位置から文字を得る（日本語入力がオンでも化けないように e.key ではなく e.code を使う） */
export function charOfKeyCode(code: string): string | null {
  let m = /^Digit([0-9])$/.exec(code) ?? /^Numpad([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Key([A-Z])$/.exec(code);
  return m ? m[1] : null;
}

/**
 * キーボード入力型のICカードリーダーを受ける。カード番号＋Enter が人の手より速く打たれたら onCard を呼ぶ。
 * enabled の間だけ動く（名前を選ぶ画面だけ）。
 */
export function useCardReader(enabled: boolean, onCard: (code: string) => void) {
  const onCardRef = useRef(onCard);
  useEffect(() => {
    onCardRef.current = onCard;
  });
  useEffect(() => {
    if (!enabled) return;
    let buf = "";
    let last = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      const now = performance.now();
      const gap = now - last;
      if (e.code === "Enter" || e.code === "NumpadEnter") {
        // 番号の各桁が人の手より速く続き、Enter もすぐ来たときだけカードとみなす
        if (buf.length >= CARD_MIN_LENGTH && gap <= CARD_KEY_GAP_MS * 4) {
          e.preventDefault();
          e.stopPropagation();
          const code = buf;
          buf = "";
          onCardRef.current(code);
        }
        buf = "";
        return;
      }
      const ch = charOfKeyCode(e.code);
      if (!ch) return;
      if (buf === "" || gap > CARD_KEY_GAP_MS) {
        buf = ch;
      } else {
        buf += ch;
      }
      last = now;
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}
