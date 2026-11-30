import React, { useMemo } from 'react';
import {
  Activity,
  ArrowRight,
  CheckSquare,
  CreditCard,
  Plus,
  QrCode,
  ShieldAlert,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { ScanActivityChart } from '../../components/ScanActivityChart.tsx';
import { toDateKey } from '../../shared/validation.ts';
import type {
  CardActivationRecord,
  CardRecord,
  CardTransferRequestRecord,
  CustomerRecord,
  DailyChartPoint,
  LinkChangeRequestRecord,
  RetailerRecord,
  ScanEventRecord,
} from '../../types/platform.ts';

interface OwnerDashboardPageProps {
  globalSearch: string;
  retailers: RetailerRecord[];
  cards: CardRecord[];
  customers: CustomerRecord[];
  activations: CardActivationRecord[];
  linkRequests: LinkChangeRequestRecord[];
  transferRequests: CardTransferRequestRecord[];
  scanEvents: ScanEventRecord[];
  onNavigateSection: (section: string) => void;
}

function buildLast14DaysSeries(items: Array<{ ts: unknown; value?: number }>): DailyChartPoint[] {
  const map = new Map<string, number>();
  const days: Array<{ key: string; label: string }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    days.push({ key, label });
    map.set(key, 0);
  }
  for (const item of items) {
    const dk = toDateKey(item.ts);
    if (dk && map.has(dk)) {
      map.set(dk, (map.get(dk) || 0) + (item.value ?? 1));
    }
  }
  return days.map((d) => ({ date: d.key, label: d.label, count: map.get(d.key) || 0 }));
}

export function OwnerDashboardPage({
  globalSearch,
  retailers,
  cards,
  customers,
  activations,
  linkRequests,
  transferRequests,
  scanEvents,
  onNavigateSection,
}: OwnerDashboardPageProps) {
  const q = globalSearch.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!q) return null;
    const matchedCards = cards.filter(
      (c) =>
        c.cardCode.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.customerName || '').toLowerCase().includes(q) ||
        (c.assignedRetailerName || '').toLowerCase().includes(q)
    );
    const matchedRetailers = retailers.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        (r.companyName || '').toLowerCase().includes(q)
    );
    const matchedCustomers = customers.filter(
      (cu) =>
        cu.name.toLowerCase().includes(q) ||
        (cu.email || '').toLowerCase().includes(q) ||
        cu.cardCode.toLowerCase().includes(q)
    );
    return { matchedCards, matchedRetailers, matchedCustomers };
  }, [cards, customers, q, retailers]);

  const totalCards = cards.length;
  const availableCards = cards.filter((c) => c.status === 'Available' || c.status === 'Created').length;
  const assignedCards = cards.filter((c) => c.status === 'Assigned').length;
  const activatedCards = cards.filter((c) => c.status === 'Activated' || c.status === 'Change Requested').length;
  const suspendedCards = cards.filter((c) => c.status === 'Suspended').length;
  const totalRetailers = retailers.length;
  const activeRetailers = retailers.filter((r) => r.status === 'active').length;
  const pendingLinkRequests = linkRequests.filter((r) => r.status === 'pending').length;
  const pendingTransfers = transferRequests.filter((t) => t.status === 'pending').length;
  const totalScans = scanEvents.length;

  const activationTrend = useMemo(
    () => buildLast14DaysSeries(activations.map((a) => ({ ts: a.activatedAt, value: 1 }))),
    [activations]
  );

  const scanTrend = useMemo(
    () =>
      buildLast14DaysSeries(
        scanEvents.map((s) => ({ ts: s.dateKey, value: 1 }))
      ),
    [scanEvents]
  );

  const retailerPerf = useMemo(() => {
    const map = new Map<string, { name: string; assigned: number; activations: number }>();
    for (const r of retailers) {
      map.set(r.id, { name: r.name, assigned: 0, activations: 0 });
    }
    for (const c of cards) {
      if (!c.assignedRetailerId) continue;
      const entry = map.get(c.assignedRetailerId) || {
        name: c.assignedRetailerName || 'Retailer',
        assigned: 0,
        activations: 0,
      };
      entry.assigned += 1;
      map.set(c.assignedRetailerId, entry);
    }
    for (const a of activations) {
      const entry = map.get(a.retailerId) || { name: a.retailerName, assigned: 0, activations: 0 };
      entry.activations += 1;
      map.set(a.retailerId, entry);
    }
    return Array.from(map.values())
      .sort((a, b) => b.activations - a.activations || b.assigned - a.assigned)
      .slice(0, 6);
  }, [activations, cards, retailers]);

  const statusDist = useMemo(() => {
    const statuses: Array<{ label: string; count: number; color: string }> = [
      { label: 'Created / Available', count: availableCards, color: 'bg-slate-400' },
      { label: 'Assigned', count: assignedCards, color: 'bg-indigo-600' },
      { label: 'Activated', count: activatedCards, color: 'bg-emerald-600' },
      { label: 'Suspended', count: suspendedCards, color: 'bg-rose-600' },
      { label: 'Archived', count: cards.filter((c) => c.status === 'Archived').length, color: 'bg-slate-300' },
    ];
    return statuses;
  }, [activatedCards, assignedCards, availableCards, cards, suspendedCards]);

  if (searchResults) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">
            Global Search Results for &ldquo;{globalSearch}&rdquo;
          </h1>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm text-slate-900">
                Cards ({searchResults.matchedCards.length})
              </h2>
              <button
                type="button"
                onClick={() => onNavigateSection('inventory')}
                className="text-xs text-indigo-600 hover:underline"
              >
                Open Inventory
              </button>
            </div>
            {searchResults.matchedCards.slice(0, 8).map((c) => (
              <div key={c.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs">
                <div className="font-mono font-semibold text-slate-900">{c.cardCode}</div>
                <div className="text-slate-600">{c.name} · {c.status}</div>
                {c.customerName && <div className="text-slate-500">Customer: {c.customerName}</div>}
              </div>
            ))}
            {searchResults.matchedCards.length === 0 && <p className="text-xs text-slate-500">No matching cards.</p>}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm text-slate-900">
                Retailers ({searchResults.matchedRetailers.length})
              </h2>
              <button
                type="button"
                onClick={() => onNavigateSection('retailers')}
                className="text-xs text-indigo-600 hover:underline"
              >
                Manage Retailers
              </button>
            </div>
            {searchResults.matchedRetailers.slice(0, 8).map((r) => (
              <div key={r.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs">
                <div className="font-semibold text-slate-900">{r.name}</div>
                <div className="font-mono text-slate-600">{r.email}</div>
                <div className="text-slate-500 capitalize">Status: {r.status}</div>
              </div>
            ))}
            {searchResults.matchedRetailers.length === 0 && <p className="text-xs text-slate-500">No matching retailers.</p>}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="font-semibold text-sm text-slate-900">
              Customers ({searchResults.matchedCustomers.length})
            </h2>
            {searchResults.matchedCustomers.slice(0, 8).map((cu) => (
              <div key={cu.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs">
                <div className="font-semibold text-slate-900">{cu.name}</div>
                <div className="font-mono text-slate-600">Card: {cu.cardCode}</div>
                {cu.email && <div className="text-slate-500">{cu.email}</div>}
              </div>
            ))}
            {searchResults.matchedCustomers.length === 0 && <p className="text-xs text-slate-500">No matching customers.</p>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="type-page-title">Owner Command Center</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Real-time inventory, retailer governance, approvals, activations, and scan telemetry.
          </p>
        </div>

        {/* Quick Actions */}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => onNavigateSection('retailers')}>
            <UserPlus className="h-4 w-4 mr-1.5" />
            Add Retailer
          </Button>
          <Button size="sm" variant="outline" onClick={() => onNavigateSection('inventory')}>
            <Upload className="h-4 w-4 mr-1.5" />
            Import Cards
          </Button>
          <Button size="sm" variant="outline" onClick={() => onNavigateSection('inventory')}>
            <Plus className="h-4 w-4 mr-1.5" />
            Create / Assign
          </Button>
          <Button
            size="sm"
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
            onClick={() => onNavigateSection('approvals')}
          >
            <CheckSquare className="h-4 w-4 mr-1.5" />
            Review Requests ({pendingLinkRequests + pendingTransfers})
          </Button>
        </div>
      </div>

      {/* Summary Metric Cards (no sales/commission metrics) */}
      <div className="stagger-rise grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Total Cards</span>
            <CreditCard className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono type-stat">{totalCards}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Available Cards</span>
            <QrCode className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono type-stat">{availableCards}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Assigned Cards</span>
            <ArrowRight className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-indigo-700">{assignedCards}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Activated Cards</span>
            <Activity className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-emerald-700">{activatedCards}</div>
        </div>

        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Suspended Cards</span>
            <ShieldAlert className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-rose-700">{suspendedCards}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Total Retailers</span>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono type-stat">{totalRetailers}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Active Retailers</span>
            <UserPlus className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-emerald-700">{activeRetailers}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Pending Link Requests</span>
            <CheckSquare className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-amber-700">{pendingLinkRequests}</div>
        </div>

        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Pending Card Transfers</span>
            <ArrowRight className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 font-mono type-stat">{pendingTransfers}</div>
        </div>
        <div className="hover-lift bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex justify-between text-xs font-medium text-slate-500">
            <span>Total Scans &amp; Taps</span>
            <Activity className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-indigo-700">{totalScans}</div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="stagger-rise grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display font-semibold text-slate-900 mb-3">QR &amp; NFC Scan Trends (14 Days)</h2>
          <ScanActivityChart data={scanTrend} height={190} />
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display font-semibold text-slate-900 mb-3">Card Activation Trends (14 Days)</h2>
          <ScanActivityChart data={activationTrend} height={190} />
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h2 className="font-display font-semibold text-slate-900">Card Status Distribution</h2>
          <div className="space-y-2.5">
            {statusDist.map((s) => {
              const pct = totalCards > 0 ? Math.round((s.count / totalCards) * 100) : 0;
              return (
                <div key={s.label} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-700 font-medium">{s.label}</span>
                    <span className="font-mono text-slate-600 tabular-nums">
                      {s.count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div className={`h-full bar-anim ${s.color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="font-display font-semibold text-slate-900">Top Retailer Performance</h2>
          {retailerPerf.length === 0 ? (
            <p className="text-xs text-slate-500">No retailer activity recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {retailerPerf.map((rp) => (
                <div key={rp.name} className="py-2.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800 truncate">{rp.name}</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {rp.activations} activated · {rp.assigned} assigned
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
