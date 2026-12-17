import React, { useState } from "react";
import { AlertTriangle, CalendarCheck2, CheckCircle2, Lock, Unlock } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3FiscalPeriodDetail,
  Batch3PeriodClosePreview,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatApiError,
  hasPerm,
  useBusyAction,
  type Batch3Feedback,
} from "./Batch3Shared";

interface PeriodCloseViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly apiClient: MizanWebApiClient;
  readonly periods: readonly Batch3FiscalPeriodDetail[];
  readonly onRefreshAll: () => Promise<void>;
}

export const PeriodCloseView: React.FC<PeriodCloseViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  apiClient,
  periods,
  onRefreshAll,
}) => {
  const [feedback, setFeedback] = useState<Batch3Feedback | null>(null);
  const { busy, runAction } = useBusyAction(setFeedback, onRefreshAll, locale);

  const aeId = tenantContext.accountingEntityId.trim();
  const [preview, setPreview] = useState<Batch3PeriodClosePreview | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [annualDesc, setAnnualDesc] = useState("Year-End Retained Earnings Closing");

  const loadPreview = async (periodId: string) => {
    if (!aeId) return;
    const res = await apiClient.previewFiscalPeriodClose(aeId, periodId);
    if (res.ok && res.data) {
      setPreview(res.data);
    } else {
      setFeedback({ kind: "error", text: formatApiError(res, locale) });
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
          <CalendarCheck2 className="w-5 h-5 text-[#155E59]" />
          <span>{locale === "ar" ? "إغلاق الفترات المالية والإقفال السنوي (M03)" : "Fiscal Period Close, Annual Close & Lock (M03)"}</span>
        </h1>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
          {locale === "ar"
            ? "قائمة التحقق الإلزامية قبل الإغلاق، الإقفال السنوي للأرباح المبقاة، طلب وإعادة الفتح الموثّق، والقفل النهائي للمالك."
            : "Pre-close audit checklist, retained-earnings annual close, Maker-Checker audited reopen, and owner-only irreversible period lock."}
        </p>
      </div>

      <Batch3FeedbackBanner feedback={feedback} />

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{locale === "ar" ? "الفترات المالية" : "Fiscal Periods"}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <input
              data-testid="period-reopen-reason-input"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder={locale === "ar" ? "سبب إعادة الفتح (5+ أحرف)" : "Reopen reason (min 5 chars)..."}
              className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              value={annualDesc}
              onChange={(e) => setAnnualDesc(e.target.value)}
              placeholder="Annual close description"
              className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 px-3 text-start">Code</th>
                <th className="py-2 px-3 text-start">Range</th>
                <th className="py-2 px-3 text-start">Status</th>
                <th className="py-2 px-3 text-end">Close Ver.</th>
                <th className="py-2 px-3 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {periods.map((p) => {
                const pendingReq = p.pending_reopen_requests?.[0];
                return (
                  <tr key={p.id}>
                    <td className="py-2 px-3 font-mono-tabular font-semibold">{p.code}</td>
                    <td className="py-2 px-3 font-mono-tabular">{p.start_date} .. {p.end_date}</td>
                    <td className="py-2 px-3 uppercase font-semibold" data-testid={`period-status-${p.code}`}>{p.status}</td>
                    <td className="py-2 px-3 text-end font-mono-tabular">{p.close_version}</td>
                    <td className="py-2 px-3 text-end space-x-1.5">
                      <button
                        type="button"
                        data-testid={`preview-close-${p.code}`}
                        onClick={() => void loadPreview(p.id)}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px]"
                      >
                        Checklist
                      </button>

                      {p.status === "open" && hasPerm(tenantContext, "fiscal_period.close") && (
                        <>
                          <button
                            type="button"
                            data-testid={`close-period-${p.code}`}
                            disabled={!isOnline || busy}
                            onClick={async () => {
                              const payload = overrideReason.trim()
                                ? {
                                    exception_override: {
                                      reason: overrideReason.trim(),
                                      expires_at_utc: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
                                    },
                                  }
                                : {};
                              await runAction(
                                () => apiClient.closeFiscalPeriod(aeId, p.id, payload),
                                `${p.code} closed`
                              );
                              await loadPreview(p.id);
                            }}
                            className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                          >
                            Close Period
                          </button>
                          <button
                            type="button"
                            data-testid={`annual-close-${p.code}`}
                            disabled={!isOnline || busy}
                            onClick={async () => {
                              await runAction(
                                () =>
                                  apiClient.annualCloseFiscalPeriod(aeId, p.id, {
                                    closing_date: p.end_date,
                                    description: annualDesc.trim() || "Year-End Closing",
                                  }),
                                `${p.code} annual close posted`
                              );
                            }}
                            className="px-2 py-1 rounded bg-indigo-700 text-white text-[11px]"
                          >
                            Annual Close
                          </button>
                        </>
                      )}

                      {p.status === "closed" && (
                        <>
                          {hasPerm(tenantContext, "fiscal_period.close") && !pendingReq && (
                            <button
                              type="button"
                              data-testid={`request-reopen-${p.code}`}
                              disabled={!isOnline || busy}
                              onClick={() =>
                                void runAction(
                                  () =>
                                    apiClient.requestReopenFiscalPeriod(
                                      aeId,
                                      p.id,
                                      reopenReason.trim() || "Post-close audit adjustment"
                                    ),
                                  `Reopen requested for ${p.code}`
                                )
                              }
                              className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-amber-400 text-amber-800 dark:text-amber-300 text-[11px]"
                            >
                              <Unlock className="w-3 h-3" />
                              <span>Request Reopen</span>
                            </button>
                          )}

                          {hasPerm(tenantContext, "fiscal_period.reopen") && (
                            <button
                              type="button"
                              data-testid={`approve-reopen-${p.code}`}
                              disabled={!isOnline || busy}
                              onClick={() =>
                                void runAction(
                                  () =>
                                    apiClient.reopenFiscalPeriod(aeId, p.id, {
                                      ...(pendingReq ? { reopen_request_id: pendingReq.id } : {}),
                                      reason: reopenReason.trim() || "Approved reopen for adjustment",
                                    }),
                                  `${p.code} reopened`
                                )
                              }
                              className="px-2 py-1 rounded bg-amber-600 text-white text-[11px]"
                            >
                              {pendingReq ? "Approve Reopen" : "Reopen"}
                            </button>
                          )}

                          {hasPerm(tenantContext, "fiscal_period.lock") && (
                            <button
                              type="button"
                              data-testid={`lock-period-${p.code}`}
                              disabled={!isOnline || busy}
                              onClick={() =>
                                void runAction(
                                  () => apiClient.lockFiscalPeriod(aeId, p.id),
                                  `${p.code} locked irreversibly`
                                )
                              }
                              className="inline-flex items-center gap-0.5 px-2 py-1 rounded bg-rose-700 text-white text-[11px]"
                            >
                              <Lock className="w-3 h-3" />
                              <span>Lock</span>
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {preview && (
        <section
          data-testid="period-close-checklist-card"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold flex items-center gap-2">
              {preview.ready_to_close ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              )}
              <span data-testid="checklist-ready-status">
                Close Checklist: {preview.period.code} —{" "}
                {preview.ready_to_close ? "READY TO CLOSE" : "BLOCKED BY VARIANCES"}
              </span>
            </h3>
            <span className="text-xs font-mono-tabular text-slate-500">
              TB Net: {preview.checklist.trial_balance_net_minor} | Pending Depr: {preview.checklist.pending_depreciation_assets_count} | FX Pending: {preview.checklist.fx_revaluation_complete ? "No" : "Yes"}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            {preview.checklist.subledger_reconciliations.map((row) => (
              <div
                key={row.subledger_code}
                className={`p-3 rounded border ${
                  row.reconciled
                    ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/30"
                    : "border-rose-200 bg-rose-50/50 dark:border-rose-800 dark:bg-rose-950/30"
                }`}
              >
                <div className="font-semibold">{row.subledger_code}</div>
                <div className="font-mono-tabular mt-1">Var: {row.variance_minor}</div>
              </div>
            ))}
          </div>

          {!preview.ready_to_close && (
            <div className="space-y-2 text-xs">
              <div className="font-semibold text-amber-700 dark:text-amber-300">
                Blocking Variances ({preview.variances.length}):
              </div>
              <pre className="p-3 rounded bg-slate-50 dark:bg-slate-950 overflow-x-auto text-[11px] font-mono-tabular">
                {JSON.stringify(preview.variances, null, 2)}
              </pre>
              {(tenantContext.actorRoleCode === "owner" || tenantContext.actorRoleCode === "admin") && (
                <input
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Optional Owner/Admin exception override reason (min 5 chars)..."
                  className="w-full px-3 py-1.5 text-xs rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950"
                />
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
