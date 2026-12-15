// TimeCalc タグ書き込みツール（NTAG 424 DNA を打刻用に仕上げる）
//
// 使い方: 「タグ書き込み.cmd」をダブルクリック → タグをリーダーにのせる → ✓ が出たら次のタグ
//   npx tsx scripts/nfc-writer/write-tag.ts [--host timecalc-app.pages.dev] [--keys <path>] [--show-keys]
//
// リーダーとのやり取りは pcsc-bridge.ps1（Windows 標準の winscard.dll）に任せる。追加のインストールは不要。
// 鍵はリポジトリの外（既定: %USERPROFILE%\TimeCalc-NFC\nfc-keys.json）に置く。手順は docs/nfc-setup.md。

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { TagError, writeTag, type TagKeys } from "../../src/lib/nfc/tag-writer";

const args = process.argv.slice(2);
function arg(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const HOST = arg("--host") ?? "timecalc-app.pages.dev";
const KEYS_PATH =
  arg("--keys") ?? path.join(homedir(), "TimeCalc-NFC", "nfc-keys.json");

const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;

// ---------------------------------------------------------------------------
// 鍵

interface KeyFile {
  meta: string;
  file: string;
  master: string;
  createdAt: string;
  note: string;
}

const HEX32 = /^[0-9A-F]{32}$/;

function loadOrCreateKeys(): { keys: TagKeys; created: boolean; raw: KeyFile } {
  if (existsSync(KEYS_PATH)) {
    const raw = JSON.parse(readFileSync(KEYS_PATH, "utf8")) as KeyFile;
    for (const k of [raw.meta, raw.file, raw.master]) {
      if (!HEX32.test(k ?? ""))
        throw new Error(`鍵のファイルが壊れています: ${KEYS_PATH}`);
    }
    return { keys: toKeys(raw), created: false, raw };
  }
  const gen = () => randomBytes(16).toString("hex").toUpperCase();
  const raw: KeyFile = {
    meta: gen(),
    file: gen(),
    master: gen(),
    createdAt: new Date().toISOString(),
    note:
      "TimeCalc の NFC タグ用の鍵。meta=NFC_SDM_META_KEY, file=NFC_SDM_FILE_KEY（Railway に設定）。" +
      "master はタグの書き換え防止用（サーバーには置かない）。なくすとタグを書き直せないので予備を取っておくこと",
  };
  mkdirSync(path.dirname(KEYS_PATH), { recursive: true });
  writeFileSync(KEYS_PATH, JSON.stringify(raw, null, 2), {
    encoding: "utf8",
    flag: "wx",
  });
  return { keys: toKeys(raw), created: true, raw };
}

function toKeys(raw: KeyFile): TagKeys {
  return {
    meta: Buffer.from(raw.meta, "hex"),
    file: Buffer.from(raw.file, "hex"),
    master: Buffer.from(raw.master, "hex"),
  };
}

function printServerKeys(raw: KeyFile) {
  console.log("  本番サーバー（Railway の timecalc）に設定する値:");
  console.log(`    NFC_SDM_META_KEY = ${raw.meta}`);
  console.log(`    NFC_SDM_FILE_KEY = ${raw.file}`);
}

// ---------------------------------------------------------------------------
// リーダー（pcsc-bridge.ps1）

class Bridge {
  private proc = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      path.join(import.meta.dirname, "pcsc-bridge.ps1"),
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  private waiters: ((line: string) => void)[] = [];

  constructor() {
    createInterface({ input: this.proc.stdout! }).on("line", (line) =>
      this.waiters.shift()?.(line.trim()),
    );
    this.proc.on("exit", () => {
      for (const w of this.waiters.splice(0)) w("ERR 00000000 bridge exited");
    });
  }

  request(line: string): Promise<string> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.proc.stdin!.write(line + "\n");
    });
  }

  async list(): Promise<string[]> {
    const r = await this.request("LIST");
    if (!r.startsWith("OK"))
      throw new Error(`リーダーの一覧を取れませんでした（${r}）`);
    return r.slice(3).split("|").filter(Boolean);
  }

  async transmit(apdu: Buffer): Promise<Buffer> {
    const r = await this.request(`TX ${apdu.toString("hex").toUpperCase()}`);
    if (!r.startsWith("OK "))
      throw new TagError(
        `タグとの通信が切れました（${r}）。タグを動かさずに、もう一度のせてください`,
      );
    return Buffer.from(r.slice(3), "hex");
  }

  close() {
    this.proc.stdin!.write("QUIT\n");
  }
}

// ---------------------------------------------------------------------------

/**
 * PC/SC のリーダーは、ISO14443-4 に対応していないカード（MIFARE Classic・NTAG21x など）を
 * 「3B 8F 80 01 80 4F 0C A0 00 00 03 06 <規格> <カード名2バイト> …」の ATR で知らせる（PC/SC Part 3）。
 * NTAG 424 DNA は ISO14443-4 のカードなので、この形の ATR にはならない。
 */
const PCSC_PART3_CARD_NAMES: Record<string, string> = {
  "0001": "MIFARE Classic 1K",
  "0002": "MIFARE Classic 4K",
  "0003": "MIFARE Ultralight／NTAG213・215・216 など",
  "0026": "MIFARE Mini",
  "003A": "MIFARE Ultralight C",
  "0036": "MIFARE Plus",
  F004: "Topaz／Jewel",
  F011: "FeliCa",
};

function notIso14443_4(atr: string): string | null {
  const m = /^3B8F8001804F0CA0000003060[0-9A-F]([0-9A-F]{4})/i.exec(atr);
  if (!m) return null;
  return (
    PCSC_PART3_CARD_NAMES[m[1].toUpperCase()] ??
    `種類コード ${m[1].toUpperCase()}`
  );
}

async function main() {
  console.log(bold("\nTimeCalc タグ書き込み（NTAG 424 DNA）"));
  console.log(`  書き込む URL: https://${HOST}/t?e=…&c=…`);

  const { keys, created, raw } = loadOrCreateKeys();
  if (created) {
    console.log(green(`\n  鍵を新しく作りました: ${KEYS_PATH}`));
    console.log(
      "  ※ このファイルは USB メモリなどに予備を取っておいてください（なくすとタグを書き直せません）",
    );
    printServerKeys(raw);
  } else {
    console.log(`  鍵: ${KEYS_PATH}`);
  }
  if (args.includes("--show-keys")) {
    printServerKeys(raw);
    return;
  }

  const bridge = new Bridge();
  const readers = await bridge.list();
  const reader = readers.find((r) => /ACR122|PICC/i.test(r)) ?? readers[0];
  if (!reader) {
    console.log(red("\n  リーダーが見つかりません。"));
    console.log(
      "  ・ACR122U を、ハブを通さずにパソコン本体の USB 端子へ挿してください（赤いランプがつきます）",
    );
    console.log(
      "  ・それでも出ないときは、ACS のドライバー（ACR122U PC/SC Driver）を入れてください",
    );
    bridge.close();
    process.exitCode = 1;
    return;
  }
  console.log(`  リーダー: ${reader} ${green("✓")}`);

  let done = 0;
  for (;;) {
    console.log(
      `\n${bold("タグをリーダーの上にのせてください")}（終わるときはこの画面を閉じるか Ctrl+C）`,
    );
    let w: string;
    do w = await bridge.request(`WAIT ${reader} 1000`);
    while (w === "TIMEOUT");
    if (!w.startsWith("OK")) {
      console.log(
        red(
          `  リーダーの読み取りに失敗しました（${w}）。USB を挿し直してください`,
        ),
      );
      break;
    }

    const other = notIso14443_4(w.slice(3).trim());
    if (other) {
      console.log(
        red(
          `  このタグ（カード）は NTAG 424 DNA ではありません。読み取った種類: ${other}`,
        ),
      );
      console.log(
        "  NTAG 424 DNA のタグをのせてください（暗号の機能がないタグには書き込めません）",
      );
    } else {
      process.stdout.write("  書き込み中… ");
      try {
        const result = await writeTag((a) => bridge.transmit(a), keys, HOST);
        if (result.kind === "already") {
          console.log(green(`✓ 書き込み済みのタグです（確認 OK）`));
        } else {
          done++;
          console.log(green(`✓ 書き込み完了・確認 OK（${done}枚目）`));
        }
        console.log(`  タグ番号 ${result.uid}　読み取り回数 ${result.counter}`);
      } catch (e) {
        console.log(red("✗"));
        console.log(
          red(
            `  ${e instanceof TagError ? e.message : `予期しないエラー: ${(e as Error).message}`}`,
          ),
        );
        console.log("  同じタグをもう一度のせると、続きから書き込みます");
      }
    }

    console.log("  タグを外してください");
    let g: string;
    do g = await bridge.request(`GONE ${reader} 1000`);
    while (g === "TIMEOUT");
  }
  bridge.close();
}

main().catch((e) => {
  console.error(red(`\nエラー: ${(e as Error).message}`));
  process.exitCode = 1;
});
