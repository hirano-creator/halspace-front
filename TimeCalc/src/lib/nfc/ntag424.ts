// NTAG 424 DNA へ打刻用の設定を書き込むための、暗号つき命令の組み立て（純粋関数）。
//
// 使うのは scripts/nfc-writer/write-tag.ts（ACR122U などの USB リーダーで書き込むツール）だけで、
// アプリ本体からは呼ばない。仕様は NXP AN12196（Rev. 2.0）と NT4H2421Gx データシート。
// 値の正しさは ntag424.test.ts で AN12196 の実例値と突き合わせている。
//
// 書き込む内容（docs/nfc-setup.md §4 と同じ）:
//   - NDEF ファイル(02)に https://<host>/t?e=<PICCData>&c=<CMAC> の URL
//   - SDM 有効。PICCData（UID＋読み取りカウンター）を鍵2で暗号化、CMAC を鍵1で作る（AN12196 の例と同じ割り当て）
//   - ファイルの書き込み・設定変更は鍵0だけ。鍵0はマスター鍵に変える

import { createCipheriv, createDecipheriv } from "node:crypto";
import { aesCmac } from "./sun";

export const NDEF_AID = "D2760000850101";
export const NDEF_FILE_NO = 0x02;
export const NDEF_FILE_ID = "E104";

/** タグ上の鍵番号の割り当て（AN12196 の例と同じ）。サーバーの META/FILE 鍵との対応はここで決まる */
export const KEY_NO = { master: 0, sdmFileRead: 1, sdmMetaRead: 2 } as const;

function aesCbc(encrypt: boolean, key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const c = encrypt ? createCipheriv("aes-128-cbc", key, iv) : createDecipheriv("aes-128-cbc", key, iv);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

function rotl1(b: Buffer): Buffer {
  return Buffer.concat([b.subarray(1), b.subarray(0, 1)]);
}

function rotr1(b: Buffer): Buffer {
  return Buffer.concat([b.subarray(b.length - 1), b.subarray(0, b.length - 1)]);
}

/** ISO/IEC 9797-1 方式2 の詰め物（0x80 のあと 0x00 で16の倍数に。ちょうどでも1ブロック足す） */
export function padM2(data: Buffer): Buffer {
  const len = (Math.floor(data.length / 16) + 1) * 16;
  const out = Buffer.alloc(len);
  data.copy(out);
  out[data.length] = 0x80;
  return out;
}

/** 16バイトの CMAC から奇数番目（0始まり）の8バイトを取り出す（AN12196 の MACt） */
export function truncateMac(full: Buffer): Buffer {
  return Buffer.from([1, 3, 5, 7, 9, 11, 13, 15].map((i) => full[i]));
}

/** 2バイトのリトルエンディアン */
function le2(n: number): Buffer {
  return Buffer.from([n & 0xff, (n >> 8) & 0xff]);
}

/** 3バイトのリトルエンディアン */
export function le3(n: number): Buffer {
  return Buffer.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff]);
}

// ---------------------------------------------------------------------------
// 認証（AuthenticateEV2First）

/** 認証の1往復目の命令（鍵番号つき）。応答は E(鍵, RndB) ＋ 91AF */
export function authFirstApdu(keyNo: number): Buffer {
  return Buffer.from([0x90, 0x71, 0x00, 0x00, 0x02, keyNo, 0x00, 0x00]);
}

/** 1往復目の応答から2往復目の命令を作る */
export function authPart2(key: Buffer, encRndB: Buffer, rndA: Buffer): { apdu: Buffer; rndB: Buffer } {
  const rndB = aesCbc(false, key, Buffer.alloc(16), encRndB);
  const enc = aesCbc(true, key, Buffer.alloc(16), Buffer.concat([rndA, rotl1(rndB)]));
  const apdu = Buffer.concat([Buffer.from([0x90, 0xaf, 0x00, 0x00, 0x20]), enc, Buffer.from([0x00])]);
  return { apdu, rndB };
}

export interface Session {
  ti: Buffer;
  encKey: Buffer;
  macKey: Buffer;
  cmdCtr: number;
}

/** セッション鍵の導出（SV1/SV2 → CMAC） */
export function deriveSessionKeys(key: Buffer, rndA: Buffer, rndB: Buffer): { encKey: Buffer; macKey: Buffer } {
  const mid = Buffer.concat([
    rndA.subarray(0, 2),
    xor(rndA.subarray(2, 8), rndB.subarray(0, 6)),
    rndB.subarray(6, 16),
    rndA.subarray(8, 16),
  ]);
  const sv1 = Buffer.concat([Buffer.from("A55A00010080", "hex"), mid]);
  const sv2 = Buffer.concat([Buffer.from("5AA500010080", "hex"), mid]);
  return { encKey: aesCmac(key, sv1), macKey: aesCmac(key, sv2) };
}

/**
 * 2往復目の応答（暗号文32バイト）を確かめてセッションを作る。
 * タグが返した RndA' が送った RndA と合わなければ例外（鍵違い・なりすまし）。
 */
export function authFinish(key: Buffer, encResp: Buffer, rndA: Buffer, rndB: Buffer): Session {
  const plain = aesCbc(false, key, Buffer.alloc(16), encResp);
  const ti = plain.subarray(0, 4);
  const rndA2 = rotr1(plain.subarray(4, 20));
  if (!rndA2.equals(rndA)) throw new Error("認証の応答が合いません");
  const { encKey, macKey } = deriveSessionKeys(key, rndA, rndB);
  return { ti: Buffer.from(ti), encKey, macKey, cmdCtr: 0 };
}

// ---------------------------------------------------------------------------
// 暗号つき命令（CommMode.Full）

function commandIv(s: Session): Buffer {
  const input = Buffer.concat([Buffer.from("A55A", "hex"), s.ti, le2(s.cmdCtr), Buffer.alloc(8)]);
  return aesCbc(true, s.encKey, Buffer.alloc(16), input);
}

/**
 * CommMode.Full の命令を作る。header は暗号化しない部分（ファイル番号・鍵番号）、data は暗号化する部分。
 * 送ったあと、応答を verifyFullResponse で確かめてから cmdCtr を1増やす。
 */
export function fullCommand(s: Session, cmd: number, header: Buffer, data: Buffer, opts: { prePadded?: boolean } = {}): Buffer {
  const plain = opts.prePadded ? data : padM2(data);
  const enc = aesCbc(true, s.encKey, commandIv(s), plain);
  const macInput = Buffer.concat([Buffer.from([cmd]), le2(s.cmdCtr), s.ti, header, enc]);
  const mact = truncateMac(aesCmac(s.macKey, macInput));
  const body = Buffer.concat([header, enc, mact]);
  return Buffer.concat([Buffer.from([0x90, cmd, 0x00, 0x00, body.length]), body, Buffer.from([0x00])]);
}

/**
 * 応答の MAC を確かめる（応答データなしの命令用）。resp は SW を除いた部分（MACt 8バイト）。
 * 正しければ cmdCtr を1増やす。
 */
export function verifyFullResponse(s: Session, resp: Buffer): boolean {
  const next = s.cmdCtr + 1;
  const macInput = Buffer.concat([Buffer.from([0x00]), le2(next), s.ti]);
  const expected = truncateMac(aesCmac(s.macKey, macInput));
  if (resp.length < 8 || !expected.equals(resp.subarray(resp.length - 8))) return false;
  s.cmdCtr = next;
  return true;
}

// ---------------------------------------------------------------------------
// NDEF と SDM の設定

export interface NdefLayout {
  /** NDEF ファイルに書くバイト列（先頭2バイトは NDEF の長さ） */
  file: Buffer;
  /** e= の値（PICCData）の位置（ファイル先頭からのバイト数） */
  piccOffset: number;
  /** c= の値（CMAC）の位置 */
  macOffset: number;
}

/**
 * 打刻用 URL の NDEF を作る。host は "timecalc-app.pages.dev" のようにスキームなしで渡す。
 * e と c はタグが読み取りのたびに書き換えるので、ここでは "0" で埋めておく。
 */
export function buildNdef(host: string, path = "/t"): NdefLayout {
  const before = `${host}${path}?e=`;
  const middle = "&c=";
  const uri = Buffer.from(`${before}${"0".repeat(32)}${middle}${"0".repeat(16)}`, "ascii");
  const payload = Buffer.concat([Buffer.from([0x04]), uri]); // 0x04 = "https://"
  if (payload.length > 255) throw new Error("URL が長すぎます");
  const record = Buffer.concat([Buffer.from([0xd1, 0x01, payload.length, 0x55]), payload]);
  const file = Buffer.concat([Buffer.from([(record.length >> 8) & 0xff, record.length & 0xff]), record]);
  const head = 2 + 5; // NDEF長(2) + レコードヘッダ(D1 01 len 55 04)
  const piccOffset = head + Buffer.byteLength(before, "ascii");
  const macOffset = piccOffset + 32 + middle.length;
  return { file, piccOffset, macOffset };
}

/**
 * ChangeFileSettings に渡す設定（暗号化前）。AN12196 §5.9 と同じ形。
 *   40     … SDM 有効、通信は平文（スマホが普通に読める）
 *   00 E0  … 読み書き=鍵0・設定変更=鍵0 / 読み=誰でも・書き=鍵0
 *   C1     … UID ミラー・カウンターミラー・ASCII
 *   F1 21  … カウンター取得=鍵1 / PICCData 暗号=鍵2・CMAC=鍵1
 *   以下3バイトずつ: PICCData の位置、MAC 入力の開始位置（= MAC の位置＝入力は空）、MAC の位置
 */
export function sdmFileSettings(layout: NdefLayout): Buffer {
  return Buffer.concat([
    Buffer.from("4000E0C1F121", "hex"),
    le3(layout.piccOffset),
    le3(layout.macOffset),
    le3(layout.macOffset),
  ]);
}

// ---------------------------------------------------------------------------
// 鍵の変更（ChangeKey）

/** CRC32（JAMCRC: 最後の反転をしない）を4バイトのリトルエンディアンで返す */
export function crc32nk(data: Buffer): Buffer {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  const out = Buffer.alloc(4);
  out.writeUInt32LE(crc >>> 0);
  return out;
}

/**
 * ChangeKey の命令を作る。
 * 認証に使った鍵（鍵0）自身を変えるときは新しい鍵をそのまま、それ以外は旧鍵との XOR ＋ CRC32 を送る。
 * 鍵0を変えるとそのセッションは終わる（応答に MAC は付かない）。
 */
export function changeKeyApdu(s: Session, keyNo: number, newKey: Buffer, oldKey: Buffer, version = 0x01, authKeyNo = 0): Buffer {
  const data =
    keyNo === authKeyNo
      ? Buffer.concat([newKey, Buffer.from([version])])
      : Buffer.concat([xor(oldKey, newKey), Buffer.from([version]), crc32nk(newKey)]);
  return fullCommand(s, 0xc4, Buffer.from([keyNo]), data);
}
