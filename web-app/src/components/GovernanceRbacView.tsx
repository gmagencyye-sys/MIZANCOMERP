import React, { useMemo, useState } from "react";
import { Download, Search } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import { buildSafeCsv, triggerCsvDownload } from "../domain/csvSanitizer";
import type { AuditEventRecord, RbacCatalogResponse } from "../api/mizanApiClient";

interface GovernanceRbacViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly rbacCatalog: RbacCatalogResponse | null;
  readonly auditEvents: readonly AuditEventRecord[];
}

export const GovernanceRbacView: React.FC<GovernanceRbacViewProps> = ({
  locale,
  dict,
  rbacCatalog,
  auditEvents,
}) => {
  const [permQuery, setPermQuery] = useState("");

  const filteredPermissions = useMemo(() => {
    const perms = rbacCatalog?.permissions ?? [];
    const q = permQuery.trim().toLowerCase();
    if (!q) return perms;
    return perms.filter(
      (p) =>
        p.key.toLowerCase().includes(q) ||
        p.resource.toLowerCase().includes(q) ||
        p.moduleCode.toLowerCase().includes(q)
    );
  }, [rbacCatalog, permQuery]);

  const handleExportAuditCsv = () => {
    const headers = [
      "Audit ID",
      "Action",
      "Target Table",
      "Target ID",
      "Actor User ID",
      "Created At (UTC)",
    ];
    const rows = auditEvents.map((ev) => [
      ev.id,
      ev.action_type,
      ev.target_table,
      ev.target_id,
      ev.actor_user_id,
      ev.created_at,
    ]);
    triggerCsvDownload("mizan-audit-log.csv", buildSafeCsv(headers, rows));
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          {dict.governanceHeading}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          {dict.governanceSubtitle}
        </p>
      </div>

      {/* Canonical 187-Permission Catalog */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs font-mono-tabular text-slate-700 dark:text-slate-300">
            {rbacCatalog
              ? `${rbacCatalog.canonical_count} total (${rbacCatalog.core_count} core + ${rbacCatalog.media_identity_count} media/identity)`
              : locale === "ar"
                ? "187 صلاحية معيارية (يتطلب ربط الخادم للعرض الحي)"
                : "187 canonical keys (connect backend to load live catalog)"}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3 pointer-events-none" />
            <input
              type="search"
              value={permQuery}
              onChange={(e) => setPermQuery(e.target.value)}
              placeholder={
                locale === "ar" ? "تصفية الصلاحيات..." : "Filter permission keys..."
              }
              className="ps-8 pe-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-60 max-w-full"
            />
          </div>
        </div>

        {filteredPermissions.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            {dict.noDataEmptyBody}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <tr className="text-slate-600 dark:text-slate-400">
                  <th className="py-2 px-4 text-start">Permission Key</th>
                  <th className="py-2 px-4 text-start">Module</th>
                  <th className="py-2 px-4 text-start">Category</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredPermissions.map((perm) => (
                  <tr key={perm.key}>
                    <td dir="ltr" className="py-2 px-4 font-mono-tabular font-medium">
                      {perm.key}
                    </td>
                    <td className="py-2 px-4 font-mono-tabular">{perm.moduleCode}</td>
                    <td className="py-2 px-4 font-mono-tabular text-slate-500">
                      {perm.category}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Immutable Audit Events */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {dict.auditLogHeading}
          </h2>
          <button
            type="button"
            onClick={handleExportAuditCsv}
            disabled={auditEvents.length === 0}
            className="no-print inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{dict.exportCsvBtn}</span>
          </button>
        </div>

        {auditEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            {dict.noDataEmptyTitle}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                  <th className="py-2 px-4 text-start">Action</th>
                  <th className="py-2 px-4 text-start">Target</th>
                  <th className="py-2 px-4 text-start">Actor</th>
                  <th className="py-2 px-4 text-end">Timestamp (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {auditEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2 px-4 font-mono-tabular font-semibold">
                      {ev.action_type}
                    </td>
                    <td dir="ltr" className="py-2 px-4 font-mono-tabular">
                      {ev.target_table}:{ev.target_id.slice(0, 8)}
                    </td>
                    <td dir="ltr" className="py-2 px-4 font-mono-tabular">
                      {ev.actor_user_id}
                    </td>
                    <td dir="ltr" className="py-2 px-4 text-end font-mono-tabular">
                      {ev.created_at}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
