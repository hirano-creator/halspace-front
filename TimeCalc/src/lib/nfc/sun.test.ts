import { describe, expect, it } from "vitest";
import { aesCmac, buildSunForTest, verifySun } from "./sun";

const hex = (s: string) => Buffer.from(s, "hex");

describe("aesCmac（RFC 4493 の試験値）", () => {
  const key = hex("2b7e151628aed2a6abf7158809cf4f3c");
  it("空のメッセージ", () => {
    expect(aesCmac(key, Buffer.alloc(0)).toString("hex")).toBe("bb1d6929e95937287fa37d129b756746");
  });
  it("16バイト", () => {
    expect(aesCmac(key, hex("6bc1bee22e409f96e93d7e117393172a")).toString("hex")).toBe(
      "070a16b46b4d4144f79bdd9dd04a287c",
    );
  });
  it("40バイト（端数ブロックあり）", () => {
    const msg = hex(
      "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411",
    );
    expect(aesCmac(key, msg).toString("hex")).toBe("dfa66747de9ae63030ca32611497c827");
  });
});

describe("verifySun（NXP の公開例: 工場出荷時の鍵＝すべて0）", () => {
  const zero = Buffer.alloc(16);

  it("正しいメッセージから UID とカウンターを取り出す", () => {
    const r = verifySun("EF963FF7828658A599F3041510671E88", "94EED9EE65337086", zero, zero);
    expect(r).toEqual({ ok: true, reading: { uid: "04DE5F1EACC040", counter: 61 } });
  });

  it("MAC が1文字でも違えば拒否", () => {
    const r = verifySun("EF963FF7828658A599F3041510671E88", "94EED9EE65337087", zero, zero);
    expect(r.ok).toBe(false);
  });

  it("鍵が違えば拒否", () => {
    const other = Buffer.alloc(16, 1);
    expect(verifySun("EF963FF7828658A599F3041510671E88", "94EED9EE65337086", other, zero).ok).toBe(false);
    expect(verifySun("EF963FF7828658A599F3041510671E88", "94EED9EE65337086", zero, other).ok).toBe(false);
  });

  it("形式が違えば拒否", () => {
    expect(verifySun("xyz", "94EED9EE65337086", zero, zero).ok).toBe(false);
    expect(verifySun("EF963FF7828658A599F3041510671E88", "", zero, zero).ok).toBe(false);
  });

  it("検証用の生成関数は実物と同じ MAC を作る（e は実物だと詰め物が乱数なので一致しない）", () => {
    const { e, c } = buildSunForTest("04DE5F1EACC040", 61, zero, zero);
    expect(c).toBe("94EED9EE65337086");
    expect(verifySun(e, c, zero, zero)).toEqual({ ok: true, reading: { uid: "04DE5F1EACC040", counter: 61 } });
  });

  it("別の鍵・カウンターでも往復できる", () => {
    const meta = Buffer.alloc(16, 0x11);
    const file = Buffer.alloc(16, 0x22);
    const { e, c } = buildSunForTest("04A1B2C3D4E5F6", 70000, meta, file);
    expect(verifySun(e, c, meta, file)).toEqual({ ok: true, reading: { uid: "04A1B2C3D4E5F6", counter: 70000 } });
  });
});
