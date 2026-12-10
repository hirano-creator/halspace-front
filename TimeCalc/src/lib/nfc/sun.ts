// NTAG 424 DNA の SUN（Secure Unique NFC）メッセージの検証
//
// タグは読み取られるたびに、URL の中へ次の2つを書き込む（NXP AN12196）。
//   e = PICCData を SDMMetaReadKey で暗号化したもの（16バイト = hex 32文字）
//       復号すると [タグ(1)] [UID(7)] [読み取りカウンター(3, リトルエンディアン)] [詰め物]
//   c = UID とカウンターから作ったセッション鍵による CMAC（8バイト = hex 16文字）
// カウンターは読み取りごとに1ずつ増え、MAC は鍵を知らないと作れない。
// サーバーは「MAC が正しい」かつ「カウンターが前回より大きい」ことを確かめれば、
// 今まさにそのタグがスマホにかざされた（URLの使い回し・写真からの再現ではない）と分かる。
//
// 前提とするタグの設定: UIDミラーとカウンターミラーを暗号化PICCDataとして有効、
// SDMMACInputOffset = SDMMACOffset（MAC の入力は空）。手順は docs/nfc-setup.md。

import { createCipheriv, createDecipheriv, timingSafeEqual } from "node:crypto";

const ZERO_IV = Buffer.alloc(16);

function aesEcbEncrypt(key: Buffer, block: Buffer): Buffer {
  const c = createCipheriv("aes-128-ecb", key, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(block), c.final()]);
}

/** 1ビット左シフト（CMAC のサブ鍵生成用） */
function shiftLeft(b: Buffer): Buffer {
  const out = Buffer.alloc(b.length);
  for (let i = 0; i < b.length; i++) {
    out[i] = ((b[i] << 1) & 0xff) | (i + 1 < b.length ? b[i + 1] >> 7 : 0);
  }
  return out;
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** AES-128-CMAC（RFC 4493）。Node の crypto には無いため自前で実装する */
export function aesCmac(key: Buffer, message: Buffer): Buffer {
  const rb = Buffer.from("00000000000000000000000000000087", "hex");
  const l = aesEcbEncrypt(key, Buffer.alloc(16));
  const k1 = l[0] & 0x80 ? xor(shiftLeft(l), rb) : shiftLeft(l);
  const k2 = k1[0] & 0x80 ? xor(shiftLeft(k1), rb) : shiftLeft(k1);

  const blocks = Math.max(1, Math.ceil(message.length / 16));
  const complete = message.length > 0 && message.length % 16 === 0;
  let last: Buffer;
  if (complete) {
    last = xor(message.subarray((blocks - 1) * 16), k1);
  } else {
    const rest = message.subarray((blocks - 1) * 16);
    const padded = Buffer.alloc(16);
    rest.copy(padded);
    padded[rest.length] = 0x80;
    last = xor(padded, k2);
  }

  let x: Buffer = Buffer.alloc(16);
  for (let i = 0; i < blocks - 1; i++) {
    x = aesEcbEncrypt(key, xor(x, message.subarray(i * 16, i * 16 + 16)));
  }
  return aesEcbEncrypt(key, xor(x, last));
}

export interface SunReading {
  /** タグの UID（hex 大文字 14文字） */
  uid: string;
  /** 読み取りカウンター（かざすたびに1ずつ増える） */
  counter: number;
}

export type SunResult = { ok: true; reading: SunReading } | { ok: false; error: string };

const HEX32 = /^[0-9a-fA-F]{32}$/;
const HEX16 = /^[0-9a-fA-F]{16}$/;

/**
 * SUN メッセージ（URL の e と c）を検証し、UID とカウンターを返す。
 * カウンターの巻き戻し（使い回し）の判定は呼び出し側で、タグごとに保存した前回値と比べて行う。
 */
export function verifySun(e: string, c: string, metaKey: Buffer, fileKey: Buffer): SunResult {
  if (!HEX32.test(e) || !HEX16.test(c)) return { ok: false, error: "タグの読み取り内容が正しくありません" };

  const decipher = createDecipheriv("aes-128-cbc", metaKey, ZERO_IV);
  decipher.setAutoPadding(false);
  const picc = Buffer.concat([decipher.update(Buffer.from(e, "hex")), decipher.final()]);

  // 先頭1バイト: bit7=UIDあり, bit6=カウンターあり, 下位4ビット=UIDの長さ（NTAG 424 DNA は7）
  const tag = picc[0];
  if ((tag & 0xc0) !== 0xc0 || (tag & 0x0f) !== 7) {
    return { ok: false, error: "このタグは打刻用に設定されていません" };
  }
  const uid = picc.subarray(1, 8);
  const ctrBytes = picc.subarray(8, 11);
  const counter = ctrBytes[0] | (ctrBytes[1] << 8) | (ctrBytes[2] << 16);

  // セッションMAC鍵: SV2 = 3C C3 00 01 00 80 || UID || カウンター(LSB first)
  const sv2 = Buffer.concat([Buffer.from("3cc300010080", "hex"), uid, ctrBytes]);
  const sessionKey = aesCmac(fileKey, sv2);
  // MAC の入力は空。16バイトの CMAC のうち奇数番目（0始まり）の8バイトを使う（AN12196 の MACt）
  const full = aesCmac(sessionKey, Buffer.alloc(0));
  const mac = Buffer.from([1, 3, 5, 7, 9, 11, 13, 15].map((i) => full[i]));

  const given = Buffer.from(c, "hex");
  if (!timingSafeEqual(mac, given)) return { ok: false, error: "タグの読み取り内容を確認できませんでした" };

  return { ok: true, reading: { uid: uid.toString("hex").toUpperCase(), counter } };
}

/** 環境変数から SDM の鍵を読む（hex 32文字 × 2）。未設定・不正なら null＝NFC打刻は無効 */
export function sunKeysFromEnv(): { metaKey: Buffer; fileKey: Buffer } | null {
  const meta = process.env.NFC_SDM_META_KEY ?? "";
  const file = process.env.NFC_SDM_FILE_KEY ?? "";
  if (!HEX32.test(meta) || !HEX32.test(file)) return null;
  return { metaKey: Buffer.from(meta, "hex"), fileKey: Buffer.from(file, "hex") };
}

/**
 * 検証用: 鍵・UID・カウンターから SUN メッセージ（e, c）を作る（実物のタグと同じ計算）。
 * テストと、タグなしでの動作確認に使う。本番の処理からは呼ばない。
 */
export function buildSunForTest(uidHex: string, counter: number, metaKey: Buffer, fileKey: Buffer) {
  const uid = Buffer.from(uidHex, "hex");
  const ctr = Buffer.from([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);
  const plain = Buffer.alloc(16);
  plain[0] = 0xc7;
  uid.copy(plain, 1);
  ctr.copy(plain, 8);
  const cipher = createCipheriv("aes-128-cbc", metaKey, ZERO_IV);
  cipher.setAutoPadding(false);
  const e = Buffer.concat([cipher.update(plain), cipher.final()]).toString("hex").toUpperCase();
  const sessionKey = aesCmac(fileKey, Buffer.concat([Buffer.from("3cc300010080", "hex"), uid, ctr]));
  const full = aesCmac(sessionKey, Buffer.alloc(0));
  const c = Buffer.from([1, 3, 5, 7, 9, 11, 13, 15].map((i) => full[i])).toString("hex").toUpperCase();
  return { e, c };
}
