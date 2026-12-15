"use client";

// 設定画面のフォーム（勤務ルール・部署管理）
// 勤務ルール・権限の呼び方・表示設定は会社ごとに保存できる。
// companyId が null のフォームは共通設定（全社のデフォルト）を編集する。

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/auth/api-fetch";
import type { WorkRuleSettings } from "@/lib/attendance/types";
import { WEEKDAY_LABELS } from "@/lib/utils/time";
import { ROLES, type Role } from "@/lib/auth/roles";
import {
  KEY_DISPLAY,
  KEY_ROLE_LABELS,
  KEY_WORK_RULES,
  type CompanySettingKey,
} from "@/lib/settings-keys";
import {
  addCompanyAction,
  addDepartmentAction,
  deleteCompanyAction,
  deleteDepartmentAction,
  resetCompanySettingAction,
  saveCodeRuleAction,
  saveDisplaySettingsAction,
  saveRoleLabelsAction,
  saveWorkRulesAction,
  updateDepartmentCompanyAction,
  updateDepartmentGpsAction,
  updateDepartmentQrKindsAction,
  updateDepartmentKioskPunchAction,
  updateDepartmentLocationAction,
  updateDepartmentSelfiePunchAction,
  updateDepartmentQrModeAction,
} from "./client-actions";
import type { SettingsFormState } from "./types";
import {
  Card,
  buttonPrimaryClass,
  buttonSecondaryClass,
  inputClass,
  labelClass,
} from "@/components/ui";

const initialState: SettingsFormState = { error: null, success: false };
/** 出勤の段階丸めの入力行数 */
const CLOCK_IN_STEP_ROWS = 4;

/** 会社スコープ（設定画面で選択中の会社。null = 共通設定） */
export interface CompanyScope {
  companyId: string | null;
  companyName: string;
  /** この会社に個別設定が保存されているか（共通タブでは常に false） */
  hasOverride: boolean;
}

/** 会社別の上書き状態バッジ＋「共通設定に戻す」ボタン */
function CompanyOverrideStatus({
  scope,
  settingKey,
  sectionLabel,
}: {
  scope: CompanyScope;
  settingKey: CompanySettingKey;
  sectionLabel: string;
}) {
  const [state, formAction, pending] = useActionState(resetCompanySettingAction, initialState);

  // フォームの入力欄は非制御（defaultValue）のため、リセット成功後は
  // ページを再読み込みして共通設定の値を画面に反映する
  useEffect(() => {
    if (state.success && !state.error) window.location.reload();
  }, [state.success, state.error]);

  if (!scope.companyId) return null;
  if (!scope.hasOverride) {
    return (
      <p className="mb-4 rounded-lg bg-gray-50 px-3 py-2 text-xs text-muted">
        現在は共通設定を使用しています。保存すると「{scope.companyName}」専用の設定になります
      </p>
    );
  }
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-sky-50 px-3 py-2">
      <span className="text-xs font-medium text-sky-700">
        「{scope.companyName}」の個別設定を使用中
      </span>
      <form
        action={formAction}
        onSubmit={(e) => {
          if (
            !confirm(
              `「${scope.companyName}」の${sectionLabel}の個別設定を削除して共通設定に戻しますか？`,
            )
          )
            e.preventDefault();
        }}
      >
        <input type="hidden" name="companyId" value={scope.companyId} />
        <input type="hidden" name="key" value={settingKey} />
        <button
          type="submit"
          disabled={pending}
          className="text-xs text-sky-700 underline hover:no-underline"
        >
          {pending ? "戻しています..." : "共通設定に戻す"}
        </button>
      </form>
      {state.error && <span className="text-xs text-red-600">{state.error}</span>}
    </div>
  );
}

/** 勤務ルール設定フォーム */
export function WorkRulesForm({
  rules,
  scope,
  onSaved,
}: {
  rules: WorkRuleSettings;
  scope: CompanyScope;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(saveWorkRulesAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">勤務ルール（{scope.companyName}）</h2>
      <p className="mb-4 text-sm text-muted">
        保存すると過去分も含めた全期間の計算に反映されます（打刻データ自体は変わりません）
      </p>
      <CompanyOverrideStatus scope={scope} settingKey={KEY_WORK_RULES} sectionLabel="勤務ルール" />

      <form action={formAction} className="space-y-6">
        <input type="hidden" name="companyId" value={scope.companyId ?? ""} />
        <fieldset>
          <legend className="mb-3 text-sm font-semibold">勤務時間</legend>
          <div className="grid gap-4 sm:grid-cols-4">
            <div>
              <label className={labelClass}>始業</label>
              <input
                type="time"
                name="workStart"
                defaultValue={rules.workStart}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>終業</label>
              <input
                type="time"
                name="workEnd"
                defaultValue={rules.workEnd}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">遅刻・早退の判定基準になります</p>
            </div>
            <div>
              <label className={labelClass}>法定勤務時間（時間/日）</label>
              <input
                type="number"
                name="legalDailyHours"
                defaultValue={rules.legalDailyMinutes / 60}
                min={0}
                max={24}
                step={0.5}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                勤怠一覧の「法定外残業」列の基準（既定8時間）。実働がこれを超えた分だけを計上し、
                満たない日は0にします（マイナスにはしません）
              </p>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">
            終業〜残業開始の間は通常勤務扱いとして計算されます
          </p>
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-sm font-semibold">残業・早出</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className={labelClass}>残業開始時刻</label>
              <input
                type="time"
                name="overtimeStart"
                defaultValue={rules.overtimeStart}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>残業がつく実働時間（分）</label>
              <input
                type="number"
                name="overtimeThresholdMinutes"
                defaultValue={rules.overtimeThresholdMinutes}
                min={0}
                max={1440}
                step={1}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                早出・通常勤務との合計がこの時間（既定480分＝8時間）を超えた分のみ残業になります（例:
                11:00〜19:00 休憩60分は実働7時間のため残業なし）。0にすると残業開始時刻以降を常に残業扱いにします
              </p>
            </div>
            <div>
              <label className={labelClass}>残業割増率（%）</label>
              <input
                type="number"
                name="overtimePremiumRate"
                defaultValue={Math.round(rules.overtimePremiumRate * 100)}
                min={0}
                max={200}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>早出割増率（%）</label>
              <input
                type="number"
                name="earlyPremiumRate"
                defaultValue={Math.round(rules.earlyPremiumRate * 100)}
                min={0}
                max={200}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                退勤が残業開始時刻以降の日のみ適用（それ以外の日の早出は通常時給）
              </p>
            </div>
            <div>
              <label className={labelClass}>丸め単位（分）</label>
              <input
                type="number"
                name="overtimeRoundingMinutes"
                defaultValue={rules.overtimeRoundingMinutes}
                min={1}
                max={60}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                早出・残業の両方に適用。単位未満は切り捨て
              </p>
            </div>
            <div>
              <label className={labelClass}>早出の計算開始時刻</label>
              <input
                type="time"
                name="earlyWorkStart"
                defaultValue={rules.earlyWorkStart}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">これより前の打刻は集計しない</p>
            </div>
          </div>
          <div className="mt-4">
            <label className={labelClass}>出勤の段階丸め（任意）</label>
            <div className="space-y-2">
              {Array.from({ length: CLOCK_IN_STEP_ROWS }, (_, i) => rules.clockInSteps?.[i]).map(
                (step, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm">
                    <span>〜</span>
                    <input
                      type="time"
                      name="clockInStepUntil"
                      defaultValue={step?.until ?? ""}
                      className={`${inputClass} max-w-32`}
                    />
                    <span>の出勤 →</span>
                    <input
                      type="time"
                      name="clockInStepRoundTo"
                      defaultValue={step?.roundTo ?? ""}
                      className={`${inputClass} max-w-32`}
                    />
                  </div>
                ),
              )}
            </div>
            <p className="mt-1 text-xs text-muted">
              始業より前の出勤を上の行から順に判定し、どれにも当たらなければ始業時刻として扱います（例: 始業8:00で
              〜6:50→7:00 / 〜7:10→7:30 / 7:11以降→8:00）。すべて空欄なら丸め単位で切り上げます
            </p>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-sm font-semibold">休憩</legend>
          <div className="grid gap-4 sm:grid-cols-5">
            <div>
              <label className={labelClass}>休憩開始</label>
              <input
                type="time"
                name="breakStart"
                defaultValue={rules.breakStart}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>休憩終了</label>
              <input
                type="time"
                name="breakEnd"
                defaultValue={rules.breakEnd}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                打刻・本人修正・修正申請の勤務時間から自動で差し引きます（マイページの修正フォームでは別途「外出」時間も入力可。休憩時間帯と重なる外出は二重に控除しません）。CSV取込データには適用されません
              </p>
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-sm font-semibold">締め日</legend>
          <div className="grid gap-4 sm:grid-cols-5">
            <div>
              <label className={labelClass}>締め日（日）</label>
              <input
                type="number"
                name="closingDay"
                defaultValue={rules.closingDay}
                min={1}
                max={31}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">
                25 → 6月度 = 5/26〜6/25。31 = 月末締め（1日〜末日）
              </p>
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-sm font-semibold">週単位管理</legend>
          <label className="mb-4 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="weeklyEnabled"
              defaultChecked={rules.weekly.enabled}
              className="mt-1 size-4 accent-[var(--primary)]"
            />
            <span>
              <span className="font-medium">週単位で労働時間・残業を管理する</span>
              <span className="mt-1 block text-xs text-muted">
                ONにすると、この会社では「残業開始時刻」「残業がつく実働時間」による日単位の判定を行わず、
                週合計を「所定内」「所定超〜法定内」「法定超」に分けて残業を区分します
              </span>
            </span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass}>週の起算曜日</label>
              <select
                name="weeklyStartDayOfWeek"
                defaultValue={rules.weekly.startDayOfWeek}
                className={inputClass}
              >
                {WEEKDAY_LABELS.map((label, index) => (
                  <option key={index} value={index}>
                    {label}曜
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-muted">
                金曜起算 → 金・土・日・月・火・水・木の7日で1週
              </p>
            </div>
            <div>
              <label className={labelClass}>定休日</label>
              <div className="flex flex-wrap gap-2">
                {WEEKDAY_LABELS.map((label, index) => (
                  <label
                    key={index}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-white px-2.5 py-1.5 text-sm"
                  >
                    <input
                      type="checkbox"
                      name="weeklyClosedDays"
                      value={index}
                      defaultChecked={rules.weekly.closedDays.includes(index)}
                      className="size-3.5 accent-[var(--primary)]"
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-muted">
                定休日の勤務も週の労働時間に合算します（画面上はバッジで区別）
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-4">
            <div>
              <label className={labelClass}>所定労働時間（時間/週）</label>
              <input
                type="number"
                name="weeklyStandardHours"
                defaultValue={rules.weekly.standardMinutes / 60}
                min={0}
                max={168}
                step={0.5}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">例: 6時間×6日 = 36</p>
            </div>
            <div>
              <label className={labelClass}>法定労働時間（時間/週）</label>
              <input
                type="number"
                name="weeklyLegalHours"
                defaultValue={rules.weekly.legalMinutes / 60}
                min={0}
                max={168}
                step={0.5}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-muted">所定以上の値を入力</p>
            </div>
            <div>
              <label className={labelClass}>所定超〜法定内の割増率（%）</label>
              <input
                type="number"
                name="weeklyWithinLegalPremiumRate"
                defaultValue={Math.round(rules.weekly.withinLegalPremiumRate * 100)}
                min={0}
                max={200}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>法定超の割増率（%）</label>
              <input
                type="number"
                name="weeklyOverLegalPremiumRate"
                defaultValue={Math.round(rules.weekly.overLegalPremiumRate * 100)}
                min={0}
                max={200}
                className={inputClass}
              />
            </div>
          </div>
        </fieldset>

        {state.error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
        )}
        {state.success && !state.error && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            勤務ルールを保存しました
          </p>
        )}

        <button type="submit" disabled={pending} className={buttonPrimaryClass}>
          {pending ? "保存中..." : "勤務ルールを保存"}
        </button>
      </form>
    </Card>
  );
}

/**
 * 権限の呼び方（表示名）を変更するフォーム。
 * 「誰が何を見られるか」という権限の中身は変わらず、画面上の呼び名だけを変更する。
 */
/**
 * 社員番号の採番ルール（会社ごと）。
 * 社員番号は全社で一意のままで、ここで決めるのは新規登録時に提案する番号の形だけ。
 * 会社別設定（CompanySetting）ではなく Company の列に持つため、共通設定へのフォールバックはない。
 */
export function EmployeeCodeRuleForm({
  companyId,
  companyName,
  codePrefix,
  codeDigits,
  nextEmployeeCode,
  onSaved,
}: {
  companyId: string;
  companyName: string;
  codePrefix: string;
  codeDigits: number;
  nextEmployeeCode: string;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(saveCodeRuleAction, initialState);
  const [prefix, setPrefix] = useState(codePrefix);
  const [digits, setDigits] = useState(codeDigits);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  const preview = `${prefix}${"1".padStart(Math.min(Math.max(digits, 1), 10), "0")}`;

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">社員番号の採番（{companyName}）</h2>
      <p className="mb-4 text-sm text-muted">
        新規登録時に自動で入る番号の形式です。社員番号は全社で一意のままなので、
        社員番号でのログインやCSV取込の名寄せには影響しません
      </p>

      <form action={formAction} className="space-y-4">
        <input type="hidden" name="companyId" value={companyId} />
        <div className="grid gap-4 sm:grid-cols-4">
          <div>
            <label className={labelClass}>接頭辞</label>
            <input
              name="codePrefix"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              className={inputClass}
              placeholder="A"
            />
            <p className="mt-1 text-xs text-muted">空欄なら接頭辞なし。英字で始めてください</p>
          </div>
          <div>
            <label className={labelClass}>連番の桁数</label>
            <input
              type="number"
              name="codeDigits"
              value={digits}
              onChange={(e) => setDigits(Number(e.target.value))}
              min={1}
              max={10}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass}>形式プレビュー</label>
            <p className="rounded-lg border border-border bg-gray-50 px-3 py-2 font-mono text-sm tabular-nums">
              {preview}
            </p>
          </div>
          <div>
            <label className={labelClass}>次に割り当てる番号</label>
            <p className="rounded-lg border border-border bg-gray-50 px-3 py-2 font-mono text-sm tabular-nums">
              {nextEmployeeCode || "-"}
            </p>
            <p className="mt-1 text-xs text-muted">既存の最大番号の次（欠番は埋めません）</p>
          </div>
        </div>

        {state.error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
        )}
        {state.success && !state.error && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            採番ルールを保存しました
          </p>
        )}

        <button type="submit" disabled={pending} className={buttonPrimaryClass}>
          {pending ? "保存中..." : "採番ルールを保存"}
        </button>
      </form>
    </Card>
  );
}

export function RoleLabelsForm({
  roleLabels,
  scope,
  onSaved,
}: {
  roleLabels: Record<Role, string>;
  scope: CompanyScope;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(saveRoleLabelsAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">権限の呼び方（{scope.companyName}）</h2>
      <p className="mb-4 text-sm text-muted">
        各権限の表示名を変更できます（見られる範囲・できる操作は変わりません）
      </p>
      <CompanyOverrideStatus
        scope={scope}
        settingKey={KEY_ROLE_LABELS}
        sectionLabel="権限の呼び方"
      />

      <form action={formAction} className="space-y-5">
        <input type="hidden" name="companyId" value={scope.companyId ?? ""} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {ROLES.map((role) => (
            <div key={role}>
              <label className={labelClass}>{roleLabels[role]}</label>
              <input
                type="text"
                name={`label_${role}`}
                defaultValue={roleLabels[role]}
                required
                className={inputClass}
              />
            </div>
          ))}
        </div>

        {state.error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
        )}
        {state.success && !state.error && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            権限の呼び方を保存しました
          </p>
        )}

        <button type="submit" disabled={pending} className={buttonPrimaryClass}>
          {pending ? "保存中..." : "権限の呼び方を保存"}
        </button>
      </form>
    </Card>
  );
}

export interface CompanyOption {
  id: string;
  name: string;
  departmentCount: number;
}

export interface DepartmentWithGps {
  id: string;
  name: string;
  userCount: number;
  companyId: string | null;
  latitude: number | null;
  longitude: number | null;
  allowedRadiusMeters: number | null;
  locationEnabled: boolean;
  dailyQrEnabled: boolean;
  standardQrEnabled: boolean;
  attendQrEnabled: boolean;
  outingQrEnabled: boolean;
  kioskPunchEnabled: boolean;
  selfiePunchEnabled: boolean;
  /** 打刻用NFCタグ（uidTail = タグ番号の末尾4文字） */
  nfcTags: { id: string; label: string; uidTail: string; lastUsedAtLabel: string | null }[];
}

/** 会社（グループ会社）管理 */
export function CompanyManager({
  companies,
  onSaved,
}: {
  companies: CompanyOption[];
  onSaved?: () => void;
}) {
  const [addState, addAction, addPending] = useActionState(addCompanyAction, initialState);
  const [deleteState, deleteAction] = useActionState(deleteCompanyAction, initialState);

  useEffect(() => {
    if ((addState.success && !addState.error) || (deleteState.success && !deleteState.error)) {
      onSaved?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addState.success, addState.error, deleteState.success, deleteState.error]);

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">グループ会社管理</h2>
      <p className="mb-4 text-sm text-muted">
        会社を登録し、部署管理で各部署（店舗）を会社に紐付けると、勤怠一覧を会社単位で絞り込めます
      </p>

      <ul className="mb-5 divide-y divide-border">
        {companies.map((c) => (
          <li key={c.id} className="flex items-center justify-between py-2.5 text-sm">
            <span>
              {c.name}
              <span className="ml-2 text-xs text-muted">{c.departmentCount}部署</span>
            </span>
            <form
              action={deleteAction}
              onSubmit={(e) => {
                if (
                  !confirm(`会社「${c.name}」を削除しますか？\n所属部署は「未所属」になります。`)
                )
                  e.preventDefault();
              }}
            >
              <input type="hidden" name="id" value={c.id} />
              <button type="submit" className="text-xs text-red-500 hover:underline">
                削除
              </button>
            </form>
          </li>
        ))}
        {companies.length === 0 && (
          <li className="py-2.5 text-sm text-muted">会社が登録されていません</li>
        )}
      </ul>

      {(addState.error || deleteState.error) && (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {addState.error ?? deleteState.error}
        </p>
      )}

      <form action={addAction} className="flex gap-2">
        <input
          type="text"
          name="name"
          placeholder="新しい会社名"
          required
          className={inputClass}
        />
        <button type="submit" disabled={addPending} className={`${buttonSecondaryClass} shrink-0`}>
          追加
        </button>
      </form>
    </Card>
  );
}

/** 表示設定（金額表示のON/OFF） */
export function DisplaySettingsForm({
  showMoney,
  scope,
  onSaved,
}: {
  showMoney: boolean;
  scope: CompanyScope;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(saveDisplaySettingsAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">表示設定（{scope.companyName}）</h2>
      <p className="mb-4 text-sm text-muted">
        金額表示をオフにしても時給データ・計算ロジックは保持され、オンに戻すと再表示されます
      </p>
      <CompanyOverrideStatus scope={scope} settingKey={KEY_DISPLAY} sectionLabel="表示設定" />

      <form action={formAction} className="space-y-4">
        <input type="hidden" name="companyId" value={scope.companyId ?? ""} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="showMoney"
            defaultChecked={showMoney}
            className="h-4 w-4 rounded border-border accent-[var(--primary)]"
          />
          金額（時給・残業代・支給額）を画面・CSVに表示する
        </label>

        {state.error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
        )}
        {state.success && !state.error && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            表示設定を保存しました
          </p>
        )}

        <button type="submit" disabled={pending} className={buttonPrimaryClass}>
          {pending ? "保存中..." : "表示設定を保存"}
        </button>
      </form>
    </Card>
  );
}

/** 部署の所属会社の選択行 */
function DepartmentCompanyRow({
  department,
  companies,
  onSaved,
}: {
  department: { id: string; companyId: string | null };
  companies: CompanyOption[];
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(
    updateDepartmentCompanyAction,
    initialState,
  );

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={department.id} />
      <label className="text-xs text-muted">所属会社</label>
      <select
        name="companyId"
        defaultValue={department.companyId ?? ""}
        className={`${inputClass} w-auto`}
      >
        <option value="">未所属</option>
        {companies.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button type="submit" disabled={pending} className={buttonSecondaryClass}>
        {pending ? "保存中..." : "保存"}
      </button>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          保存しました
        </p>
      )}
    </form>
  );
}

/** 部署の日替わりQRモード切り替え行 */
function DepartmentQrModeRow({
  department,
  onSaved,
}: {
  department: { id: string; dailyQrEnabled: boolean };
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentQrModeAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={department.id} />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="dailyQrEnabled"
          defaultChecked={department.dailyQrEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        毎日QRコードを変更する（不正打刻防止。印刷は不可、店舗にタブレット/モニタの常設が必要）
      </label>
      <button type="submit" disabled={pending} className={buttonSecondaryClass}>
        {pending ? "保存中..." : "保存"}
      </button>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {state.error}
        </p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          保存しました
        </p>
      )}
    </form>
  );
}

/** スマホを忘れたスタッフが店舗タブレット（キオスク画面）から顔写真つきで打刻できるかの設定行 */
function DepartmentKioskPunchRow({
  department,
  photoStorageReady,
  onSaved,
}: {
  department: { id: string; kioskPunchEnabled: boolean };
  photoStorageReady: boolean;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentKioskPunchAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-4">
      <input type="hidden" name="id" value={department.id} />
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          name="kioskPunchEnabled"
          defaultChecked={department.kioskPunchEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        スマホ忘れ打刻（店舗タブレットで顔写真つき）
      </label>
      <button type="submit" disabled={pending} className={buttonSecondaryClass}>
        {pending ? "保存中..." : "保存"}
      </button>
      <p className="w-full text-xs text-muted">
        キオスク画面に「スマホを忘れた方はこちら」が表示されます。写真は90日で自動削除されます。
        {!photoStorageReady && (
          <span className="text-amber-700">
            {" "}
            現在は写真の保存先（R2）が未設定のため、ONにしても利用できません。
          </span>
        )}
      </p>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">保存しました</p>
      )}
    </form>
  );
}

/**
 * QR必須のスタッフが、店舗の半径内で顔写真を撮れば自分のスマホから打刻できるかの設定行。
 * 店舗の座標・半径が未設定の部署では有効にできない（サーバー側でも拒否する）。
 */
function DepartmentSelfiePunchRow({
  department,
  photoStorageReady,
  onSaved,
}: {
  department: {
    id: string;
    selfiePunchEnabled: boolean;
    latitude: number | null;
    longitude: number | null;
    allowedRadiusMeters: number | null;
  };
  photoStorageReady: boolean;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentSelfiePunchAction, initialState);
  const hasLocation =
    department.latitude != null && department.longitude != null && department.allowedRadiusMeters != null;

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-4">
      <input type="hidden" name="id" value={department.id} />
      <label className={`flex items-center gap-1.5 text-sm ${hasLocation ? "" : "text-muted"}`}>
        <input
          type="checkbox"
          name="selfiePunchEnabled"
          defaultChecked={department.selfiePunchEnabled}
          disabled={!hasLocation && !department.selfiePunchEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        GPS＋自撮り打刻（QRが使えないときに、店舗の近くで顔写真を撮って打刻）
      </label>
      <button
        type="submit"
        disabled={pending || (!hasLocation && !department.selfiePunchEnabled)}
        className={buttonSecondaryClass}
      >
        {pending ? "保存中..." : "保存"}
      </button>
      <p className="w-full text-xs text-muted">
        QR必須のスタッフの打刻画面に「自撮りで打刻」が表示されます。許容半径の外では打刻できません。写真は90日で自動削除されます。
        {!hasLocation && (
          <span className="text-amber-700"> 先に上の緯度・経度・許容半径を設定してください。</span>
        )}
        {!photoStorageReady && (
          <span className="text-amber-700">
            {" "}
            現在は写真の保存先（R2）が未設定のため、ONにしても利用できません。
          </span>
        )}
      </p>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">保存しました</p>
      )}
    </form>
  );
}

/**
 * 部署に登録された打刻用NFCタグの一覧と削除。
 * 登録は画面からではなく、管理者が自分のスマホで未登録のタグにかざして行う（実物のタグの読み取りで登録するため）。
 */
function DepartmentNfcTagsRow({
  department,
  nfcReady,
  onSaved,
}: {
  department: { id: string; nfcTags: DepartmentWithGps["nfcTags"] };
  nfcReady: boolean;
  onSaved?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  async function remove(tag: { id: string; label: string }) {
    if (!confirm(`NFCタグ「${tag.label}」を削除しますか？\nこのタグでは打刻できなくなります（かざせば登録し直せます）。`)) return;
    setError(null);
    setDeleting(tag.id);
    try {
      const res = await apiFetch(`/api/nfc/tags/${tag.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "削除に失敗しました");
        return;
      }
      onSaved?.();
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="mt-2 text-sm">
      <p className="font-medium">
        NFCタグ打刻（かざすだけ）
        <span className="ml-2 text-xs font-normal text-muted">{department.nfcTags.length}枚</span>
      </p>
      {department.nfcTags.length > 0 && (
        <ul className="mt-1 space-y-1">
          {department.nfcTags.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{t.label}</span>
              <span className="text-xs text-muted">
                No.…{t.uidTail}・最後に使用 {t.lastUsedAtLabel ?? "なし"}
              </span>
              <button
                type="button"
                onClick={() => void remove(t)}
                disabled={deleting === t.id}
                className="text-xs text-red-500 hover:underline disabled:opacity-50"
              >
                {deleting === t.id ? "削除中..." : "削除"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-xs text-muted">
        タグを追加するには、管理者のスマホで未登録のタグにかざし、表示された画面でこの部署を選んでください。
        {!nfcReady && <span className="text-amber-700"> 現在はタグの暗号鍵が未設定のため、NFCタグ打刻は利用できません。</span>}
      </p>
      {error && <p className="mt-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** 部署のQR表示画面に表示するQRの種類を選ぶ行 */
function DepartmentQrKindsRow({
  department,
  onSaved,
}: {
  department: {
    id: string;
    standardQrEnabled: boolean;
    attendQrEnabled: boolean;
    outingQrEnabled: boolean;
  };
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentQrKindsAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-4">
      <input type="hidden" name="id" value={department.id} />
      <span className="text-xs text-muted">表示するQR</span>
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          name="standardQrEnabled"
          defaultChecked={department.standardQrEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        標準QR
      </label>
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          name="attendQrEnabled"
          defaultChecked={department.attendQrEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        出勤・退勤QR
      </label>
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          name="outingQrEnabled"
          defaultChecked={department.outingQrEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        外出・戻りQR
      </label>
      <button type="submit" disabled={pending} className={buttonSecondaryClass}>
        {pending ? "保存中..." : "保存"}
      </button>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {state.error}
        </p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          保存しました
        </p>
      )}
    </form>
  );
}

/** 1部署分のGPS打刻設定行（緯度・経度・許容半径・QR表示リンク） */
function DepartmentGpsRow({
  department,
  onSaved,
}: {
  department: DepartmentWithGps;
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentGpsAction, initialState);
  const latRef = useRef<HTMLInputElement>(null);
  const lngRef = useRef<HTMLInputElement>(null);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  function useCurrentLocation() {
    if (!("geolocation" in navigator)) return;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (latRef.current) latRef.current.value = String(pos.coords.latitude);
        if (lngRef.current) lngRef.current.value = String(pos.coords.longitude);
        setLocating(false);
      },
      () => setLocating(false),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={department.id} />
      <div className="w-28">
        <label className="mb-1 block text-xs text-muted">緯度</label>
        <input
          ref={latRef}
          type="text"
          inputMode="decimal"
          name="latitude"
          defaultValue={department.latitude ?? ""}
          className={inputClass}
        />
      </div>
      <div className="w-28">
        <label className="mb-1 block text-xs text-muted">経度</label>
        <input
          ref={lngRef}
          type="text"
          inputMode="decimal"
          name="longitude"
          defaultValue={department.longitude ?? ""}
          className={inputClass}
        />
      </div>
      <div className="w-24">
        <label className="mb-1 block text-xs text-muted">半径(m)</label>
        <input
          type="number"
          name="allowedRadiusMeters"
          defaultValue={department.allowedRadiusMeters ?? ""}
          min={10}
          max={5000}
          className={inputClass}
        />
      </div>
      <button
        type="button"
        onClick={useCurrentLocation}
        disabled={locating}
        className={buttonSecondaryClass}
      >
        {locating ? "取得中..." : "現在地を使用"}
      </button>
      <button type="submit" disabled={pending} className={buttonPrimaryClass}>
        {pending ? "保存中..." : "GPS設定を保存"}
      </button>
      <Link href={`/settings/qr/${department.id}`} className={buttonSecondaryClass}>
        QR表示
      </Link>

      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {state.error}
        </p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          GPS設定を保存しました
        </p>
      )}
    </form>
  );
}

/** 普段の打刻で現在地を使うかの設定行。オフでも登録済みの緯度・経度・半径は残る */
function DepartmentLocationRow({
  department,
  onSaved,
}: {
  department: { id: string; locationEnabled: boolean };
  onSaved?: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDepartmentLocationAction, initialState);

  useEffect(() => {
    if (state.success && !state.error) onSaved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, state.error]);

  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-4">
      <input type="hidden" name="id" value={department.id} />
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          name="locationEnabled"
          defaultChecked={department.locationEnabled}
          className="h-4 w-4 rounded border-border accent-[var(--primary)]"
        />
        打刻で現在地を使う
      </label>
      <button type="submit" disabled={pending} className={buttonSecondaryClass}>
        {pending ? "保存中..." : "保存"}
      </button>
      <p className="w-full text-xs text-muted">
        オフにすると、この部署の打刻ではスマホの現在地を取得も保存もしません（上の範囲チェックも行いません）。QRコードが必要などの決まりは変わりません。GPS＋自撮り打刻だけは、オフでも現在地を使います。
      </p>
      {state.error && (
        <p className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
      )}
      {state.success && !state.error && (
        <p className="w-full rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">保存しました</p>
      )}
    </form>
  );
}

/** 部署管理（選択中の会社の部署のみ表示。共通タブでは未所属の部署を表示） */
export function DepartmentManager({
  departments,
  companies,
  scope,
  photoStorageReady,
  nfcReady,
  onSaved,
}: {
  departments: DepartmentWithGps[];
  companies: CompanyOption[];
  scope: CompanyScope;
  photoStorageReady: boolean;
  nfcReady: boolean;
  onSaved?: () => void;
}) {
  const [addState, addAction, addPending] = useActionState(addDepartmentAction, initialState);
  const [deleteState, deleteAction] = useActionState(deleteDepartmentAction, initialState);

  useEffect(() => {
    if ((addState.success && !addState.error) || (deleteState.success && !deleteState.error)) {
      onSaved?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addState.success, addState.error, deleteState.success, deleteState.error]);

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">部署管理（{scope.companyName}）</h2>
      <p className="mb-4 text-sm text-muted">
        緯度・経度・許容半径をすべて設定すると、その部署をQRコード経由やこの部署に所属する社員が打刻する際にGPS位置情報チェックが有効になります
      </p>

      <ul className="mb-5 divide-y divide-border">
        {departments.map((d) => (
          <li key={d.id} className="py-3 text-sm">
            <div className="flex items-center justify-between">
              <span>
                {d.name}
                <span className="ml-2 text-xs text-muted">{d.userCount}名</span>
              </span>
              <form
                action={deleteAction}
                onSubmit={(e) => {
                  if (
                    !confirm(`部署「${d.name}」を削除しますか？\n所属社員は「未設定」になります。`)
                  )
                    e.preventDefault();
                }}
              >
                <input type="hidden" name="id" value={d.id} />
                <button type="submit" className="text-xs text-red-500 hover:underline">
                  削除
                </button>
              </form>
            </div>
            {scope.companyId === null && companies.length > 0 && (
              <DepartmentCompanyRow department={d} companies={companies} onSaved={onSaved} />
            )}
            <DepartmentGpsRow department={d} onSaved={onSaved} />
            <DepartmentLocationRow department={d} onSaved={onSaved} />
            <DepartmentQrModeRow department={d} onSaved={onSaved} />
            <DepartmentQrKindsRow department={d} onSaved={onSaved} />
            <DepartmentKioskPunchRow department={d} photoStorageReady={photoStorageReady} onSaved={onSaved} />
            <DepartmentSelfiePunchRow department={d} photoStorageReady={photoStorageReady} onSaved={onSaved} />
            <DepartmentNfcTagsRow department={d} nfcReady={nfcReady} onSaved={onSaved} />
          </li>
        ))}
        {departments.length === 0 && (
          <li className="py-2.5 text-sm text-muted">
            {scope.companyId
              ? "この会社に紐付いた部署がありません"
              : "未所属の部署はありません"}
          </li>
        )}
      </ul>

      {(addState.error || deleteState.error) && (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {addState.error ?? deleteState.error}
        </p>
      )}

      <form action={addAction} className="flex gap-2">
        <input type="hidden" name="companyId" value={scope.companyId ?? ""} />
        <input
          type="text"
          name="name"
          placeholder={
            scope.companyId
              ? `${scope.companyName}に部署を追加`
              : "新しい部署名（未所属で作成）"
          }
          required
          className={inputClass}
        />
        <button type="submit" disabled={addPending} className={`${buttonSecondaryClass} shrink-0`}>
          追加
        </button>
      </form>
    </Card>
  );
}
