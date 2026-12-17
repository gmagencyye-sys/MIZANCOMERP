import React from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import { formatMinorBigInt } from "../../domain/monetary";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type { ApiHttpResult, EntityContextData } from "../../api/mizanApiClient";

export interface Batch3Feedback {
  readonly kind: "success" | "error";
  readonly text: string;
}

export function hasPerm(tenantContext: ActiveTenantContext, perm: string): boolean {
  if (tenantContext.actorRoleCode === "owner") return true;
  if (tenantContext.actorPermissions.length === 0) return false;
  return tenantContext.actorPermissions.includes(perm);
}

export function formatMoneySafe(
  minor: string | bigint | null | undefined,
  scale: number | null | undefined,
  currencyCode: string | null | undefined
): string {
  if (minor === null || minor === undefined || minor === "") return "—";
  if (scale === null || scale === undefined || !currencyCode) {
    return String(minor);
  }
  try {
    return formatMinorBigInt(minor, scale, currencyCode);
  } catch {
    return `${String(minor)} ${currencyCode}`;
  }
}

export function formatApiError(res: ApiHttpResult<unknown>, locale: LocaleCode): string {
  const code = res.errorCode ?? `HTTP_${res.status}`;
  const msg = res.errorMessage ?? (locale === "ar" ? "فشل تنفيذ العملية على الخادم" : "Server request failed");
  return `HTTP ${res.status} (${code}): ${msg}`;
}

export function resolveCurrencyScale(
  entityContext: EntityContextData | null,
  tenantContext: ActiveTenantContext,
  currencyCode: string
): number {
  const found = entityContext?.currencies.find((c) => c.code === currencyCode);
  if (found) return found.minor_unit_scale;
  return tenantContext.currencyScale ?? entityContext?.base_currency?.minor_unit_scale ?? 2;
}

export function resolveDefaultPeriodDate(
  entityContext: EntityContextData | null,
  periodId: string
): string {
  const period =
    entityContext?.fiscal_periods.find((p) => p.id === periodId) ??
    entityContext?.fiscal_periods.find((p) => p.status === "open") ??
    entityContext?.fiscal_periods[0];
  if (!period) return "2026-04-15";
  const today = new Date().toISOString().slice(0, 10);
  if (today >= period.start_date && today <= period.end_date) {
    return today;
  }
  return period.end_date;
}

export const Batch3FeedbackBanner: React.FC<{
  readonly feedback: Batch3Feedback | null;
  readonly testId?: string;
}> = ({ feedback, testId = "batch3-feedback" }) => {
  if (!feedback) return null;
  const isOk = feedback.kind === "success";
  return (
    <div
      data-testid={testId}
      role={isOk ? "status" : "alert"}
      className={`flex items-start gap-2.5 p-3.5 rounded-md border text-xs ${
        isOk
          ? "bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-200"
          : "bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-200"
      }`}
    >
      {isOk ? (
        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
      )}
      <div className="font-medium break-words">{feedback.text}</div>
    </div>
  );
};

export function useBusyAction(
  setFeedback: (fb: Batch3Feedback | null) => void,
  onSuccessRefresh: () => Promise<void>,
  locale: LocaleCode
) {
  const [busy, setBusy] = React.useState(false);

  const runAction = React.useCallback(
    async (fn: () => Promise<ApiHttpResult<unknown>>, successText: string) => {
      if (busy) return false;
      setBusy(true);
      setFeedback(null);
      try {
        const res = await fn();
        if (!res.ok) {
          setFeedback({ kind: "error", text: formatApiError(res, locale) });
          return false;
        }
        setFeedback({ kind: "success", text: successText });
        await onSuccessRefresh();
        return true;
      } catch (err) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Operation failed",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, locale, onSuccessRefresh, setFeedback]
  );

  return { busy, runAction };
}
