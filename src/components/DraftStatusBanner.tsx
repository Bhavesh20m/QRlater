import React from 'react';
import { AlertTriangle, Check, Cloud, RotateCcw } from 'lucide-react';
import type { DraftSaveStatus } from '../lib/useFormDraft.ts';
import { Button } from './ui/button.tsx';

interface DraftStatusBannerProps {
  saveStatus: DraftSaveStatus;
  hasRestoredDraft: boolean;
  restoredAt: number | null;
  hasServerConflict?: boolean;
  onDiscard: () => void;
  onApplyConflictDraft?: () => void;
  onKeepServerData?: () => void;
}

export function DraftStatusBanner({
  saveStatus,
  hasRestoredDraft,
  restoredAt,
  hasServerConflict,
  onDiscard,
  onApplyConflictDraft,
  onKeepServerData,
}: DraftStatusBannerProps) {
  if (hasServerConflict && onApplyConflictDraft && onKeepServerData) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
          <span>
            A saved draft from an earlier edit exists, but newer server data was found. Current server values are shown.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onApplyConflictDraft}>
            Restore Older Draft
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onKeepServerData}>
            Discard Draft
          </Button>
        </div>
      </div>
    );
  }

  if (!hasRestoredDraft && saveStatus === 'idle') return null;

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        {saveStatus === 'saving' ? (
          <>
            <Cloud className="h-3.5 w-3.5 text-indigo-600 animate-pulse shrink-0" />
            <span>Saving draft…</span>
          </>
        ) : (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            <span>
              {hasRestoredDraft && restoredAt
                ? `Draft restored (${new Date(restoredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                : 'Draft saved locally'}
            </span>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={onDiscard}
        className="inline-flex items-center gap-1 text-slate-600 hover:text-rose-700 font-medium"
      >
        <RotateCcw className="h-3 w-3" />
        Discard draft
      </button>
    </div>
  );
}
