// 社員一覧の取得API（GET）と新規登録API（POST）
// 旧 employees/page.tsx（Server Component）・ employees/actions.ts の createEmployeeAction をそのまま移植

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { hashPassword } from "@/lib/auth/password";
import { toRole } from "@/lib/auth/roles";
import { getCompanyIdForDepartment, getDisplaySettings, getRoleLabels } from "@/lib/settings";
import type { Prisma } from "@/generated/prisma/client";
import type { EmployeeFormState, EmployeesPageResponse } from "@/app/(app)/employees/types";
import { parseEmployeeForm, isUniqueViolation } from "./_shared";

const PAGE_SIZE = 50;

export async function GET(request: Request) {
  const auth = await requireApiPermission(request, "manageEmployees");
  if (!auth.ok) return auth.response;
  const viewer = auth.user;

  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim() || undefined;
  const departmentId = url.searchParams.get("department") || undefined;
  const companyId = url.searchParams.get("company") || undefined;
  const statusParam = url.searchParams.get("status");
  const status = statusParam === "active" || statusParam === "inactive" ? statusParam : "";
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);

  const where: Prisma.UserWhereInput = {
    AND: [
      query ? { OR: [{ name: { contains: query } }, { employeeCode: { contains: query } }] } : {},
      departmentId ? { departmentId } : {},
      companyId ? { department: { companyId } } : {},
      status === "active" ? { isActive: true } : {},
      status === "inactive" ? { isActive: false } : {},
    ],
  };

  const viewerCompanyId = await getCompanyIdForDepartment(viewer.departmentId);
  const [employees, total, departments, companies, roleLabels, display] = await Promise.all([
    prisma.user.findMany({
      where,
      include: { department: { include: { company: true } } },
      orderBy: { employeeCode: "asc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    prisma.user.count({ where }),
    prisma.department.findMany({ orderBy: { name: "asc" } }),
    prisma.company.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getRoleLabels(viewerCompanyId),
    getDisplaySettings(viewerCompanyId),
  ]);

  const body: EmployeesPageResponse = {
    viewerId: viewer.id,
    employees: employees.map((e) => ({
      id: e.id,
      employeeCode: e.employeeCode,
      name: e.name,
      email: e.email,
      departmentLabel: e.department
        ? e.department.company
          ? `${e.department.company.name} / ${e.department.name}`
          : e.department.name
        : null,
      role: toRole(e.role),
      hourlyWage: e.hourlyWage,
      isActive: e.isActive,
    })),
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    page,
    departments: departments.map((d) => ({ id: d.id, name: d.name, companyId: d.companyId })),
    companies,
    roleLabels,
    showMoney: display.showMoney,
  };

  return NextResponse.json(body);
}

export async function POST(request: Request) {
  const auth = await requireApiPermission(request, "manageEmployees");
  if (!auth.ok) return auth.response;

  const formData = await request.formData();
  const input = parseEmployeeForm(formData);
  if (typeof input === "string") {
    return NextResponse.json<EmployeeFormState>({ error: input });
  }
  if (!input.password) {
    return NextResponse.json<EmployeeFormState>({ error: "初期パスワードを入力してください" });
  }

  const dup = await prisma.user.findFirst({
    where: {
      OR: [{ employeeCode: input.employeeCode }, ...(input.email ? [{ email: input.email }] : [])],
    },
  });
  if (dup) {
    return NextResponse.json<EmployeeFormState>({
      error: "同じ社員番号またはメールアドレスが既に登録されています",
    });
  }

  try {
    await prisma.user.create({
      data: {
        employeeCode: input.employeeCode,
        name: input.name,
        email: input.email,
        role: toRole(input.role),
        hourlyWage: input.hourlyWage,
        departmentId: input.departmentId,
        isActive: input.isActive,
        gpsCheckEnabled: input.gpsCheckEnabled,
        featureOverrides: input.featureOverrides,
        passwordHash: await hashPassword(input.password),
        // 管理者が決めた初期パスワードなので、本人の初回ログイン時に変更させる
        mustChangePassword: true,
      },
    });
  } catch (e) {
    // 上の重複チェックと同時に別の管理者が同じ社員番号を登録した場合は一意制約で弾かれる
    if (isUniqueViolation(e)) {
      return NextResponse.json<EmployeeFormState>({
        error: "同じ社員番号またはメールアドレスが既に登録されています",
      });
    }
    console.error("社員登録エラー:", e);
    return NextResponse.json<EmployeeFormState>({ error: "社員の登録に失敗しました" }, { status: 500 });
  }

  return NextResponse.json<EmployeeFormState>({ error: null, success: true });
}
