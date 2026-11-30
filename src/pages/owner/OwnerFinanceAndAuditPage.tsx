import React, { useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import { ScanActivityChart } from '../../components/ScanActivityChart.tsx';
import { savePlatformSettings } from '../../lib/platformService.ts';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import { formatDateTime } from '../../shared/validation.ts';
import type {
  AuditLogRecord,
  DailyChartPoint,
  PlatformSettingsRecord,
  ScanEventRecord,
} from '../../types/platform.ts';

interface OwnerFinanceAndAuditPageProps {
  section: 'analytics' | 'settings';
  ownerUid: string;
  scanEvents: ScanEventRecord[];
  auditLogs: AuditLogRecord[];
  settings: PlatformSettingsRecord;
  onRefresh: () => Promise<void>;
}

export function OwnerFinanceAndAuditPage({
  section,
  ownerUid,
  scanEvents,
  auditLogs,
  settings,
  onRefresh,
}: OwnerFinanceAndAuditPageProps) {
  const settingsDraft = useFormDraft<PlatformSettingsRecord>({
    uid: ownerUid,
    formId: 'owner-settings',
    recordId: 'global',
    initialData: settings,
    serverUpdatedAt: settings.updatedAt,
    enabled: section === 'settings',
  });

  const auditFilterDraft = useFormDraft<{ search: string }>({
    uid: ownerUid,
    formId: 'owner-analytics-filter',
    recordId: 'global',
    initialData: { search: '' },
    enabled: section === 'analytics',
  });

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const formSettings = settingsDraft.data;
  const auditSearch = auditFilterDraft.data.search;

  const dailyScanData: DailyChartPoint[] = useMemo(() => {
    const map = new Map<string, number>();
    const out: DailyChartPoint[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      map.set(key, 0);
      out.push({
        date: key,
        label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        count: 0,
      });
    }
    for (const ev of scanEvents) {
      if (map.has(ev.dateKey)) {
        map.set(ev.dateKey, (map.get(ev.dateKey) || 0) + 1);
      }
    }
    return out.map((pt) => ({ ...pt, count: map.get(pt.date) || 0 }));
  }, [scanEvents]);

  const cardWiseScans = useMemo(() => {
    const map = new Map<string, { cardCode: string; slug: string; total: number }>();
    for (const ev of scanEvents) {
      const cur = map.get(ev.slug) || { cardCode: ev.cardCode, slug: ev.slug, total: 0 };
      cur.total += 1;
      map.set(ev.slug, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [scanEvents]);

  if (section === 'settings') {
    const handleSaveSettings = async (e: React.FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setMsg(null);
      setErrMsg(null);
      try {
        await savePlatformSettings({ ownerUid, settings: formSettings });
        settingsDraft.clearDraft();
        await onRefresh();
        setMsg('Platform settings saved.');
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : 'Unable to save settings.');
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="max-w-2xl space-y-6">
        <div>
          <h1 className="type-page-title">Platform Settings</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Configure canonical domain, NFC tag encoding instructions, and global activation defaults.
          </p>
        </div>

        <DraftStatusBanner
          saveStatus={settingsDraft.saveStatus}
          hasRestoredDraft={settingsDraft.hasRestoredDraft}
          restoredAt={settingsDraft.restoredAt}
          hasServerConflict={settingsDraft.hasServerConflict}
          onDiscard={() => settingsDraft.discardDraft(settings)}
          onApplyConflictDraft={settingsDraft.applyConflictingDraft}
          onKeepServerData={settingsDraft.keepServerData}
        />

        <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="set-brand">Platform Brand Name</Label>
            <Input
              id="set-brand"
              value={formSettings.brandName}
              onChange={(e) =>
                settingsDraft.setDraftData((p) => ({ ...p, brandName: e.target.value }))
              }
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="set-domain">Canonical Custom Domain (for QR &amp; NFC URLs)</Label>
            <Input
              id="set-domain"
              value={formSettings.canonicalDomain}
              onChange={(e) =>
                settingsDraft.setDraftData((p) => ({ ...p, canonicalDomain: e.target.value }))
              }
              placeholder="https://cards.yourcompany.com"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="set-nfc">NFC Tag Programming Instructions</Label>
            <textarea
              id="set-nfc"
              rows={5}
              value={formSettings.nfcInstructions}
              onChange={(e) =>
                settingsDraft.setDraftData((p) => ({ ...p, nfcInstructions: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-200 p-3 text-sm"
            />
          </div>

          <div className="space-y-2 pt-1 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={formSettings.requireCustomerEmail}
                onChange={(e) =>
                  settingsDraft.setDraftData((p) => ({
                    ...p,
                    requireCustomerEmail: e.target.checked,
                  }))
                }
              />
              Require customer email during retailer card activation
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={formSettings.allowRetailerTransferRequests}
                onChange={(e) =>
                  settingsDraft.setDraftData((p) => ({
                    ...p,
                    allowRetailerTransferRequests: e.target.checked,
                  }))
                }
              />
              Allow retailers to submit card transfer requests for Owner review
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={formSettings.allowRetailerAiReviewConfig ?? true}
                onChange={(e) =>
                  settingsDraft.setDraftData((p) => ({
                    ...p,
                    allowRetailerAiReviewConfig: e.target.checked,
                  }))
                }
              />
              Allow authorized retailers to configure AI Review settings for their assigned cards
            </label>
          </div>

          {msg && <div className="text-xs text-emerald-700 bg-emerald-50 p-2.5 rounded">{msg}</div>}
          {errMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2.5 rounded">{errMsg}</div>}

          <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
            <Save className="h-4 w-4 mr-2" />
            {busy ? 'Saving…' : 'Save Settings'}
          </Button>
        </form>
      </div>
    );
  }

  const q = auditSearch.trim().toLowerCase();
  const filteredAudit = q
    ? auditLogs.filter(
        (l) =>
          l.actionType.toLowerCase().includes(q) ||
          l.summary.toLowerCase().includes(q) ||
          l.targetEntityId.toLowerCase().includes(q) ||
          l.actorUid.toLowerCase().includes(q)
      )
    : auditLogs;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="type-page-title">Scan Analytics &amp; Audit Logs</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Privacy-safe scan metrics (zero raw IPs stored) and immutable activity audit trail.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display font-semibold text-slate-900 mb-3">14-Day Scan &amp; Tap Volume</h2>
          <ScanActivityChart data={dailyScanData} height={210} />
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="font-display font-semibold text-slate-900">Top Cards by Scans</h2>
          {cardWiseScans.length === 0 ? (
            <p className="text-xs text-slate-500">No scans recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
              {cardWiseScans.slice(0, 15).map((cs) => (
                <div key={cs.slug} className="py-2 flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-slate-900">{cs.cardCode}</span>
                  <span className="font-mono text-indigo-700 font-semibold tabular-nums">{cs.total}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display font-semibold text-slate-900">
            Immutable Audit Log ({filteredAudit.length})
          </h2>
          <Input
            value={auditSearch}
            onChange={(e) => auditFilterDraft.setDraftData({ search: e.target.value })}
            placeholder="Filter logs by action, actor, card…"
            className="max-w-xs h-9 text-sm"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Actor Role</th>
                <th className="px-4 py-3">Summary</th>
                <th className="px-4 py-3">Target / Ref</th>
                <th className="px-4 py-3">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredAudit.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No audit entries found.
                  </td>
                </tr>
              ) : (
                filteredAudit.slice(0, 100).map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                      {log.actionType}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-slate-700">{log.actorRole}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">{log.summary}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                      {log.targetEntityId}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(log.createdAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
