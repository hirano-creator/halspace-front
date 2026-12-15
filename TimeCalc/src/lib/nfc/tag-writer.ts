// NTAG 424 DNA を打刻用タグに仕上げる手順（リーダーの種類に依存しない部分）。
//
// 呼び出し側（scripts/nfc-writer/write-tag.ts）が USB リーダーとのやり取り（transmit）を渡す。
// テストでは模擬タグ（ntag424-sim.ts）を渡して、手順全体を確かめる。
//
// 手順（途中で失敗しても、もう一度のせれば続きから仕上がるようにしてある）:
//   1. NDEF アプリを選び、今の中身を読む。すでに同じ鍵で仕上がっていれば終わり
//   2. URL を書く（初期状態のタグは誰でも書ける）
//   3. 鍵0で認証（初期鍵→マスター鍵の順に試す）
//   4. SDM を有効にする（ChangeFileSettings）
//   5. 鍵1（CMAC用）・鍵2（PICCData暗号用）を変える
//   6. 最後に鍵0をマスター鍵に変える（変えるとセッションが切れるため最後）
//   7. 読み直して、本番と同じ検証（verifySun）が通ることを確かめる

import { randomBytes } from "node:crypto";
import { verifySun } from "./sun";
import {
  KEY_NO,
  NDEF_AID,
  NDEF_FILE_ID,
  NDEF_FILE_NO,
  authFinish,
  authFirstApdu,
  authPart2,
  buildNdef,
  changeKeyApdu,
  fullCommand,
  sdmFileSettings,
  verifyFullResponse,
  type NdefLayout,
  type Session,
} from "./ntag424";

/** APDU を送って応答（SW 込み）を返す */
export type Transmit = (apdu: Buffer) => Promise<Buffer>;

export interface TagKeys {
  /** PICCData（UID・カウンター）を暗号化する鍵 = サーバーの NFC_SDM_META_KEY */
  meta: Buffer;
  /** CMAC 用の鍵 = サーバーの NFC_SDM_FILE_KEY */
  file: Buffer;
  /** タグの鍵0（書き換え防止）。サーバーには置かない */
  master: Buffer;
}

export type WriteResult =
  | { kind: "written"; uid: string; counter: number }
  | { kind: "already"; uid: string; counter: number };

export class TagError extends Error {}

const ZERO_KEY = Buffer.alloc(16);

function sw(resp: Buffer): number {
  return resp.length >= 2 ? (resp[resp.length - 2] << 8) | resp[resp.length - 1] : 0;
}

function data(resp: Buffer): Buffer {
  return resp.subarray(0, Math.max(0, resp.length - 2));
}

function hex4(n: number) {
  return n.toString(16).toUpperCase().padStart(4, "0");
}

async function selectNdefApp(tx: Transmit) {
  const r = await tx(Buffer.from(`00A4040C07${NDEF_AID}00`, "hex"));
  if (sw(r) !== 0x9000) {
    throw new TagError("NTAG 424 DNA ではないようです（NDEF アプリが見つかりません）。タグの種類を確かめてください");
  }
}

async function selectNdefFile(tx: Transmit) {
  const r = await tx(Buffer.from(`00A4000C02${NDEF_FILE_ID}00`, "hex"));
  if (sw(r) !== 0x9000) throw new TagError(`NDEF ファイルを選べませんでした（${hex4(sw(r))}）`);
}

/** NDEF ファイルの先頭から length バイトを読む（SDM が有効ならタグが e と c を埋めて返す） */
async function readNdef(tx: Transmit, length: number): Promise<Buffer | null> {
  await selectNdefApp(tx);
  await selectNdefFile(tx);
  const r = await tx(Buffer.from([0x00, 0xb0, 0x00, 0x00, length]));
  return sw(r) === 0x9000 ? data(r) : null;
}

/** 読んだ NDEF から e と c を取り出し、鍵で検証する */
function checkSun(file: Buffer | null, layout: NdefLayout, keys: TagKeys) {
  if (!file || file.length < layout.macOffset + 16) return null;
  const e = file.subarray(layout.piccOffset, layout.piccOffset + 32).toString("ascii");
  const c = file.subarray(layout.macOffset, layout.macOffset + 16).toString("ascii");
  // 書いた URL と、e・c 以外が同じであること（別の URL のタグを「仕上がり済み」と見なさない）
  const masked = Buffer.from(file);
  masked.fill(0x30, layout.piccOffset, layout.piccOffset + 32);
  masked.fill(0x30, layout.macOffset, layout.macOffset + 16);
  if (!masked.subarray(0, layout.file.length).equals(layout.file)) return null;
  const result = verifySun(e, c, keys.meta, keys.file);
  return result.ok ? result.reading : null;
}

/** 鍵0で認証する。合わなければ null（タグ側は認証失敗の扱いになる） */
async function authenticate(tx: Transmit, key: Buffer, keyNo = 0): Promise<Session | null> {
  const r1 = await tx(authFirstApdu(keyNo));
  if (sw(r1) !== 0x91af) return null;
  const rndA = randomBytes(16);
  const { apdu, rndB } = authPart2(key, data(r1), rndA);
  const r2 = await tx(apdu);
  if (sw(r2) !== 0x9100) return null;
  try {
    return authFinish(key, data(r2), rndA, rndB);
  } catch {
    return null;
  }
}

/** 鍵0の今の値（初期鍵かマスター鍵か）を確かめて認証する */
async function authenticateMaster(tx: Transmit, keys: TagKeys): Promise<{ session: Session; current: Buffer }> {
  for (const key of [ZERO_KEY, keys.master]) {
    await selectNdefApp(tx);
    const session = await authenticate(tx, key);
    if (session) return { session, current: key };
  }
  throw new TagError("このタグは別の鍵で設定されています。このツールの鍵（nfc-keys.json）で書いたタグではありません");
}

async function sendFull(tx: Transmit, s: Session, apdu: Buffer, what: string) {
  const r = await tx(apdu);
  if (sw(r) !== 0x9100) throw new TagError(`${what}に失敗しました（${hex4(sw(r))}）`);
  if (!verifyFullResponse(s, data(r))) throw new TagError(`${what}の応答を確かめられませんでした`);
}

/**
 * 鍵1・鍵2を変える。前回の途中で変わっている場合もあるので、旧鍵は「初期鍵」→「目的の鍵」の順に試す。
 * 失敗するとタグ側の認証が切れるので、試し直す前に認証し直す。
 */
async function changeAppKey(tx: Transmit, keys: TagKeys, session: Session, keyNo: number, newKey: Buffer): Promise<Session> {
  let s = session;
  for (const oldKey of [ZERO_KEY, newKey]) {
    const r = await tx(changeKeyApdu(s, keyNo, newKey, oldKey));
    if (sw(r) === 0x9100 && verifyFullResponse(s, data(r))) return s;
    s = (await authenticateMaster(tx, keys)).session;
  }
  throw new TagError(`鍵${keyNo}を変えられませんでした。このタグは別の鍵で設定されています`);
}

/**
 * のせたタグを打刻用に仕上げる。host は "timecalc-app.pages.dev" のようにスキームなしで渡す。
 */
export async function writeTag(tx: Transmit, keys: TagKeys, host: string): Promise<WriteResult> {
  const layout = buildNdef(host);

  // 1. すでに仕上がっているか
  const before = checkSun(await readNdef(tx, layout.file.length), layout, keys);
  if (before) {
    await selectNdefApp(tx);
    if (await authenticate(tx, keys.master)) return { kind: "already", ...before };
    // SDM と鍵1・2は済んでいて、鍵0だけ初期値のまま（前回の最後で離れた）
    await selectNdefApp(tx);
    const s = await authenticate(tx, ZERO_KEY);
    if (!s) throw new TagError("このタグは別の鍵で設定されています");
    await finishMasterKey(tx, s, keys);
    return verifyWritten(tx, layout, keys);
  }

  // 2. URL を書く（SDM 設定後は鍵0がないと書けないが、その場合は前回書いた URL が残っている）
  await selectNdefApp(tx);
  await selectNdefFile(tx);
  const w = await tx(Buffer.concat([Buffer.from([0x00, 0xd6, 0x00, 0x00, layout.file.length]), layout.file]));
  const wrote = sw(w) === 0x9000;

  // 3. 認証
  const { session, current } = await authenticateMaster(tx, keys);
  if (!wrote && current.equals(ZERO_KEY)) {
    // 書けなかったのに鍵0が初期値＝前回 SDM まで済んだタグ。URL が違う可能性があるので確かめる
    const file = await readNdef(tx, layout.file.length);
    if (!file || !file.subarray(0, layout.piccOffset).equals(layout.file.subarray(0, layout.piccOffset))) {
      throw new TagError("URL を書き込めませんでした。タグを一度離してから、もう一度のせてください");
    }
    return continueAfterAuth(tx, keys, layout, (await authenticateMaster(tx, keys)).session, current);
  }
  return continueAfterAuth(tx, keys, layout, session, current);
}

async function continueAfterAuth(tx: Transmit, keys: TagKeys, layout: NdefLayout, session: Session, current: Buffer) {
  // 4. SDM を有効に
  await sendFull(tx, session, fullCommand(session, 0x5f, Buffer.from([NDEF_FILE_NO]), sdmFileSettings(layout)), "SDM の設定");

  // 5. 鍵1・鍵2
  let s = await changeAppKey(tx, keys, session, KEY_NO.sdmFileRead, keys.file);
  s = await changeAppKey(tx, keys, s, KEY_NO.sdmMetaRead, keys.meta);

  // 6. 鍵0（すでにマスター鍵ならそのまま）
  if (current.equals(ZERO_KEY)) await finishMasterKey(tx, s, keys);

  // 7. 確認
  return verifyWritten(tx, layout, keys);
}

async function finishMasterKey(tx: Transmit, s: Session, keys: TagKeys) {
  const r = await tx(changeKeyApdu(s, KEY_NO.master, keys.master, ZERO_KEY));
  // 鍵0を変えるとセッションが終わるので、応答に MAC は付かない
  if (sw(r) !== 0x9100) throw new TagError(`マスター鍵を設定できませんでした（${hex4(sw(r))}）`);
}

async function verifyWritten(tx: Transmit, layout: NdefLayout, keys: TagKeys): Promise<WriteResult> {
  const reading = checkSun(await readNdef(tx, layout.file.length), layout, keys);
  if (!reading) throw new TagError("書き込んだ後の確認で、暗号の検証が通りませんでした");
  await selectNdefApp(tx);
  if (!(await authenticate(tx, keys.master))) throw new TagError("マスター鍵を確かめられませんでした");
  return { kind: "written", ...reading };
}
