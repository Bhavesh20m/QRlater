import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import {
  approvePendingUserAsRetailer,
  createOwnerByOwner,
  createRetailerByOwner,
  deleteRetailerByOwner,
  fetchRetailerPortalLinkByOwner,
  rejectPendingSignup,
  resetRetailerPasswordByOwner,
  updateRetailerAccessStatus,
} from '../../lib/platformService.ts';
import { formatDateTime, summarizeRetailerForDeletion } from '../../shared/validation.ts';
import type {
  CardRecord,
  InvitationRecord,
  RetailerRecord,
  UserAccount,
} from '../../types/platform.ts';

interface OwnerRetailersPageProps {
  ownerUid: string;
  baseUrl: string;
  users: UserAccount[];
  retailers: RetailerRecord[];
  invitations: InvitationRecord[];
  cards: CardRecord[];
  onRefresh: () => Promise<void>;
}

export function OwnerRetailersPage({
  ownerUid,
  baseUrl,
  users,
  retailers,
  invitations,
  cards,
  onRefresh,
}: OwnerRetailersPageProps) {
  const { config } = useAuth();
  const [showAddModal, setShowAddModal] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [detailRetailer, setDetailRetailer] = useState<RetailerRecord | null>(null);

  // Protected Retailer Portal link retrieved strictly for authenticated Owners
  const [retailerPortalUrl, setRetailerPortalUrl] = useState<string>('');
  const [retailerPortalPath, setRetailerPortalPath] = useState<string>('');
  const [portalLinkError, setPortalLinkError] = useState<string | null>(null);

  // Create Owner Account modal state (never persisted to localStorage)
  const [showCreateOwnerModal, setShowCreateOwnerModal] = useState(false);
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newOwnerEmail, setNewOwnerEmail] = useState('');
  const [newOwnerPassword, setNewOwnerPassword] = useState('');
  const [newOwnerConfirmPassword, setNewOwnerConfirmPassword] = useState('');
  const [newOwnerConfirmed, setNewOwnerConfirmed] = useState(false);
  const [createOwnerError, setCreateOwnerError] = useState<string | null>(null);

  // Password Reset Modal state (never persisted in draft storage)
  const [resetTarget, setResetTarget] = useState<RetailerRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);

  // Delete Retailer Confirmation Modal state
  const [deleteTargetRetailer, setDeleteTargetRetailer] = useState<RetailerRecord | null>(null);
  const [deleteRetailerError, setDeleteRetailerError] = useState<string | null>(null);

  const pendingUsers = users.filter((u) => u.role === 'pending');
  const ownerAccounts = users.filter((u) => u.role === 'owner');
  const fallbackOrigin = (baseUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');

  useEffect(() => {
    let active = true;
    fetchRetailerPortalLinkByOwner()
      .then((res) => {
        if (active) {
          setRetailerPortalUrl(res.portalUrl);
          setRetailerPortalPath(res.portalPath);
          setPortalLinkError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setPortalLinkError(err instanceof Error ? err.message : 'Unable to load Retailer Portal link.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const currentOriginPortalUrl =
    retailerPortalPath && typeof window !== 'undefined'
      ? `${window.location.origin.replace(/\/+$/, '')}${retailerPortalPath}`
      : '';
  const hasDifferentOrigin =
    Boolean(retailerPortalUrl && currentOriginPortalUrl) &&
    new URL(retailerPortalUrl).origin !== new URL(currentOriginPortalUrl).origin;

  const handleCopyRetailerPortalLink = async (useCurrentOrigin = false) => {
    setError(null);
    try {
      let resolvedUrl = useCurrentOrigin ? currentOriginPortalUrl : retailerPortalUrl;
      if (!resolvedUrl) {
        const res = await fetchRetailerPortalLinkByOwner();
        setRetailerPortalUrl(res.portalUrl);
        setRetailerPortalPath(res.portalPath);
        resolvedUrl =
          useCurrentOrigin && typeof window !== 'undefined'
            ? `${window.location.origin.replace(/\/+$/, '')}${res.portalPath}`
            : res.portalUrl;
      }
      await navigator.clipboard.writeText(resolvedUrl);
      setCopiedId(useCurrentOrigin ? 'retailer-preview-link' : 'retailer-login-link');
      setTimeout(() => setCopiedId(null), 1800);
    } catch (err) {
      setPortalLinkError(err instanceof Error ? err.message : 'Unable to copy Retailer Portal link.');
    }
  };

  const handleAddRetailerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const created = await createRetailerByOwner({ email, password });
      await onRefresh();
      setShowAddModal(false);
      setEmail('');
      setPassword('');
      setSuccessMsg(
        `Retailer account created for ${created.email}. Share your private Retailer Portal link with them so they can sign in.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create retailer account.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOwnerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!newOwnerConfirmed) {
      setCreateOwnerError('Please confirm that you intend to grant full Platform Owner access.');
      return;
    }
    setBusy(true);
    setCreateOwnerError(null);
    setSuccessMsg(null);
    try {
      const created = await createOwnerByOwner({
        displayName: newOwnerName,
        email: newOwnerEmail,
        password: newOwnerPassword,
        confirmPassword: newOwnerConfirmPassword,
      });
      await onRefresh();
      setShowCreateOwnerModal(false);
      setNewOwnerName('');
      setNewOwnerEmail('');
      setNewOwnerPassword('');
      setNewOwnerConfirmPassword('');
      setNewOwnerConfirmed(false);
      setSuccessMsg(`New Platform Owner account created for ${created.displayName} (${created.email}).`);
    } catch (err) {
      setCreateOwnerError(err instanceof Error ? err.message : 'Unable to create Owner account.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || busy) return;
    setBusy(true);
    setResetError(null);
    setSuccessMsg(null);
    try {
      const result = await resetRetailerPasswordByOwner({
        retailerId: resetTarget.id,
        newPassword,
        confirmPassword,
      });
      setResetTarget(null);
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg(`Password updated securely for ${result.email || resetTarget.email}.`);
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to reset retailer password.');
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async (link: string, id: string) => {
    await navigator.clipboard.writeText(link);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const openDeleteRetailerModal = (retailer: RetailerRecord) => {
    setDeleteRetailerError(null);
    setSuccessMsg(null);
    setDeleteTargetRetailer(retailer);
  };

  const handleConfirmDeleteRetailer = async () => {
    if (!deleteTargetRetailer || busy) return;
    setBusy(true);
    setDeleteRetailerError(null);
    setSuccessMsg(null);
    try {
      const target = deleteTargetRetailer;
      const result = await deleteRetailerByOwner({ retailerId: target.id });
      await onRefresh();
      if (detailRetailer?.id === target.id) {
        setDetailRetailer(null);
      }
      setDeleteTargetRetailer(null);
      setSuccessMsg(
        result.unassignedCount > 0
          ? `Deleted retailer ${target.email}. Returned ${result.unassignedCount} unactivated card(s) to Available inventory.`
          : `Deleted retailer account ${target.email}.`
      );
    } catch (err) {
      setDeleteRetailerError(err instanceof Error ? err.message : 'Unable to delete retailer account.');
    } finally {
      setBusy(false);
    }
  };

  const deleteRetailerSummary = deleteTargetRetailer
    ? summarizeRetailerForDeletion(cards.filter((c) => c.assignedRetailerId === deleteTargetRetailer.id))
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Owners, Retailers &amp; Access Control</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Provision Owner or Retailer accounts privately, share the protected Retailer Portal link, and manage access.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleCopyRetailerPortalLink()}
          >
            {copiedId === 'retailer-login-link' ? (
              <Check className="h-4 w-4 mr-1.5 text-emerald-600" />
            ) : (
              <Link2 className="h-4 w-4 mr-1.5" />
            )}
            {copiedId === 'retailer-login-link' ? 'Portal Link Copied' : 'Copy Retailer Portal Link'}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-indigo-200 text-indigo-700 hover:bg-indigo-50"
            onClick={() => {
              setNewOwnerName('');
              setNewOwnerEmail('');
              setNewOwnerPassword('');
              setNewOwnerConfirmPassword('');
              setNewOwnerConfirmed(false);
              setCreateOwnerError(null);
              setShowCreateOwnerModal(true);
            }}
          >
            <ShieldCheck className="h-4 w-4 mr-1.5" />
            Create Owner Account
          </Button>
          <Button
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
            onClick={() => {
              setEmail('');
              setPassword('');
              setError(null);
              setShowAddModal(true);
            }}
          >
            <UserPlus className="h-4 w-4 mr-2" />
            Add Retailer
          </Button>
        </div>
      </div>

      {/* Protected Retailer Portal Link Banner */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <Lock className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900">Private Owner-Shared Retailer Portal Link</div>
            <p className="text-xs text-slate-600 mt-0.5">
              The Retailer login page is hidden from the public site and only opens using this signed link. Share it only with authorized retailers.
            </p>
            {retailerPortalUrl && (
              <div className="font-mono text-xs text-indigo-700 break-all mt-1.5 bg-slate-50 border border-slate-200 rounded px-2.5 py-1">
                {retailerPortalUrl}
              </div>
            )}
            {hasDifferentOrigin && (
              <p className="text-[11px] text-amber-800 mt-1.5">
                You are viewing a preview origin while your live domain is configured to{' '}
                <code className="font-mono">{new URL(retailerPortalUrl).origin}</code>. Ensure your latest deployment and{' '}
                <code className="font-mono">RETAILER_PORTAL_SECRET</code> (if set) match on your live server, or use the preview link for local testing.
              </p>
            )}
            {portalLinkError && (
              <div className="text-xs text-rose-700 mt-1">{portalLinkError}</div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          {hasDifferentOrigin && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleCopyRetailerPortalLink(true)}
            >
              {copiedId === 'retailer-preview-link' ? (
                <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5 mr-1.5" />
              )}
              Copy Preview Link
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleCopyRetailerPortalLink(false)}
          >
            {copiedId === 'retailer-login-link' ? (
              <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-600" />
            ) : (
              <Copy className="h-3.5 w-3.5 mr-1.5" />
            )}
            Copy Private Link
          </Button>
        </div>
      </div>

      {config.retailerAdminReady === false && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Server admin credentials (<code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code>) are not configured on the server. Add <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> to environment secrets to enable Owner-provisioned Owner &amp; Retailer accounts and password resets.
        </div>
      )}

      {successMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Pending Signup Approvals (Legacy records if any exist) */}
      {pendingUsers.length > 0 && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-display font-semibold text-amber-900">
            <ShieldAlert className="h-5 w-5 text-amber-600" />
            Pending Account Approvals ({pendingUsers.length})
          </div>
          <div className="divide-y divide-amber-200/70">
            {pendingUsers.map((pu) => (
              <div key={pu.uid} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">{pu.displayName}</div>
                  <div className="font-mono text-xs text-slate-600">{pu.email}</div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={busy}
                    onClick={() =>
                      void (async () => {
                        setBusy(true);
                        setError(null);
                        try {
                          await approvePendingUserAsRetailer({ ownerUid, user: pu });
                          await onRefresh();
                          setSuccessMsg(`Approved ${pu.displayName} (${pu.email}) as Retailer.`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to approve pending user as retailer.');
                        } finally {
                          setBusy(false);
                        }
                      })()
                    }
                  >
                    <UserCheck className="h-3.5 w-3.5 mr-1.5" />
                    Approve as Retailer
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void (async () => {
                        setBusy(true);
                        setError(null);
                        try {
                          await rejectPendingSignup({ ownerUid, user: pu });
                          await onRefresh();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to reject pending signup.');
                        } finally {
                          setBusy(false);
                        }
                      })()
                    }
                  >
                    <UserX className="h-3.5 w-3.5 mr-1.5" />
                    Reject / Suspend
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Retailers Directory */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50/60">
          <h2 className="font-display font-semibold text-slate-900 text-sm">Authorized Retailers ({retailers.length})</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Retailer</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Assigned Cards</th>
                <th className="px-4 py-3">Activated</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {retailers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No retailers added yet. Click &ldquo;Add Retailer&rdquo; to create your first retailer account.
                  </td>
                </tr>
              ) : (
                retailers.map((r) => {
                  const rCards = cards.filter((c) => c.assignedRetailerId === r.id);
                  const rActivated = rCards.filter(
                    (c) => c.status === 'Activated' || c.status === 'Change Requested'
                  ).length;
                  const pendingInv = invitations.find((inv) => inv.retailerId === r.id && inv.status === 'pending');

                  return (
                    <tr key={r.id}>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{r.name}</div>
                        <div className="font-mono text-xs text-slate-500">{r.email}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs font-semibold px-2 py-0.5 rounded capitalize ${
                            r.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700'
                              : r.status === 'invited'
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-800">{rCards.length}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-emerald-700">{rActivated}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {pendingInv && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void copyLink(
                                  `${fallbackOrigin}/invite/${pendingInv.id}`,
                                  pendingInv.id
                                )
                              }
                            >
                              {copiedId === pendingInv.id ? (
                                <Check className="h-3.5 w-3.5 mr-1 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 mr-1" />
                              )}
                              Copy Invite Link
                            </Button>
                          )}
                          {r.uid && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setResetTarget(r);
                                setNewPassword('');
                                setConfirmPassword('');
                                setResetError(null);
                              }}
                            >
                              <KeyRound className="h-3.5 w-3.5 mr-1" />
                              Reset Password
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => setDetailRetailer(r)}>
                            Details
                          </Button>
                          {r.status === 'active' ? (
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              onClick={() =>
                                void (async () => {
                                  setBusy(true);
                                  setError(null);
                                  try {
                                    await updateRetailerAccessStatus({ ownerUid, retailer: r, newStatus: 'suspended' });
                                    await onRefresh();
                                    setSuccessMsg(`Suspended ${r.name} (${r.email}).`);
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : 'Unable to suspend retailer.');
                                  } finally {
                                    setBusy(false);
                                  }
                                })()
                              }
                            >
                              Suspend
                            </Button>
                          ) : r.status === 'suspended' || r.status === 'revoked' ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void (async () => {
                                  setBusy(true);
                                  setError(null);
                                  try {
                                    await updateRetailerAccessStatus({ ownerUid, retailer: r, newStatus: 'active' });
                                    await onRefresh();
                                    setSuccessMsg(`Activated ${r.name} (${r.email}).`);
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : 'Unable to activate retailer.');
                                  } finally {
                                    setBusy(false);
                                  }
                                })()
                              }
                            >
                              Activate
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Delete ${r.email}`}
                            className="text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                            disabled={busy}
                            onClick={() => openDeleteRetailerModal(r)}
                          >
                            <Trash2 className="h-3.5 w-3.5 mr-1" />
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Platform Owner Accounts Directory (Visible & Manageable Strictly Inside Owner Dashboard) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50/60">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-indigo-600" />
            <h2 className="font-display font-semibold text-slate-900 text-sm">
              Platform Owner Accounts ({ownerAccounts.length})
            </h2>
          </div>
          <span className="text-xs text-slate-500">Created strictly by existing Owners</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ownerAccounts.map((o) => (
                <tr key={o.uid}>
                  <td className="px-4 py-3 font-semibold text-slate-900">
                    {o.displayName}
                    {o.uid === ownerUid && (
                      <span className="ml-2 text-[11px] font-medium text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                        You
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{o.email}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700">
                      Super Admin / Owner
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Retailer Modal — STRICTLY Email and Password ONLY */}
      <Dialog open={showAddModal} onOpenChange={(v) => !v && setShowAddModal(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Retailer Account</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAddRetailerSubmit} className="space-y-4 mt-2">
            <div className="space-y-1.5">
              <Label htmlFor="add-retailer-email">Email *</Label>
              <Input
                id="add-retailer-email"
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="retailer@company.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="add-retailer-password">Password *</Label>
              <Input
                id="add-retailer-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                minLength={8}
                required
              />
            </div>
            {error && <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-lg">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setShowAddModal(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                {busy ? 'Creating Retailer…' : 'Create Retailer'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Owner-Only: Create New Owner Account Modal */}
      <Dialog open={showCreateOwnerModal} onOpenChange={(v) => !v && setShowCreateOwnerModal(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create New Platform Owner</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateOwnerSubmit} className="space-y-4 mt-2">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Owner accounts receive full administrative privileges across inventory, retailer credentials, approvals, and platform settings. This action is available exclusively inside the Owner Dashboard.
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-owner-name">Display Name *</Label>
              <Input
                id="create-owner-name"
                type="text"
                autoComplete="off"
                value={newOwnerName}
                onChange={(e) => setNewOwnerName(e.target.value)}
                placeholder="Co-Administrator Name"
                minLength={2}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-owner-email">Owner Email *</Label>
              <Input
                id="create-owner-email"
                type="email"
                autoComplete="off"
                value={newOwnerEmail}
                onChange={(e) => setNewOwnerEmail(e.target.value)}
                placeholder="new-owner@company.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-owner-password">Password *</Label>
              <Input
                id="create-owner-password"
                type="password"
                autoComplete="new-password"
                value={newOwnerPassword}
                onChange={(e) => setNewOwnerPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                minLength={8}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-owner-confirm-password">Confirm Password *</Label>
              <Input
                id="create-owner-confirm-password"
                type="password"
                autoComplete="new-password"
                value={newOwnerConfirmPassword}
                onChange={(e) => setNewOwnerConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                minLength={8}
                required
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                id="create-owner-confirm-check"
                type="checkbox"
                checked={newOwnerConfirmed}
                onChange={(e) => setNewOwnerConfirmed(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>I confirm I am intentionally creating an additional Super Admin / Owner account.</span>
            </label>
            {createOwnerError && (
              <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-lg">
                {createOwnerError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setShowCreateOwnerModal(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                {busy ? 'Creating Owner…' : 'Create Owner Account'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reset Retailer Password Modal */}
      <Dialog open={Boolean(resetTarget)} onOpenChange={(v) => !v && setResetTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Retailer Password</DialogTitle>
          </DialogHeader>
          {resetTarget && (
            <form onSubmit={handleResetPasswordSubmit} className="space-y-4 mt-2">
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">
                Retailer account: <span className="font-mono font-semibold text-slate-900">{resetTarget.email}</span>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reset-new-password">New Password *</Label>
                <Input
                  id="reset-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  minLength={8}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reset-confirm-password">Confirm New Password *</Label>
                <Input
                  id="reset-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  minLength={8}
                  required
                />
              </div>
              {resetError && (
                <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-lg">
                  {resetError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setResetTarget(null)} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                  {busy ? 'Updating Password…' : 'Save New Password'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Retailer Details Modal */}
      <Dialog open={Boolean(detailRetailer)} onOpenChange={(v) => !v && setDetailRetailer(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Retailer Details — {detailRetailer?.name}</DialogTitle>
          </DialogHeader>
          {detailRetailer && (
            <div className="space-y-4 mt-2 text-sm">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div>
                  <div className="text-xs text-slate-500">Email</div>
                  <div className="font-mono text-xs text-slate-900">{detailRetailer.email}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Status</div>
                  <div className="font-semibold capitalize text-slate-900">{detailRetailer.status}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Private Portal Link</div>
                  <div className="font-mono text-xs text-indigo-700 truncate">
                    {retailerPortalUrl || 'Use "Copy Retailer Portal Link"'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Created</div>
                  <div className="text-xs">{formatDateTime(detailRetailer.createdAt)}</div>
                </div>
              </div>

              <div>
                <h3 className="font-semibold text-slate-900 mb-2">
                  Assigned Cards ({cards.filter((c) => c.assignedRetailerId === detailRetailer.id).length})
                </h3>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {cards
                    .filter((c) => c.assignedRetailerId === detailRetailer.id)
                    .map((c) => (
                      <div key={c.id} className="px-3 py-2 flex items-center justify-between text-xs">
                        <span className="font-mono font-semibold">{c.cardCode}</span>
                        <span className="text-slate-600">{c.status}</span>
                      </div>
                    ))}
                  {cards.filter((c) => c.assignedRetailerId === detailRetailer.id).length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-500">No cards assigned.</div>
                  )}
                </div>
              </div>

              <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => openDeleteRetailerModal(detailRetailer)}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  Delete Retailer
                </Button>
                <Button type="button" variant="outline" onClick={() => setDetailRetailer(null)}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Retailer Confirmation Modal */}
      <Dialog
        open={Boolean(deleteTargetRetailer)}
        onOpenChange={(v) => {
          if (!v && !busy) {
            setDeleteTargetRetailer(null);
            setDeleteRetailerError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <Trash2 className="h-5 w-5" />
              Delete Retailer Account
            </DialogTitle>
          </DialogHeader>
          {deleteTargetRetailer && deleteRetailerSummary && (
            <div className="space-y-4 mt-2">
              <p className="text-sm text-slate-600">
                This will permanently remove{' '}
                <span className="font-semibold text-slate-900">{deleteTargetRetailer.name}</span> (
                <span className="font-mono text-xs text-slate-900">{deleteTargetRetailer.email}</span>) and revoke
                their Retailer Portal login credentials. This action cannot be undone.
              </p>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-1">
                <div>
                  • Unactivated assigned cards returned to <strong>Available</strong>:{' '}
                  <strong className="font-mono">{deleteRetailerSummary.unactivatedAssignedCount}</strong>
                </div>
                <div>
                  • Activated customer cards preserved live:{' '}
                  <strong className="font-mono">{deleteRetailerSummary.activatedOrLiveCount}</strong>
                </div>
              </div>

              {deleteRetailerError && (
                <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-lg">
                  {deleteRetailerError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDeleteTargetRetailer(null);
                    setDeleteRetailerError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void handleConfirmDeleteRetailer()}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  {busy ? 'Deleting Retailer…' : 'Confirm Delete Retailer'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

