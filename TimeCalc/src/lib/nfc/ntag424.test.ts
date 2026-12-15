// 値はすべて NXP AN12196 Rev. 2.0 の実例（Table 14〜18, 25, 26）から写したもの
import { describe, expect, it } from "vitest";
import {
  authFinish,
  authPart2,
  buildNdef,
  changeKeyApdu,
  crc32nk,
  fullCommand,
  sdmFileSettings,
  verifyFullResponse,
  type Session,
} from "./ntag424";

const h = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "hex");
const hex = (b: Buffer) => b.toString("hex").toUpperCase();

describe("AuthenticateEV2First（Table 14）", () => {
  const key = Buffer.alloc(16);
  const rndA = h("13C5DB8A5930439FC3DEF9A4C675360F");

  it("2往復目の命令とセッション鍵", () => {
    const { apdu, rndB } = authPart2(key, h("A04C124213C186F22399D33AC2A30215"), rndA);
    expect(hex(rndB)).toBe("B9E2FC789B64BF237CCCAA20EC7E6E48");
    expect(hex(apdu)).toBe("90AF00002035C3E05A752E0144BAC0DE51C1F22C56B34408A23D8AEA266CAB947EA8E0118D00");

    const s = authFinish(key, h("3FA64DB5446D1F34CD6EA311167F5E4985B89690C04A05F17FA7AB2F08120663"), rndA, rndB);
    expect(hex(s.ti)).toBe("9D00C4DF");
    expect(hex(s.encKey)).toBe("1309C877509E5A215007FF0ED19CA564");
    expect(hex(s.macKey)).toBe("4C6626F5E72EA694202139295C7A7FC7");
    expect(s.cmdCtr).toBe(0);
  });

  it("RndA が合わなければ失敗する", () => {
    const { rndB } = authPart2(key, h("A04C124213C186F22399D33AC2A30215"), rndA);
    const wrongA = Buffer.from(rndA);
    wrongA[0] ^= 1;
    expect(() =>
      authFinish(key, h("3FA64DB5446D1F34CD6EA311167F5E4985B89690C04A05F17FA7AB2F08120663"), wrongA, rndB),
    ).toThrow();
  });
});

function session14(cmdCtr: number): Session {
  return {
    ti: h("9D00C4DF"),
    encKey: h("1309C877509E5A215007FF0ED19CA564"),
    macKey: h("4C6626F5E72EA694202139295C7A7FC7"),
    cmdCtr,
  };
}

describe("NDEF と SDM 設定（Table 15〜18）", () => {
  const layout = buildNdef("choose.url.com", "/ntag424");

  it("NDEF のバイト列と差し込み位置", () => {
    const zeros = (n: number) => "30".repeat(n);
    expect(hex(layout.file)).toBe(
      "0051D1014D550463686F6F73652E75726C2E636F6D2F6E7461673432343F653D" + zeros(32) + "26633D" + zeros(16),
    );
    expect(layout.piccOffset).toBe(0x20);
    expect(layout.macOffset).toBe(0x43);
  });

  it("ChangeFileSettings の命令と応答の MAC", () => {
    const settings = sdmFileSettings(layout);
    expect(hex(settings)).toBe("4000E0C1F121200000430000430000");
    const s = session14(1);
    const apdu = fullCommand(s, 0x5f, Buffer.from([0x02]), settings);
    expect(hex(apdu)).toBe("905F0000190261B6D97903566E84C3AE5274467E89EAD799B7C1A0EF7A0400");
    expect(verifyFullResponse(s, h("57BFF87B1241E93D"))).toBe(true);
    expect(s.cmdCtr).toBe(2);
  });

  it("応答の MAC が違えば受け付けず、カウンターも進めない", () => {
    const s = session14(1);
    expect(verifyFullResponse(s, h("57BFF87B1241E93E"))).toBe(false);
    expect(s.cmdCtr).toBe(1);
  });

  it("WriteData（Table 17）の応答 MAC", () => {
    const s = session14(0);
    expect(verifyFullResponse(s, h("FC222E5F7A542452"))).toBe(true);
  });
});

function session25(cmdCtr: number): Session {
  return {
    ti: h("7614281A"),
    encKey: h("4CF3CB41A22583A61E89B158D252FC53"),
    macKey: h("5529860B2FC5FB6154B7F28361D30BF9"),
    cmdCtr,
  };
}

describe("ChangeKey（Table 25, 26）", () => {
  it("CRC32", () => {
    expect(hex(crc32nk(h("F3847D627727ED3BC9C4CC050489B966")))).toBe("789DFADC");
  });

  it("認証鍵以外の鍵を変える（Case 1）", () => {
    const apdu = changeKeyApdu(session25(2), 0x02, h("F3847D627727ED3BC9C4CC050489B966"), Buffer.alloc(16), 0x01);
    expect(hex(apdu)).toBe(
      "90C4000029022CF362B7BF4311FF3BE1DAA295E8C68DE09050560D19B9E16C2393AE9CD1FAC75D0CE20BCD1D06E600",
    );
  });

  it("認証した鍵0そのものを変える（Case 2）", () => {
    const apdu = changeKeyApdu(session25(3), 0x00, h("5004BF991F408672B1EF00F08F9E8647"), Buffer.alloc(16), 0x01);
    expect(hex(apdu)).toBe(
      "90C400002900C0EB4DEEFEDDF0B513A03A95A75491818580503190D4D05053FF75668A01D6FDA6610234BDED643200",
    );
  });
});

describe("打刻用 URL", () => {
  it("timecalc-app.pages.dev/t の差し込み位置", () => {
    const layout = buildNdef("timecalc-app.pages.dev");
    const text = layout.file.subarray(7).toString("ascii");
    expect(text).toBe(`timecalc-app.pages.dev/t?e=${"0".repeat(32)}&c=${"0".repeat(16)}`);
    expect(layout.file.subarray(layout.piccOffset - 3, layout.piccOffset).toString("ascii")).toBe("?e=");
    expect(layout.file.subarray(layout.macOffset - 3, layout.macOffset).toString("ascii")).toBe("&c=");
  });
});
