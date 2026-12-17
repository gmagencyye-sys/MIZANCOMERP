import React, { useMemo, useState } from "react";
import { Globe2, RefreshCw, RotateCcw } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3ExchangeRate,
  Batch3ExchangeRateProposal,
  Batch3FxRevaluationBatch,
  EntityContextData,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatApiError,
  formatMoneySafe,
  hasPerm,
  resolveDefaultPeriodDate,
  useBusyAction,
  type Batch3Feedback,
} from "./Batch3Shared";

interface FxRatesRevalViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
  readonly exchangeRates: readonly Batch3ExchangeRate[];
  readonly proposals: readonly Batch3ExchangeRateProposal[];
  readonly revaluations: readonly Batch3FxRevaluationBatch[];
  readonly onRefreshAll: () => Promise<void>;
}

export const FxRatesRevalView: React.FC<FxRatesRevalViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
  exchangeRates,
  proposals,
  revaluations,
  onRefreshAll,
}) => {
  const [feedback, setFeedback] = useState<Batch3Feedback | null>(null);
  const { busy, runAction } = useBusyAction(setFeedback, onRefreshAll, locale);

  const aeId = tenantContext.accountingEntityId.trim();
  const baseCurrency = entityContext?.base_currency?.code ?? tenantContext.currencyCode ?? "";
  const baseScale = entityContext?.base_currency?.minor_unit_scale ?? tenantContext.currencyScale ?? 2;
  const openPeriods = useMemo(
    () => (entityContext?.fiscal_periods ?? []).filter((p) => p.status === "open"),
    [entityContext]
  );
  const defaultPeriodId = tenantContext.fiscalPeriodId || openPeriods[0]?.id || "";
  const defaultDate = resolveDefaultPeriodDate(entityContext, defaultPeriodId);
  const foreignCurrencies = useMemo(
    () => (entityContext?.currencies ?? []).filter((c) => !c.is_base),
    [entityContext]
  );

  // Proposal Form
  const [fromCurr, setFromCurr] = useState("");
  const [effDate, setEffDate] = useState("");
  const [propRate, setPropRate] = useState("1.150000");
  const [propSource, setPropSource] = useState("Central Bank Closing");
  const [reviewNote, setReviewNote] = useState("");

  // Revaluation Batch Form
  const [revalPeriodId, setRevalPeriodId] = useState("");
  const [revalDate, setRevalDate] = useState("");
  const [revalPolicy, setRevalPolicy] = useState<"manual_or_explicit" | "next_period_auto_reverse">("manual_or_explicit");
  const [selectedBatch, setSelectedBatch] = useState<Batch3FxRevaluationBatch | null>(null);
  const [revReason, setRevReason] = useState("");

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
          <Globe2 className="w-5 h-5 text-[#155E59]" />
          <span>{locale === "ar" ? "أسعار الصرف وإعادة التقييم (FX)" : "FX Governance & Monetary Revaluation"}</span>
        </h1>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
          {locale === "ar"
            ? "مقترحات أسعار الصرف ثنائية الاعتماد، دفتر أسعار الصرف غير القابل للتعديل، وإعادة تقييم الحسابات النقدية فقط."
            : "Maker-Checker FX proposals, append-only rate revisions, and monetary-only unrealized FX revaluation batches."}
        </p>
      </div>

      <Batch3FeedbackBanner feedback={feedback} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Propose FX Rate */}
        {hasPerm(tenantContext, "exchange_rate.append") && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await runAction(
                () =>
                  apiClient.proposeExchangeRate(aeId, {
                    from_currency: fromCurr || foreignCurrencies[0]?.code || baseCurrency,
                    to_currency: baseCurrency,
                    effective_date: effDate || defaultDate,
                    proposed_rate: propRate.trim(),
                    source: propSource.trim(),
                  }),
                "FX rate proposal submitted"
              );
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold">{locale === "ar" ? "اقتراح سعر صرف جديد" : "Propose Exchange Rate"}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <select
                data-testid="fx-from-currency-select"
                value={fromCurr || foreignCurrencies[0]?.code || ""}
                onChange={(e) => setFromCurr(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {foreignCurrencies.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} -&gt; {baseCurrency}
                  </option>
                ))}
              </select>
              <input
                type="date"
                data-testid="fx-effective-date-input"
                value={effDate || defaultDate}
                onChange={(e) => setEffDate(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                data-testid="fx-rate-input"
                required
                dir="ltr"
                value={propRate}
                onChange={(e) => setPropRate(e.target.value)}
                placeholder="1.200000"
                className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                data-testid="fx-source-input"
                required
                value={propSource}
                onChange={(e) => setPropSource(e.target.value)}
                placeholder="Source"
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <button
              type="submit"
              data-testid="submit-fx-proposal-btn"
              disabled={!isOnline || busy || foreignCurrencies.length === 0}
              className="px-4 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold disabled:opacity-40"
            >
              {locale === "ar" ? "إرسال المقترح" : "Submit FX Proposal"}
            </button>
          </form>
        )}

        {/* Create FX Revaluation Batch */}
        {hasPerm(tenantContext, "journal_entry.post") && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const pId = revalPeriodId || defaultPeriodId;
              const p = entityContext?.fiscal_periods.find((x) => x.id === pId);
              const d = revalDate || p?.end_date || defaultDate;
              await runAction(
                () =>
                  apiClient.createFxRevaluation(aeId, {
                    fiscal_period_id: pId,
                    revaluation_date: d,
                    exchange_rate_date: d,
                    reversal_policy: revalPolicy,
                  }),
                "FX revaluation preview generated"
              );
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold">{locale === "ar" ? "تشغيل إعادة تقييم العملات الأجنبية" : "Create FX Revaluation Batch"}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <select
                data-testid="fx-reval-period-select"
                value={revalPeriodId || defaultPeriodId}
                onChange={(e) => setRevalPeriodId(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {openPeriods.map((p) => (
                  <option key={p.id} value={p.id}>{p.period_code} ({p.end_date})</option>
                ))}
              </select>
              <input
                type="date"
                data-testid="fx-reval-date-input"
                value={revalDate || entityContext?.fiscal_periods.find((p) => p.id === (revalPeriodId || defaultPeriodId))?.end_date || defaultDate}
                onChange={(e) => setRevalDate(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={revalPolicy}
                onChange={(e) => setRevalPolicy(e.target.value as typeof revalPolicy)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="manual_or_explicit">manual_or_explicit</option>
                <option value="next_period_auto_reverse">next_period_auto_reverse</option>
              </select>
            </div>
            <button
              type="submit"
              data-testid="create-fx-reval-btn"
              disabled={!isOnline || busy}
              className="px-4 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold disabled:opacity-40"
            >
              {locale === "ar" ? "معاينة إعادة التقييم النقدي" : "Preview Monetary Revaluation"}
            </button>
          </form>
        )}
      </div>

      {/* Proposals Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{locale === "ar" ? "مقترحات أسعار الصرف" : "FX Rate Proposals (Maker-Checker)"}</h3>
          <input
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="Review note..."
            className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 px-3 text-start">Doc #</th>
                <th className="py-2 px-3 text-start">Pair</th>
                <th className="py-2 px-3 text-start">Effective</th>
                <th className="py-2 px-3 text-end">Rate</th>
                <th className="py-2 px-3 text-start">Status</th>
                <th className="py-2 px-3 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {proposals.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 px-3 font-mono-tabular font-semibold">{p.document_number}</td>
                  <td className="py-2 px-3 font-mono-tabular">{p.from_currency}/{p.to_currency}</td>
                  <td className="py-2 px-3 font-mono-tabular">{p.effective_date}</td>
                  <td className="py-2 px-3 text-end font-mono-tabular">{p.proposed_rate}</td>
                  <td className="py-2 px-3 uppercase font-semibold">{p.status}</td>
                  <td className="py-2 px-3 text-end space-x-1.5">
                    {p.status === "pending" && hasPerm(tenantContext, "approval.approve") && (
                      <>
                        <button
                          type="button"
                          data-testid={`approve-fx-${p.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () =>
                                apiClient.reviewExchangeRateProposal(aeId, p.id, {
                                  decision: "approved",
                                  review_note: reviewNote.trim() || "Approved",
                                }),
                              `${p.document_number} approved`
                            )
                          }
                          className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          data-testid={`reject-fx-${p.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () =>
                                apiClient.reviewExchangeRateProposal(aeId, p.id, {
                                  decision: "rejected",
                                  review_note: reviewNote.trim() || "Rejected",
                                }),
                              `${p.document_number} rejected`
                            )
                          }
                          className="px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Revaluation Batches Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{locale === "ar" ? "دفعات إعادة تقييم العملات" : "FX Revaluation Batches"}</h3>
          <input
            value={revReason}
            onChange={(e) => setRevReason(e.target.value)}
            placeholder="Reversal reason..."
            className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 px-3 text-start">Doc #</th>
                <th className="py-2 px-3 text-start">Date</th>
                <th className="py-2 px-3 text-start">Status</th>
                <th className="py-2 px-3 text-end">Unrealized Gain/Loss</th>
                <th className="py-2 px-3 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {revaluations.map((b) => (
                <tr key={b.id}>
                  <td className="py-2 px-3 font-mono-tabular font-semibold">{b.document_number}</td>
                  <td className="py-2 px-3 font-mono-tabular">{b.revaluation_date}</td>
                  <td className="py-2 px-3 uppercase font-semibold">{b.status}</td>
                  <td className="py-2 px-3 text-end font-mono-tabular">
                    {formatMoneySafe(b.total_gain_loss_base_minor, baseScale, baseCurrency)}
                  </td>
                  <td className="py-2 px-3 text-end space-x-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await apiClient.getFxRevaluation(aeId, b.id);
                        if (res.ok && res.data) setSelectedBatch(res.data);
                        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
                      }}
                      className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px]"
                    >
                      Lines
                    </button>
                    {(b.status === "calculated" || b.status === "preview") && hasPerm(tenantContext, "journal_entry.post") && (
                      <button
                        type="button"
                        data-testid={`review-fx-batch-${b.document_number}`}
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () => apiClient.transitionFxRevaluation(aeId, b.id, { action: "review" }),
                            `${b.document_number} reviewed`
                          )
                        }
                        className="px-2 py-1 rounded bg-slate-700 text-white text-[11px]"
                      >
                        Review
                      </button>
                    )}
                    {b.status === "reviewed" && hasPerm(tenantContext, "approval.approve") && (
                      <button
                        type="button"
                        data-testid={`approve-fx-batch-${b.document_number}`}
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () => apiClient.transitionFxRevaluation(aeId, b.id, { action: "approve" }),
                            `${b.document_number} approved`
                          )
                        }
                        className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                      >
                        Approve
                      </button>
                    )}
                    {b.status === "approved" && hasPerm(tenantContext, "journal_entry.post") && (
                      <button
                        type="button"
                        data-testid={`post-fx-batch-${b.document_number}`}
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () => apiClient.transitionFxRevaluation(aeId, b.id, { action: "post", confirm_post: true }),
                            `${b.document_number} posted`
                          )
                        }
                        className="px-2 py-1 rounded bg-indigo-700 text-white text-[11px]"
                      >
                        Post
                      </button>
                    )}
                    {b.status === "posted" && !b.reversal_of_id && hasPerm(tenantContext, "journal_entry.reverse") && (
                      <button
                        type="button"
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () =>
                              apiClient.reverseFxRevaluation(aeId, b.id, {
                                reversal_date: b.revaluation_date,
                                reason: revReason.trim() || "FX revaluation reversal",
                              }),
                            `${b.document_number} reversed`
                          )
                        }
                        className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reverse</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {selectedBatch?.lines && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
            <h4 className="text-xs font-semibold mb-2">
              {selectedBatch.document_number} — Monetary Account Lines (Non-monetary excluded)
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 px-2 text-start">Account</th>
                    <th className="py-1.5 px-2 text-start">Class</th>
                    <th className="py-1.5 px-2 text-start">CCY</th>
                    <th className="py-1.5 px-2 text-end">Foreign</th>
                    <th className="py-1.5 px-2 text-end">Carrying Base</th>
                    <th className="py-1.5 px-2 text-end">Closing Rate</th>
                    <th className="py-1.5 px-2 text-end">Delta Base</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {selectedBatch.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="py-1.5 px-2 font-mono-tabular">{l.account_code} - {l.account_name}</td>
                      <td className="py-1.5 px-2">{l.account_class}</td>
                      <td className="py-1.5 px-2 font-mono-tabular">{l.currency_code}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{l.foreign_balance_minor}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{l.carrying_base_minor}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{l.closing_rate}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular font-semibold">{l.unrealized_delta_base_minor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Immutable Exchange Rates Ledger */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{locale === "ar" ? "دفتر أسعار الصرف المعتمد" : "Approved Exchange Rates (Append-Only)"}</h3>
          <button
            type="button"
            onClick={() => void onRefreshAll()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{locale === "ar" ? "تحديث" : "Refresh"}</span>
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <th className="py-1.5 px-3 text-start">Doc #</th>
                <th className="py-1.5 px-3 text-start">Pair</th>
                <th className="py-1.5 px-3 text-start">Effective</th>
                <th className="py-1.5 px-3 text-end">Rate</th>
                <th className="py-1.5 px-3 text-start">Source</th>
                <th className="py-1.5 px-3 text-end">Rev</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {exchangeRates.map((r) => (
                <tr key={r.id}>
                  <td className="py-1.5 px-3 font-mono-tabular">{r.document_number}</td>
                  <td className="py-1.5 px-3 font-mono-tabular">{r.from_currency}/{r.to_currency}</td>
                  <td className="py-1.5 px-3 font-mono-tabular">{r.effective_date}</td>
                  <td className="py-1.5 px-3 text-end font-mono-tabular font-semibold">{r.rate}</td>
                  <td className="py-1.5 px-3">{r.source}</td>
                  <td className="py-1.5 px-3 text-end font-mono-tabular">{r.revision}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
