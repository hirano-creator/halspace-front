import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SimTag } from "./ntag424-sim";
import { verifySun } from "./sun";
import { TagError, writeTag, type TagKeys, type Transmit } from "./tag-writer";
import { buildNdef } from "./ntag424";

const HOST = "timecalc-app.pages.dev";

function newKeys(): TagKeys {
  return { meta: randomBytes(16), file: randomBytes(16), master: randomBytes(16) };
}

/** スマホでかざしたときと同じく、タグの URL を読んで e と c を取り出す */
async function tapWithPhone(tag: SimTag) {
  tag.reset();
  await tag.transmit(Buffer.from("00A4040C07D276000085010100", "hex"));
  await tag.transmit(Buffer.from("00A4000C02E10400", "hex"));
  const len = buildNdef(HOST).file.length;
  const r = await tag.transmit(Buffer.from([0x00, 0xb0, 0x00, 0x00, len]));
  const url = r.subarray(7, r.length - 2).toString("ascii");
  const m = /^timecalc-app\.pages\.dev\/t\?e=([0-9A-F]{32})&c=([0-9A-F]{16})$/.exec(url);
  if (!m) throw new Error(`URL が想定と違います: ${url}`);
  return { e: m[1], c: m[2] };
}

/** n 回目の命令でタグが離れたことにする */
function unplugAfter(tag: SimTag, n: number): Transmit {
  let count = 0;
  return async (apdu) => {
    if (++count > n) throw new Error("タグが離れました");
    return tag.transmit(apdu);
  };
}

describe("writeTag（模擬タグ）", () => {
  it("初期状態のタグを仕上げ、スマホの読み取りが本番と同じ検証で通る", async () => {
    const tag = new SimTag();
    const keys = newKeys();
    const result = await writeTag((a) => tag.transmit(a), keys, HOST);
    expect(result.kind).toBe("written");
    expect(result.uid).toBe("04A1B2C3D4E5F6");

    expect(tag.keys[0].equals(keys.master)).toBe(true);
    expect(tag.settings.sdm).toBe(true);
    expect(tag.settings.write).toBe(0); // 書き込みは鍵0のみ
    expect(tag.settings.read).toBe(0xe); // 読み取りは誰でも

    const first = await tapWithPhone(tag);
    const r1 = verifySun(first.e, first.c, keys.meta, keys.file);
    const second = await tapWithPhone(tag);
    const r2 = verifySun(second.e, second.c, keys.meta, keys.file);
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.reading.uid).toBe("04A1B2C3D4E5F6");
      expect(r2.reading.counter).toBe(r1.reading.counter + 1);
    }
  });

  it("書き込み後は鍵0なしで URL を書き換えられない", async () => {
    const tag = new SimTag();
    await writeTag((a) => tag.transmit(a), newKeys(), HOST);
    tag.reset();
    await tag.transmit(Buffer.from("00A4040C07D276000085010100", "hex"));
    await tag.transmit(Buffer.from("00A4000C02E10400", "hex"));
    const r = await tag.transmit(Buffer.from("00D600000548656C6C6F", "hex"));
    expect(r.toString("hex")).toBe("6982");
  });

  it("仕上がったタグをもう一度のせると「書き込み済み」", async () => {
    const tag = new SimTag();
    const keys = newKeys();
    await writeTag((a) => tag.transmit(a), keys, HOST);
    tag.reset();
    const again = await writeTag((a) => tag.transmit(a), keys, HOST);
    expect(again.kind).toBe("already");
  });

  it("別の鍵で仕上げたタグは書き換えない", async () => {
    const tag = new SimTag();
    await writeTag((a) => tag.transmit(a), newKeys(), HOST);
    tag.reset();
    await expect(writeTag((a) => tag.transmit(a), newKeys(), HOST)).rejects.toBeInstanceOf(TagError);
  });

  it("途中でタグが離れても、もう一度のせれば仕上がる（どこで離れても）", async () => {
    // 1枚を最後まで書くのに使う命令の数を数える
    const counter = new SimTag();
    let total = 0;
    await writeTag(async (a) => (total++, counter.transmit(a)), newKeys(), HOST);

    for (let n = 1; n < total; n++) {
      const tag = new SimTag();
      const keys = newKeys();
      await expect(writeTag(unplugAfter(tag, n), keys, HOST)).rejects.toThrow();
      tag.reset();
      const result = await writeTag((a) => tag.transmit(a), keys, HOST);
      expect(["written", "already"]).toContain(result.kind);
      tag.reset();
      const tap = await tapWithPhone(tag);
      expect(verifySun(tap.e, tap.c, keys.meta, keys.file).ok).toBe(true);
      expect(tag.keys[0].equals(keys.master)).toBe(true);
    }
  });

  it("NDEF アプリのないカードは NTAG 424 DNA ではないと伝える", async () => {
    const tx: Transmit = async () => Buffer.from("6A82", "hex");
    await expect(writeTag(tx, newKeys(), HOST)).rejects.toThrow(/NTAG 424 DNA ではない/);
  });
});
