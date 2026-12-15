// テスト用の模擬 NTAG 424 DNA（tag-writer.ts の手順をタグなしで確かめるためのもの。本番では使わない）
//
// 書き込みツールが使う命令だけを、タグ側の立場で実装する:
//   ISO Select（アプリ・ファイル）/ ISO UpdateBinary / ISO ReadBinary（SDM のミラー付き）
//   AuthenticateEV2First / ChangeFileSettings / ChangeKey
// 認証の失敗・MAC の不一致・CRC の不一致では、本物と同じく認証状態を解く。

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { aesCmac, buildSunForTest } from "./sun";
import { crc32nk, deriveSessionKeys, truncateMac, type Session } from "./ntag424";

function cbc(encrypt: boolean, key: Buffer, iv: Buffer, data: Buffer) {
  const c = encrypt ? createCipheriv("aes-128-cbc", key, iv) : createDecipheriv("aes-128-cbc", key, iv);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}

const SW = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const le2 = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff]);
const le3read = (b: Buffer, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

export class SimTag {
  uid = Buffer.from("04A1B2C3D4E5F6", "hex");
  keys: Buffer[] = Array.from({ length: 5 }, () => Buffer.alloc(16));
  ndef = Buffer.alloc(256);
  settings = { sdm: false, read: 0xe, write: 0xe, change: 0x0, metaKeyNo: 0, fileKeyNo: 0, piccOffset: 0, macOffset: 0 };
  readCtr = 0;
  private appSelected = false;
  private fileSelected = false;
  private pending: { keyNo: number; rndB: Buffer } | null = null;
  private auth: (Session & { keyNo: number }) | null = null;

  /** タグを離した（電源が切れた）ときと同じ状態にする */
  reset() {
    this.appSelected = false;
    this.fileSelected = false;
    this.pending = null;
    this.auth = null;
  }

  async transmit(apdu: Buffer): Promise<Buffer> {
    const cla = apdu[0];
    const ins = apdu[1];
    if (cla === 0x00 && ins === 0xa4) return this.select(apdu);
    if (cla === 0x00 && ins === 0xd6) return this.updateBinary(apdu);
    if (cla === 0x00 && ins === 0xb0) return this.readBinary(apdu);
    if (cla === 0x90 && ins === 0x71) return this.authFirst(apdu);
    if (cla === 0x90 && ins === 0xaf) return this.authPart2(apdu);
    if (cla === 0x90 && ins === 0x5f) return this.changeFileSettings(apdu);
    if (cla === 0x90 && ins === 0xc4) return this.changeKey(apdu);
    return SW(0x6d00);
  }

  private select(apdu: Buffer) {
    const p1 = apdu[2];
    const body = apdu.subarray(5, 5 + apdu[4]);
    this.auth = null;
    if (p1 === 0x04 && body.toString("hex").toUpperCase() === "D2760000850101") {
      this.appSelected = true;
      this.fileSelected = false;
      return SW(0x9000);
    }
    if (p1 === 0x00 && this.appSelected && body.toString("hex").toUpperCase() === "E104") {
      this.fileSelected = true;
      return SW(0x9000);
    }
    return SW(0x6a82);
  }

  private updateBinary(apdu: Buffer) {
    if (!this.fileSelected) return SW(0x6985);
    if (this.settings.write !== 0xe) return SW(0x6982);
    const body = apdu.subarray(5, 5 + apdu[4]);
    body.copy(this.ndef, (apdu[2] << 8) | apdu[3]);
    return SW(0x9000);
  }

  private readBinary(apdu: Buffer) {
    if (!this.fileSelected) return SW(0x6985);
    const offset = (apdu[2] << 8) | apdu[3];
    const len = apdu[4] || 256;
    const out = Buffer.from(this.ndef);
    if (this.settings.sdm) {
      this.readCtr++;
      const { e, c } = buildSunForTest(
        this.uid.toString("hex"),
        this.readCtr,
        this.keys[this.settings.metaKeyNo],
        this.keys[this.settings.fileKeyNo],
      );
      Buffer.from(e, "ascii").copy(out, this.settings.piccOffset);
      Buffer.from(c, "ascii").copy(out, this.settings.macOffset);
    }
    return Buffer.concat([out.subarray(offset, offset + len), SW(0x9000)]);
  }

  private authFirst(apdu: Buffer) {
    if (!this.appSelected) return SW(0x91ca);
    const keyNo = apdu[5];
    const rndB = randomBytes(16);
    this.auth = null;
    this.pending = { keyNo, rndB };
    return Buffer.concat([cbc(true, this.keys[keyNo], Buffer.alloc(16), rndB), SW(0x91af)]);
  }

  private authPart2(apdu: Buffer) {
    const p = this.pending;
    this.pending = null;
    if (!p) return SW(0x91ca);
    const key = this.keys[p.keyNo];
    const plain = cbc(false, key, Buffer.alloc(16), apdu.subarray(5, 37));
    const rndA = plain.subarray(0, 16);
    const rndBrot = plain.subarray(16, 32);
    const expected = Buffer.concat([p.rndB.subarray(1), p.rndB.subarray(0, 1)]);
    if (!rndBrot.equals(expected)) return SW(0x91ae);
    const ti = randomBytes(4);
    const rndArot = Buffer.concat([rndA.subarray(1), rndA.subarray(0, 1)]);
    const resp = cbc(true, key, Buffer.alloc(16), Buffer.concat([ti, rndArot, Buffer.alloc(12)]));
    const { encKey, macKey } = deriveSessionKeys(key, Buffer.from(rndA), p.rndB);
    this.auth = { ti, encKey, macKey, cmdCtr: 0, keyNo: p.keyNo };
    return Buffer.concat([resp, SW(0x9100)]);
  }

  /** CommMode.Full の命令を開く。MAC が合わなければ null（認証を解く） */
  private openFull(apdu: Buffer, headerLen: number) {
    const s = this.auth;
    if (!s) return null;
    const body = apdu.subarray(5, 5 + apdu[4]);
    const header = body.subarray(0, headerLen);
    const enc = body.subarray(headerLen, body.length - 8);
    const mac = body.subarray(body.length - 8);
    const macInput = Buffer.concat([Buffer.from([apdu[1]]), le2(s.cmdCtr), s.ti, header, enc]);
    if (!truncateMac(aesCmac(s.macKey, macInput)).equals(mac)) {
      this.auth = null;
      return null;
    }
    const iv = cbc(true, s.encKey, Buffer.alloc(16), Buffer.concat([Buffer.from("A55A", "hex"), s.ti, le2(s.cmdCtr), Buffer.alloc(8)]));
    return { s, header, plain: cbc(false, s.encKey, iv, enc) };
  }

  private okWithMac(s: Session) {
    s.cmdCtr++;
    const mac = truncateMac(aesCmac(s.macKey, Buffer.concat([Buffer.from([0x00]), le2(s.cmdCtr), s.ti])));
    return Buffer.concat([mac, SW(0x9100)]);
  }

  private changeFileSettings(apdu: Buffer) {
    if (!this.auth || this.auth.keyNo !== this.settings.change) {
      this.auth = null;
      return SW(0x919d);
    }
    const opened = this.openFull(apdu, 1);
    if (!opened) return SW(0x911e);
    const d = opened.plain;
    this.settings = {
      sdm: (d[0] & 0x40) !== 0,
      change: d[1] & 0x0f,
      read: d[2] >> 4,
      write: d[2] & 0x0f,
      metaKeyNo: d[5] >> 4,
      fileKeyNo: d[5] & 0x0f,
      piccOffset: le3read(d, 6),
      macOffset: le3read(d, 12),
    };
    return this.okWithMac(opened.s);
  }

  private changeKey(apdu: Buffer) {
    if (!this.auth || this.auth.keyNo !== 0) {
      this.auth = null;
      return SW(0x919d);
    }
    const opened = this.openFull(apdu, 1);
    if (!opened) return SW(0x911e);
    const keyNo = opened.header[0];
    const d = opened.plain;
    if (keyNo === this.auth.keyNo) {
      this.keys[keyNo] = Buffer.from(d.subarray(0, 16));
      this.auth = null;
      return SW(0x9100);
    }
    const newKey = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) newKey[i] = d[i] ^ this.keys[keyNo][i];
    if (!crc32nk(newKey).equals(d.subarray(17, 21))) {
      this.auth = null;
      return SW(0x911e);
    }
    this.keys[keyNo] = newKey;
    return this.okWithMac(opened.s);
  }
}
