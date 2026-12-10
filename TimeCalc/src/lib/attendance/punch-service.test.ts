import { describe, expect, it, vi } from "vitest";

// punch-service は DB クライアントを読み込むが、ここでは純粋関数 decideAutoPunch だけを確かめる
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { AUTO_PUNCH_GUARD_MS, decideAutoPunch } from "./punch-service";

const NOW = new Date("2026-12-10T09:00:00+09:00").getTime();
const lastAt = (msAgo: number) => ({
  id: "e1",
  type: "IN" as const,
  time: "08:58",
  date: "2026-12-10",
  timestamp: new Date(NOW - msAgo),
});

describe("decideAutoPunch", () => {
  it("勤務前・退勤済みなら出勤", () => {
    expect(decideAutoPunch({ phase: "beforeWork", lastEvent: null }, { force: false, confirmed: false }, NOW)).toEqual({ type: "IN" });
    expect(
      decideAutoPunch({ phase: "offWork", lastEvent: lastAt(AUTO_PUNCH_GUARD_MS + 1) }, { force: false, confirmed: false }, NOW),
    ).toEqual({ type: "IN" });
  });

  it("出勤中なら退勤", () => {
    expect(
      decideAutoPunch({ phase: "working", lastEvent: lastAt(AUTO_PUNCH_GUARD_MS + 1) }, { force: false, confirmed: false }, NOW),
    ).toEqual({ type: "OUT" });
  });

  it("外出中は確認が要り、確認済みなら退勤", () => {
    const status = { phase: "outing" as const, lastEvent: lastAt(AUTO_PUNCH_GUARD_MS + 1) };
    expect(decideAutoPunch(status, { force: false, confirmed: false }, NOW)).toEqual({ confirmOut: true });
    expect(decideAutoPunch(status, { force: false, confirmed: true }, NOW)).toEqual({ type: "OUT" });
  });

  it("直近2分以内の打刻があれば打たない（force なら打つ）", () => {
    const status = { phase: "working" as const, lastEvent: lastAt(30_000) };
    expect(decideAutoPunch(status, { force: false, confirmed: false }, NOW)).toEqual({ recent: status.lastEvent });
    expect(decideAutoPunch(status, { force: true, confirmed: false }, NOW)).toEqual({ type: "OUT" });
  });
});
