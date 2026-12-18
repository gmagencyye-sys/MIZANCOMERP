import React, { useState, useEffect, useCallback } from "react";
import {
  CANONICAL_WEB_NOTIFICATION_CATEGORIES,
  type MizanWebApiClient,
  type WebNotification,
  type WebNotificationCategory,
  type WebNotificationPreferences,
  type EvaluateAlertsResult,
} from "../../api/mizanApiClient";
import type { LocaleCode, Dictionary } from "../../domain/i18n";

const CATEGORY_LABELS: Record<WebNotificationCategory, { readonly ar: string; readonly en: string }> = {
  BATCH_EXPIRING: { ar: "قرب انتهاء صلاحية دفعة", en: "Batch Expiring Soon" },
  BATCH_EXPIRED: { ar: "دفعة منتهية الصلاحية", en: "Batch Expired" },
  STOCK_LOW: { ar: "انخفاض المخزون", en: "Low Stock" },
  INSTALLMENT_DUE: { ar: "استحقاق قسط", en: "Installment Due" },
  AR_INVOICE_OVERDUE: { ar: "فاتورة عميل متأخرة", en: "AR Invoice Overdue" },
  AP_BILL_DUE: { ar: "فاتورة مورد مستحقة", en: "AP Bill Due" },
  APPROVAL_PENDING: { ar: "بانتظار الاعتماد", en: "Approval Pending" },
  TEAM_INVITATION: { ar: "دعوة فريق", en: "Team Invitation" },
  TEAM_ROLE_CHANGED: { ar: "تغيير صلاحية عضو", en: "Team Role Changed" },
  FISCAL_PERIOD_CLOSING: { ar: "إقفال فترة مالية", en: "Fiscal Period Closing" },
  RECONCILIATION_ALERT: { ar: "تنبيه مطابقة وتسوية", en: "Reconciliation Alert" },
  SECURITY_ALERT: { ar: "تنبيه أمني (إلزامي)", en: "Security Alert (Locked)" },
  SYSTEM_BACKUP: { ar: "نسخ احتياطي / نظام", en: "System Backup" },
};

export interface NotificationsCenterViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly apiClient: MizanWebApiClient;
  readonly accountingEntityId: string;
  readonly onUnreadCountChanged?: (count: number) => void;
  readonly initialTab?: "feed" | "preferences";
  readonly initialPreferences?: WebNotificationPreferences | null;
}

export const NotificationsCenterView: React.FC<NotificationsCenterViewProps> = ({
  locale,
  dict,
  isOnline,
  apiClient,
  accountingEntityId,
  onUnreadCountChanged,
  initialTab = "feed",
  initialPreferences = null,
}) => {
  const isAr = locale === "ar";
  const [tab, setTab] = useState<"feed" | "preferences">(initialTab);
  const [notifications, setNotifications] = useState<readonly WebNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>("unread");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");

  // Preferences
  const [prefsScope, setPrefsScope] = useState<"entity" | "global">(
    initialPreferences?.accounting_entity_id === null && !accountingEntityId ? "global" : "entity"
  );
  const [prefs, setPrefs] = useState<WebNotificationPreferences | null>(initialPreferences);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [evalResult, setEvalResult] = useState<EvaluateAlertsResult | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);

  const loadNotifications = useCallback(async () => {
    if (!isOnline) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.listMyNotifications({
        accountingEntityId: accountingEntityId || undefined,
        status: statusFilter === "all" ? undefined : statusFilter,
      });
      if (res.ok && res.data) {
        setNotifications(res.data);
        const unread = res.data.filter((n) => n.status === "unread").length;
        onUnreadCountChanged?.(unread);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load notifications");
    } finally {
      setLoading(false);
    }
  }, [accountingEntityId, apiClient, isOnline, statusFilter, onUnreadCountChanged]);

  const loadPreferences = useCallback(async () => {
    if (!isOnline) return;
    setPrefsBusy(true);
    try {
      const targetEntityId = prefsScope === "entity" && accountingEntityId ? accountingEntityId : null;
      const res = await apiClient.getMyNotificationPreferences(targetEntityId);
      if (res.ok && res.data) {
        setPrefs(res.data);
      }
    } catch {
      // ignore
    } finally {
      setPrefsBusy(false);
    }
  }, [accountingEntityId, apiClient, isOnline, prefsScope]);

  useEffect(() => {
    if (tab === "feed") {
      void loadNotifications();
    } else {
      void loadPreferences();
    }
  }, [tab, loadNotifications, loadPreferences]);

  const handleMarkRead = async (id: string) => {
    try {
      const res = await apiClient.markMyNotificationRead(id);
      if (res.ok) {
        await loadNotifications();
      }
    } catch {
      // ignore
    }
  };

  const handleDismiss = async (id: string) => {
    try {
      const res = await apiClient.dismissMyNotification(id);
      if (res.ok) {
        await loadNotifications();
      }
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await apiClient.markAllMyNotificationsRead();
      if (res.ok) {
        setMessage(
          isAr
            ? `تم تحديد ${res.data?.updated_count ?? 0} إشعار كمقروء.`
            : `Marked ${res.data?.updated_count ?? 0} notifications as read.`
        );
        await loadNotifications();
      }
    } catch {
      // ignore
    }
  };

  const handleEvaluateAlerts = async () => {
    if (!accountingEntityId) return;
    setEvalBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.evaluateAlerts(accountingEntityId);
      if (res.ok && res.data) {
        setEvalResult(res.data);
        setMessage(
          isAr
            ? `تم تقييم التنبيهات: تم إنشاء ${res.data.alerts_generated_count} إشعار جديد.`
            : `Evaluated alerts: generated ${res.data.alerts_generated_count} new notifications.`
        );
        await loadNotifications();
      } else {
        setError(res.errorMessage || "Failed to evaluate alerts");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error evaluating alerts");
    } finally {
      setEvalBusy(false);
    }
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefs) return;
    setPrefsBusy(true);
    setError(null);
    setMessage(null);
    try {
      const targetEntityId = prefsScope === "entity" && accountingEntityId ? accountingEntityId : null;
      const res = await apiClient.updateMyNotificationPreferences({
        accounting_entity_id: targetEntityId,
        global_enabled: prefs.global_enabled,
        expiry_alerts_enabled: prefs.expiry_alerts_enabled,
        expiry_lead_days: prefs.expiry_lead_days,
        lead_days: prefs.lead_days,
        reminder_time_local: prefs.reminder_time_local,
        timezone: prefs.timezone,
        quiet_hours_start: prefs.quiet_hours_start?.trim() || null,
        quiet_hours_end: prefs.quiet_hours_end?.trim() || null,
        categories: {
          ...prefs.categories,
          SECURITY_ALERT: true,
        },
        channels: {
          ...prefs.channels,
          in_app: true,
        },
      });
      if (res.ok && res.data) {
        setPrefs(res.data);
        setMessage(isAr ? "تم حفظ تفضيلات الإشعارات بنجاح." : "Notification preferences saved successfully.");
      } else {
        setError(res.errorMessage || "Failed to save preferences");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error saving preferences");
    } finally {
      setPrefsBusy(false);
    }
  };

  const filteredNotifications = notifications.filter((n) => {
    if (categoryFilter !== "ALL" && n.category !== categoryFilter) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {dict.notificationsCenterTitle}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {isAr
                ? "تنبيهات قرب انتهاء الصلاحية ونقص المخزون والاعتمادات وأمان الحساب مع عزل المعاملات وقنوات التسليم الآمنة (M51)."
                : "Expiry alerts, low-stock notifications, approvals, and security alerts isolated by principal ID (M51)."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleEvaluateAlerts}
              disabled={evalBusy || !isOnline || !accountingEntityId}
              className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
            >
              {evalBusy ? (isAr ? "جارٍ التقييم..." : "Evaluating...") : (isAr ? "فحص وتوليد التنبيهات" : "Evaluate Live Alerts")}
            </button>
          </div>
        </div>

        {message && (
          <div className="mb-4 p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-md text-xs text-emerald-700 dark:text-emerald-300">
            {message}
          </div>
        )}

        {evalResult && (
          <div className="mb-4 p-3 bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 rounded-md text-xs text-teal-800 dark:text-teal-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="font-semibold">{isAr ? "التنبيهات المنشأة:" : "Alerts Generated:"}</span>{" "}
              {evalResult.alerts_generated_count}
            </div>
            <div>
              <span className="font-semibold">{isAr ? "وقت التقييم:" : "Evaluated At:"}</span>{" "}
              <span className="font-mono">{evalResult.evaluated_at_utc}</span>
            </div>
            <div>
              <span className="font-semibold">{isAr ? "عدد الإشعارات المضافة:" : "Alert Count in Response:"}</span>{" "}
              {evalResult.alerts.length}
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Tab switcher */}
        <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 mb-6">
          <button
            type="button"
            onClick={() => setTab("feed")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === "feed"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "صندوق الإشعارات الواردة" : "Notifications Feed"}
          </button>
          <button
            type="button"
            onClick={() => setTab("preferences")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === "preferences"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "تفضيلات وقنوات التنبيه" : "Alert Preferences & Channels"}
          </button>
        </div>

        {/* Feed Tab */}
        {tab === "feed" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-md border border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500">{isAr ? "الحالة:" : "Status:"}</span>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800"
                  >
                    <option value="unread">{isAr ? "غير المقروءة فقط" : "Unread Only"}</option>
                    <option value="all">{isAr ? "جميع الإشعارات" : "All"}</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500">{isAr ? "التصنيف:" : "Category:"}</span>
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800"
                  >
                    <option value="ALL">{isAr ? "الكل" : "All"}</option>
                    {CANONICAL_WEB_NOTIFICATION_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat} — {isAr ? CATEGORY_LABELS[cat].ar : CATEGORY_LABELS[cat].en}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={loading || !isOnline}
                  className="px-3 py-1 text-xs font-semibold text-teal-700 dark:text-teal-300 border border-teal-600 rounded hover:bg-teal-50 dark:hover:bg-teal-950/30 transition-colors"
                >
                  {isAr ? "تحديد الكل كمقروء" : "Mark All as Read"}
                </button>
                <button
                  type="button"
                  onClick={loadNotifications}
                  disabled={loading || !isOnline}
                  className="px-3 py-1 text-xs font-semibold text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  {loading ? (isAr ? "تحميل..." : "Loading...") : (isAr ? "تحديث" : "Refresh")}
                </button>
              </div>
            </div>

            {/* Notifications Feed List */}
            <div className="space-y-3">
              {filteredNotifications.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                  {loading ? (isAr ? "جارٍ جلب الإشعارات..." : "Fetching notifications...") : (isAr ? "لا توجد إشعارات تطابق الفلتر" : "No notifications match this filter")}
                </div>
              ) : (
                filteredNotifications.map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 rounded-lg border transition-colors ${
                      n.status === "unread"
                        ? "bg-white dark:bg-slate-900 border-teal-500/50 shadow-xs"
                        : "bg-slate-50/50 dark:bg-slate-800/30 border-slate-200 dark:border-slate-800 opacity-80"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 mb-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            n.severity === "CRITICAL"
                              ? "bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                              : n.severity === "WARNING"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                              : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {n.severity}
                        </span>
                        <span className="text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                          {n.category}
                        </span>
                        <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          {n.title}
                        </h4>
                      </div>

                      <div className="text-[10px] text-slate-500 whitespace-nowrap">
                        {new Date(n.created_at_utc).toLocaleString()}
                      </div>
                    </div>

                    <p className="text-xs text-slate-700 dark:text-slate-300 mb-3">
                      {n.body}
                    </p>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 border-t border-slate-100 dark:border-slate-800 pt-2">
                      <div className="font-mono text-[10px] truncate max-w-xs">
                        dedupe: {n.dedupe_key}
                      </div>

                      <div className="flex items-center gap-3">
                        {n.status === "unread" && (
                          <button
                            type="button"
                            onClick={() => handleMarkRead(n.id)}
                            className="text-xs font-semibold text-teal-600 hover:text-teal-800"
                          >
                            {isAr ? "تحديد كمقروء" : "Mark as read"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDismiss(n.id)}
                          className="text-xs text-slate-400 hover:text-slate-600"
                        >
                          {isAr ? "تجاهل" : "Dismiss"}
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Preferences Tab */}
        {tab === "preferences" && prefs && (
          <form onSubmit={handleSavePreferences} className="space-y-5 max-w-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-md bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {isAr ? "نطاق التفضيلات:" : "Preferences Scope:"}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!accountingEntityId}
                  onClick={() => setPrefsScope("entity")}
                  className={`px-3 py-1 text-xs font-semibold rounded transition-colors ${
                    prefsScope === "entity"
                      ? "bg-[#155E59] text-white"
                      : "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700"
                  }`}
                >
                  {isAr ? "المنشأة الحالية" : "Current Entity"}
                </button>
                <button
                  type="button"
                  onClick={() => setPrefsScope("global")}
                  className={`px-3 py-1 text-xs font-semibold rounded transition-colors ${
                    prefsScope === "global"
                      ? "bg-[#155E59] text-white"
                      : "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700"
                  }`}
                >
                  {isAr ? "التفضيل العام للحساب" : "Account Global Default"}
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={prefs.global_enabled}
                  onChange={(e) => setPrefs({ ...prefs, global_enabled: e.target.checked })}
                  className="rounded text-teal-600"
                />
                {isAr
                  ? "تفعيل التنبيهات الاختيارية (تبقى تنبيهات الأمان مفعّلة دائماً)"
                  : "Enable Elective Notifications (Security Alerts Stay Active)"}
              </label>

              <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={prefs.expiry_alerts_enabled}
                  onChange={(e) => setPrefs({ ...prefs, expiry_alerts_enabled: e.target.checked })}
                  className="rounded text-teal-600"
                />
                {isAr ? "تفعيل تنبيهات انتهاء الصلاحية (FEFO Alerts)" : "Enable Expiry & Batch Tracking Alerts"}
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "أيام التنبيه المسبق للصلاحية" : "Expiry Lead Days"}
                </label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={prefs.expiry_lead_days}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650) {
                      setPrefs({ ...prefs, expiry_lead_days: parsed });
                    }
                  }}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "وقت التذكير اليومي (HH:MM)" : "Daily Reminder Time (HH:MM)"}
                </label>
                <input
                  type="text"
                  value={prefs.reminder_time_local}
                  onChange={(e) => setPrefs({ ...prefs, reminder_time_local: e.target.value })}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "المنطقة الزمنية" : "Timezone"}
                </label>
                <input
                  type="text"
                  value={prefs.timezone}
                  onChange={(e) => setPrefs({ ...prefs, timezone: e.target.value })}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "بداية ساعات الهدوء (HH:MM)" : "Quiet Hours Start (HH:MM)"}
                </label>
                <input
                  type="text"
                  value={prefs.quiet_hours_start ?? ""}
                  placeholder="22:00"
                  onChange={(e) =>
                    setPrefs({ ...prefs, quiet_hours_start: e.target.value.trim() || null })
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "نهاية ساعات الهدوء (HH:MM)" : "Quiet Hours End (HH:MM)"}
                </label>
                <input
                  type="text"
                  value={prefs.quiet_hours_end ?? ""}
                  placeholder="07:00"
                  onChange={(e) =>
                    setPrefs({ ...prefs, quiet_hours_end: e.target.value.trim() || null })
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>
            </div>

            <div className="pt-2">
              <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                {isAr
                  ? `فئات التنبيه المعتمدة (${CANONICAL_WEB_NOTIFICATION_CATEGORIES.length} فئة)`
                  : `Notification Categories (${CANONICAL_WEB_NOTIFICATION_CATEGORIES.length} Canonical)`}
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-300">
                {CANONICAL_WEB_NOTIFICATION_CATEGORIES.map((cat) => {
                  const locked = cat === "SECURITY_ALERT";
                  const enabled = locked ? true : (prefs.categories[cat] ?? true);
                  return (
                    <label
                      key={cat}
                      className={`flex items-center justify-between gap-2 p-2 rounded border ${
                        locked
                          ? "bg-amber-50/50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800"
                          : "bg-slate-50/50 dark:bg-slate-800/30 border-slate-200 dark:border-slate-800"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={enabled}
                          disabled={locked}
                          onChange={(e) =>
                            setPrefs({
                              ...prefs,
                              categories: { ...prefs.categories, [cat]: e.target.checked },
                            })
                          }
                          className="rounded text-teal-600"
                        />
                        <span>{isAr ? CATEGORY_LABELS[cat].ar : CATEGORY_LABELS[cat].en}</span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">{cat}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="pt-2">
              <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                {isAr ? "قنوات التسليم الآمنة (Fail-Closed)" : "Delivery Channels (Fail-Closed)"}
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
                <label className="flex items-center gap-2 p-2 rounded border border-amber-200 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20">
                  <input type="checkbox" checked={true} disabled className="rounded text-teal-600" />
                  <span>{isAr ? "in_app (مفعّلة دائماً لأمان الحساب)" : "in_app (Always Locked On)"}</span>
                </label>
                <label className="flex items-center gap-2 p-2 rounded border border-slate-200 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={prefs.channels["email"] ?? false}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        channels: { ...prefs.channels, email: e.target.checked },
                      })
                    }
                    className="rounded text-teal-600"
                  />
                  <span>{isAr ? "email (Fail-Closed حتى تهيئة المزوّد)" : "email (Fail-Closed without provider)"}</span>
                </label>
                <label className="flex items-center gap-2 p-2 rounded border border-slate-200 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={prefs.channels["sms"] ?? false}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        channels: { ...prefs.channels, sms: e.target.checked },
                      })
                    }
                    className="rounded text-teal-600"
                  />
                  <span>{isAr ? "sms (Fail-Closed حتى تهيئة المزوّد)" : "sms (Fail-Closed without provider)"}</span>
                </label>
                <label className="flex items-center gap-2 p-2 rounded border border-slate-200 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={prefs.channels["browser_push"] ?? false}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        channels: { ...prefs.channels, browser_push: e.target.checked },
                      })
                    }
                    className="rounded text-teal-600"
                  />
                  <span>{isAr ? "browser_push (إشعارات المتصفح الآمنة)" : "browser_push (Fail-Closed Web Push)"}</span>
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={prefsBusy || !isOnline}
              className="px-5 py-2.5 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50"
            >
              {prefsBusy ? (isAr ? "جارٍ الحفظ..." : "Saving...") : (isAr ? "حفظ التفضيلات" : "Save Preferences")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
