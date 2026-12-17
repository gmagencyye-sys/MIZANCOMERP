import React, { useState, useEffect, useCallback } from "react";
import type {
  MizanWebApiClient,
  EntityInvitationItem,
  EntityMemberItem,
} from "../../api/mizanApiClient";
import type { LocaleCode, Dictionary } from "../../domain/i18n";

export interface TeamInvitationsViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly apiClient: MizanWebApiClient;
  readonly accountingEntityId: string;
}

export const TeamInvitationsView: React.FC<TeamInvitationsViewProps> = ({
  locale,
  dict,
  isOnline,
  apiClient,
  accountingEntityId,
}) => {
  const isAr = locale === "ar";
  const [invitations, setInvitations] = useState<readonly EntityInvitationItem[]>([]);
  const [members, setMembers] = useState<readonly EntityMemberItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Invite Form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"owner" | "admin" | "accountant" | "operator" | "viewer">("accountant");
  const [customMsg, setCustomMsg] = useState("");
  const [inviting, setInviting] = useState(false);

  // Accept Form
  const [acceptToken, setAcceptToken] = useState("");
  const [accepting, setAccepting] = useState(false);

  const loadData = useCallback(async () => {
    if (!accountingEntityId || !isOnline) return;
    setLoading(true);
    setError(null);
    try {
      const [invRes, memRes] = await Promise.all([
        apiClient.listInvitations(accountingEntityId),
        apiClient.listEntityMembers(accountingEntityId),
      ]);
      if (invRes.ok && invRes.data) setInvitations(invRes.data);
      if (memRes.ok && memRes.data) setMembers(memRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load team data");
    } finally {
      setLoading(false);
    }
  }, [accountingEntityId, apiClient, isOnline]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.createInvitation(accountingEntityId, {
        invited_email: inviteEmail.trim().toLowerCase(),
        role_code: inviteRole,
        custom_message: customMsg.trim() || undefined,
      });
      if (res.ok) {
        setMessage(
          isAr
            ? `تم إرسال الدعوة إلى ${inviteEmail} بدور ${inviteRole} بنجاح.`
            : `Invitation sent to ${inviteEmail} as ${inviteRole} successfully.`
        );
        setInviteEmail("");
        setCustomMsg("");
        await loadData();
      } else {
        setError(res.errorMessage || "Failed to create invitation");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error sending invitation");
    } finally {
      setInviting(false);
    }
  };

  const handleRevoke = async (invitationId: string) => {
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.revokeInvitation(accountingEntityId, invitationId);
      if (res.ok) {
        setMessage(isAr ? "تم إلغاء الدعوة." : "Invitation revoked.");
        await loadData();
      } else {
        setError(res.errorMessage || "Failed to revoke invitation");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Revoke error");
    }
  };

  const handleUpdateMember = async (
    membershipId: string,
    payload: {
      role_code?: "owner" | "admin" | "accountant" | "operator" | "viewer";
      status?: "active" | "suspended" | "revoked";
    }
  ) => {
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.updateEntityMember(accountingEntityId, membershipId, payload);
      if (res.ok) {
        setMessage(isAr ? "تم تحديث عضوية الفريق بنجاح." : "Member updated successfully.");
        await loadData();
      } else {
        setError(res.errorMessage || "Failed to update member");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update error");
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acceptToken.trim()) return;
    setAccepting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.acceptInvitation({ invitation_token: acceptToken.trim() });
      if (res.ok) {
        setMessage(isAr ? "تم قبول الدعوة بنجاح!" : "Invitation accepted successfully!");
        setAcceptToken("");
        await loadData();
      } else {
        setError(res.errorMessage || "Failed to accept invitation");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Accept error");
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 shadow-xs">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {dict.teamInvitationsTitle}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {isAr
                ? "إرسال الدعوات الموثّقة عبر البريد الإلكتروني، إدارة الصلاحيات والأدوار، وحماية المالك الأخير (Last-Active-Owner Guard)."
                : "Manage verified email invitations, RBAC roles, and member statuses with Last-Active-Owner protection."}
            </p>
          </div>
          <button
            type="button"
            onClick={loadData}
            disabled={loading || !isOnline}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300"
          >
            {loading ? (isAr ? "جارٍ التحميل..." : "Loading...") : (isAr ? "تحديث" : "Refresh")}
          </button>
        </div>

        {message && (
          <div className="mb-4 p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-md text-xs text-emerald-700 dark:text-emerald-300">
            {message}
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Invite Member Form */}
        <form onSubmit={handleSendInvite} className="mb-8 p-4 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-800 space-y-3">
          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
            {isAr ? "دعوة عضو جديد إلى المنشأة" : "Invite New Team Member"}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                {isAr ? "البريد الإلكتروني الموثّق *" : "Verified Email *"}
              </label>
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="colleague@company.com"
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                {isAr ? "الدور الوظيفي (RBAC) *" : "Assigned Role (RBAC) *"}
              </label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value="owner">owner (مالك)</option>
                <option value="admin">admin (مدير)</option>
                <option value="accountant">accountant (محاسب)</option>
                <option value="operator">operator (مشغّل)</option>
                <option value="viewer">viewer (مشاهد)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                {isAr ? "رسالة مخصصة (اختياري)" : "Custom Message (Optional)"}
              </label>
              <input
                type="text"
                value={customMsg}
                onChange={(e) => setCustomMsg(e.target.value)}
                placeholder={isAr ? "مرحباً بك في فريق المحاسبة" : "Welcome to the finance team"}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={inviting || !isOnline}
            className="px-4 py-2 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
          >
            {inviting ? (isAr ? "جارٍ الإرسال..." : "Sending...") : (isAr ? "إرسال الدعوة" : "Send Invitation")}
          </button>
        </form>

        {/* Accept Invitation by Token / ID Form */}
        <form onSubmit={handleAcceptInvite} className="mb-8 p-4 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              {isAr ? "قبول دعوة عبر الرمز أو المعرّف (Token / ID)" : "Accept Invitation by Token or ID"}
            </label>
            <input
              type="text"
              value={acceptToken}
              onChange={(e) => setAcceptToken(e.target.value)}
              placeholder="e.g. inv_tok_... or UUID"
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={accepting || !isOnline}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
          >
            {accepting ? (isAr ? "جارٍ القبول..." : "Accepting...") : (isAr ? "قبول الدعوة" : "Accept Invitation")}
          </button>
        </form>

        {/* Pending Invitations Table */}
        <div className="mb-8">
          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 mb-3">
            {isAr ? "الدعوات المعلقة والصادرة" : "Pending & Issued Invitations"}
          </h3>
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="py-2 px-3 text-start">{isAr ? "البريد الإلكتروني" : "Email"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "الدور" : "Role"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "الحالة" : "Status"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "تاريخ الانتهاء" : "Expires"}</th>
                  <th className="py-2 px-3 text-end">{isAr ? "الإجراء" : "Action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {invitations.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      {isAr ? "لا توجد دعوات حالية" : "No invitations found"}
                    </td>
                  </tr>
                ) : (
                  invitations.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">{inv.invited_email}</td>
                      <td className="py-2 px-3">{inv.role_code}</td>
                      <td className="py-2 px-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                          inv.status === "pending"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                            : inv.status === "accepted"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                        }`}>
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-slate-500">{new Date(inv.expires_at_utc).toLocaleDateString()}</td>
                      <td className="py-2 px-3 text-end">
                        {inv.status === "pending" && (
                          <button
                            type="button"
                            onClick={() => handleRevoke(inv.id)}
                            className="text-xs text-rose-600 hover:text-rose-800 font-semibold"
                          >
                            {isAr ? "إلغاء الدعوة" : "Revoke"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Active Members Table */}
        <div>
          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 mb-3">
            {isAr ? "أعضاء المنشأة الحاليون" : "Current Entity Members"}
          </h3>
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="py-2 px-3 text-start">{isAr ? "الاسم / المستخدم" : "Name / User"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "البريد الإلكتروني" : "Email"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "الدور" : "Role"}</th>
                  <th className="py-2 px-3 text-start">{isAr ? "الحالة" : "Status"}</th>
                  <th className="py-2 px-3 text-end">{isAr ? "تعديل الدور / الحالة" : "Manage"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {members.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      {isAr ? "لا يوجد أعضاء محمّلون" : "No members loaded"}
                    </td>
                  </tr>
                ) : (
                  members.map((m) => (
                    <tr key={m.membership_id}>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                        {m.display_name || m.username}
                      </td>
                      <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{m.email}</td>
                      <td className="py-2 px-3 font-semibold">{m.role_code}</td>
                      <td className="py-2 px-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                          m.status === "active"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : m.status === "suspended"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                            : "bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                        }`}>
                          {m.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-end">
                        <div className="flex items-center justify-end gap-2">
                          <select
                            value={m.role_code}
                            onChange={(e) =>
                              handleUpdateMember(m.membership_id, {
                                role_code: e.target.value as "owner" | "admin" | "accountant" | "operator" | "viewer",
                              })
                            }
                            className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800"
                          >
                            <option value="owner">owner</option>
                            <option value="admin">admin</option>
                            <option value="accountant">accountant</option>
                            <option value="operator">operator</option>
                            <option value="viewer">viewer</option>
                          </select>

                          {m.status === "active" ? (
                            <button
                              type="button"
                              onClick={() => handleUpdateMember(m.membership_id, { status: "suspended" })}
                              className="px-2 py-1 text-[11px] text-amber-600 hover:text-amber-800 font-semibold"
                            >
                              {isAr ? "تعليق" : "Suspend"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleUpdateMember(m.membership_id, { status: "active" })}
                              className="px-2 py-1 text-[11px] text-emerald-600 hover:text-emerald-800 font-semibold"
                            >
                              {isAr ? "تفعيل" : "Activate"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
