import React, { useState } from "react";
import { Search } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import {
  WEB_V1_0_THIRTY_THREE_MODULES,
  type WorkspaceSectionId,
} from "../domain/modulesCatalog";

interface OperationalModuleViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly section: Extract<WorkspaceSectionId, "inventory" | "operations">;
  readonly isOnline: boolean;
  readonly onLookupIdempotency: (key: string) => Promise<string>;
}

export const OperationalModuleView: React.FC<OperationalModuleViewProps> = ({
  locale,
  dict,
  section,
  isOnline,
  onLookupIdempotency,
}) => {
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [lookupResult, setLookupResult] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const scopedModules = WEB_V1_0_THIRTY_THREE_MODULES.filter((m) => m.section === section);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!idempotencyKey.trim() || !isOnline) return;
    setLoading(true);
    try {
      const res = await onLookupIdempotency(idempotencyKey.trim());
      setLookupResult(res);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          {section === "inventory" ? dict.inventoryHeading : dict.operationsHeading}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          {section === "inventory"
            ? locale === "ar"
              ? "حراس CON-05 للمستودعات، طبقات FIFO، التحويلات المخزنية، والجرد الدوري عبر الخادم الموحّد."
              : "CON-05 warehouse guards, FIFO layers, stock transfers, and inventory counts via the unified backend."
            : locale === "ar"
              ? "النقدية، التحويلات البنكية، الأصول الثابتة، الإهلاك، الاعتمادات، واسترداد مفاتيح منع التكرار."
              : "Cash accounts, treasury transfers, fixed assets, depreciation, approvals, and idempotency recovery."}
        </p>
      </div>

      {section === "operations" && (
        <form
          onSubmit={handleLookup}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {dict.idempotencyLookupTitle}
          </h2>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              dir="ltr"
              required
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="Idempotency-Key (UUID)"
              className="flex-1 px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <button
              type="submit"
              disabled={!isOnline || loading}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{dict.checkIdempotencyBtn}</span>
            </button>
          </div>
          {lookupResult && (
            <div className="p-3 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-mono-tabular text-slate-800 dark:text-slate-200">
              {lookupResult}
            </div>
          )}
        </form>
      )}

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                <th className="py-2.5 px-4 text-start w-20">
                  {locale === "ar" ? "الرمز" : "Code"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "الوحدة" : "Module"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "نقطة النهاية" : "REST Endpoint"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "الصلاحية المطلوبة" : "Required Permission"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {scopedModules.map((m) => (
                <tr key={m.code}>
                  <td className="py-2.5 px-4 font-mono-tabular font-semibold">{m.code}</td>
                  <td className="py-2.5 px-4 font-medium">
                    {locale === "ar" ? m.nameAr : m.nameEn}
                  </td>
                  <td dir="ltr" className="py-2.5 px-4 font-mono-tabular text-slate-600 dark:text-slate-400">
                    /api/v1/entities/:aeId{m.canonicalPath}
                  </td>
                  <td dir="ltr" className="py-2.5 px-4 font-mono-tabular text-slate-600 dark:text-slate-400">
                    {m.requiredReadPermission}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
