// 操作ログの一覧（管理者のみ・権限 log.view）
//
// 新しい順に 50 件ずつ返す。続きは nextCursor を cursor に渡して取る。
// 対象（顧客名など）はログに保存せず、ここで都度引き直す。
// ログに個人情報を残さないためと、氏名の変更が過去のログにも反映されるようにするため。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { ROLE_LABELS, toRole } from "@/lib/auth/roles";
import { AUDIT_CATEGORIES, auditActionLabel, isNotableAction } from "@/lib/audit-actions";
import { PERIOD_LABELS, type PeriodKey } from "@/lib/analytics-period";
import { MASTER_TYPE_LABELS, type MasterType } from "@/lib/constants";
import { formatYen, guestLabel } from "@/lib/display";
import { formatJstDate, formatJstTime, jstDayRange, parseJstDateTime } from "@/lib/utils/time";
import type { AuditLogItem, AuditLogListResponse } from "@/app/(app)/logs/types";

const PAGE_SIZE = 50;

const EXPORT_LABELS: Record<string, string> = {
  customers: "顧客一覧",
  visits: "来店一覧",
  purchases: "購入一覧",
  schools: "スクール参加",
  reservations: "予約一覧",
  "follow-ups": "フォロー一覧",
};

/** staff.update の detail（変えた項目）を日本語にする */
const STAFF_FIELD_LABELS: Record<string, string> = {
  name: "氏名",
  nameKana: "フリガナ",
  email: "メールアドレス",
  role: "権限",
  isActive: "有効／無効",
  passwordHash: "パスワード",
};

export async function GET(request: Request) {
  const auth = await requireApiPermission(request, "log.view");
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const where: Prisma.AuditLogWhereInput = {};

  const category = AUDIT_CATEGORIES.find((c) => c.key === url.searchParams.get("category"));
  if (category) {
    where.OR = category.prefixes.map((p) => ({ action: { startsWith: p } }));
  }

  const staffId = url.searchParams.get("staffId");
  if (staffId) where.staffId = staffId;

  const dateRaw = url.searchParams.get("date");
  if (dateRaw) {
    const day = parseJstDateTime(dateRaw);
    if (!day) return NextResponse.json({ error: "日付の形式が正しくありません" }, { status: 400 });
    const { start, end } = jstDayRange(day);
    where.createdAt = { gte: start, lt: end };
  }

  const cursor = url.searchParams.get("cursor");

  const [rows, staffs] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { staff: { select: { name: true } } },
    }),
    prisma.staff.findMany({
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      select: { id: true, name: true, isActive: true },
    }),
  ]);

  const hasMore = rows.length > PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const targets = await resolveTargets(page);

  const logs: AuditLogItem[] = page.map((r) => ({
    id: r.id,
    date: formatJstDate(r.createdAt),
    time: formatJstTime(r.createdAt),
    action: r.action,
    actionLabel: auditActionLabel(r.action),
    notable: isNotableAction(r.action),
    staffName: r.staff?.name ?? null,
    target: targetOf(r, targets),
    detail: detailOf(r),
  }));

  const body: AuditLogListResponse = {
    logs,
    nextCursor: hasMore ? page[page.length - 1].id : null,
    staffs,
  };
  return NextResponse.json(body);
}

type Row = { action: string; targetType: string | null; targetId: string | null; detail: string | null };
type Target = NonNullable<AuditLogItem["target"]>;

function detailOf(r: Row): string | null {
  if (!r.detail) return null;
  if (r.action === "export.csv") {
    // 以前は期間のキー（month など）を残していた
    return PERIOD_LABELS[r.detail as PeriodKey] ?? r.detail;
  }
  if (r.action === "staff.update" && /^[a-zA-Z,]+$/.test(r.detail)) {
    // 以前は送られた項目名をそのまま残していた
    return r.detail
      .split(",")
      .map((k) => STAFF_FIELD_LABELS[k] ?? k)
      .join("・");
  }
  // 「来店 <ID> の削除に伴う」の ID は読めないので省く
  if (r.action === "purchase.delete" && r.detail.startsWith("来店 ")) return "来店の削除に伴う";
  return r.detail;
}

function targetOf(r: Row, t: Map<string, Target>): Target | null {
  if (r.action === "export.csv") {
    return r.targetType ? { label: EXPORT_LABELS[r.targetType] ?? r.targetType, href: null } : null;
  }
  if (!r.targetType || !r.targetId) return null;
  return t.get(`${r.targetType}:${r.targetId}`) ?? { label: "（削除済み）", href: null };
}

type CustomerRef = { id: string; code: string; name: string; deletedAt: Date | null } | null;
const customerSelect = { select: { id: true, code: true, name: true, deletedAt: true } } as const;

function customerLabel(c: CustomerRef): string {
  if (!c) return "お名前不明";
  return `${c.name}（${c.code}${c.deletedAt ? "・削除済み" : ""}）`;
}
function customerHref(c: CustomerRef): string | null {
  return c && !c.deletedAt ? `/customers/${c.id}` : null;
}

/** 対象をまとめて引く（種類ごとに 1 クエリ） */
async function resolveTargets(rows: Row[]): Promise<Map<string, Target>> {
  const idsOf = (type: string) => [
    ...new Set(rows.filter((r) => r.targetType === type && r.targetId).map((r) => r.targetId!)),
  ];
  const ids = {
    customer: idsOf("Customer"),
    visit: idsOf("Visit"),
    purchase: idsOf("Purchase"),
    followUp: idsOf("FollowUp"),
    reservation: idsOf("Reservation"),
    attendance: idsOf("SchoolAttendance"),
    session: idsOf("SchoolSession"),
    course: idsOf("SchoolCourse"),
    product: idsOf("Product"),
    tag: idsOf("Tag"),
    master: idsOf("MasterOption"),
    staff: idsOf("Staff"),
  };
  const none = Promise.resolve([] as never[]);
  const inIds = (list: string[]) => ({ where: { id: { in: list } } });

  const [
    customers,
    visits,
    purchases,
    followUps,
    reservations,
    attendances,
    sessions,
    courses,
    products,
    tags,
    masters,
    staffs,
  ] = await Promise.all([
    ids.customer.length
      ? prisma.customer.findMany({ ...inIds(ids.customer), ...customerSelect })
      : none,
    ids.visit.length
      ? prisma.visit.findMany({
          ...inIds(ids.visit),
          select: {
            id: true,
            visitedAt: true,
            guestAgeGroup: true,
            guestGender: true,
            partySize: true,
            guests: { select: { ageGroup: true, gender: true } },
            customer: customerSelect,
          },
        })
      : none,
    ids.purchase.length
      ? prisma.purchase.findMany({
          ...inIds(ids.purchase),
          select: { id: true, totalAmount: true, customer: customerSelect },
        })
      : none,
    ids.followUp.length
      ? prisma.followUp.findMany({
          ...inIds(ids.followUp),
          select: { id: true, customer: customerSelect },
        })
      : none,
    ids.reservation.length
      ? prisma.reservation.findMany({
          ...inIds(ids.reservation),
          select: {
            id: true,
            customer: customerSelect,
            session: { select: { date: true, startTime: true, course: { select: { name: true } } } },
          },
        })
      : none,
    ids.attendance.length
      ? prisma.schoolAttendance.findMany({
          ...inIds(ids.attendance),
          select: { id: true, customer: customerSelect, course: { select: { name: true } } },
        })
      : none,
    ids.session.length
      ? prisma.schoolSession.findMany({
          ...inIds(ids.session),
          select: { id: true, date: true, startTime: true, course: { select: { name: true } } },
        })
      : none,
    ids.course.length
      ? prisma.schoolCourse.findMany({ ...inIds(ids.course), select: { id: true, name: true } })
      : none,
    ids.product.length
      ? prisma.product.findMany({ ...inIds(ids.product), select: { id: true, name: true } })
      : none,
    ids.tag.length ? prisma.tag.findMany({ ...inIds(ids.tag), select: { id: true, name: true } }) : none,
    ids.master.length
      ? prisma.masterOption.findMany({
          ...inIds(ids.master),
          select: { id: true, type: true, label: true },
        })
      : none,
    ids.staff.length
      ? prisma.staff.findMany({ ...inIds(ids.staff), select: { id: true, name: true, role: true } })
      : none,
  ]);

  const map = new Map<string, Target>();
  const put = (type: string, id: string, label: string, href: string | null = null) =>
    map.set(`${type}:${id}`, { label, href });

  for (const c of customers) put("Customer", c.id, customerLabel(c), customerHref(c));
  for (const v of visits) {
    const who = v.customer ? customerLabel(v.customer) : guestLabel(v);
    put("Visit", v.id, `${formatJstDate(v.visitedAt)} ${formatJstTime(v.visitedAt)} の来店・${who}`, `/visits/${v.id}`);
  }
  for (const p of purchases) {
    put("Purchase", p.id, `${formatYen(p.totalAmount)}・${customerLabel(p.customer)}`, customerHref(p.customer));
  }
  for (const f of followUps) put("FollowUp", f.id, customerLabel(f.customer), customerHref(f.customer));
  for (const r of reservations) {
    const s = r.session;
    put(
      "Reservation",
      r.id,
      `${s.course.name} ${formatJstDate(s.date)} ${s.startTime}・${customerLabel(r.customer)}`,
      customerHref(r.customer),
    );
  }
  for (const a of attendances) {
    const course = a.course ? `${a.course.name}・` : "";
    put("SchoolAttendance", a.id, `${course}${customerLabel(a.customer)}`, customerHref(a.customer));
  }
  for (const s of sessions) {
    put("SchoolSession", s.id, `${s.course.name} ${formatJstDate(s.date)} ${s.startTime}`, "/calendar");
  }
  for (const c of courses) put("SchoolCourse", c.id, c.name, "/schools");
  for (const p of products) put("Product", p.id, p.name, "/products");
  for (const t of tags) put("Tag", t.id, `タグ「${t.name}」`, "/settings");
  for (const m of masters) {
    const type = MASTER_TYPE_LABELS[m.type as MasterType] ?? m.type;
    put("MasterOption", m.id, `${type}「${m.label}」`, "/settings");
  }
  for (const s of staffs) put("Staff", s.id, `${s.name}（${ROLE_LABELS[toRole(s.role)]}）`, "/staff");

  return map;
}
