import { useCallback, useEffect, useRef, useState } from 'react';

export const DRAFT_STORAGE_PREFIX = 'qrlater:draft:v1';

const SENSITIVE_KEY_PATTERN = /(password|passphrase|secret|token|credential|auth)/i;

export interface StoredDraft<T> {
  updatedAt: number;
  data: T;
}

export function isSensitiveFieldKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function sanitizeDraftData<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDraftData(item)) as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (isSensitiveFieldKey(k)) continue;
    out[k] = sanitizeDraftData(v);
  }
  return out as T;
}

function sanitizeSegment(segment: string): string {
  return segment.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'default';
}

export function buildDraftStorageKey(uid: string, formId: string, recordId?: string): string {
  const safeUid = sanitizeSegment(uid);
  const safeForm = sanitizeSegment(formId);
  const safeRecord = recordId ? sanitizeSegment(recordId) : 'default';
  return `${DRAFT_STORAGE_PREFIX}:${safeUid}:${safeForm}:${safeRecord}`;
}

export function parseTimestampMs(ts: unknown): number | null {
  if (!ts) return null;
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === 'number') {
    return Number.isFinite(ts) ? ts : null;
  }
  if (typeof ts === 'string') {
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === 'object' && ts !== null) {
    if ('toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
      const ms = (ts as { toDate: () => Date }).toDate().getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    if ('seconds' in ts && typeof (ts as { seconds: number }).seconds === 'number') {
      return (ts as { seconds: number }).seconds * 1000;
    }
  }
  return null;
}

export function isDraftOlderThanServer(draftUpdatedAtMs: number, serverUpdatedAt: unknown): boolean {
  const serverMs = parseTimestampMs(serverUpdatedAt);
  if (serverMs === null) return false;
  return serverMs > draftUpdatedAtMs + 1000;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readFormDraft<T>(storageKey: string): StoredDraft<T> | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft<T>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.updatedAt !== 'number' || !('data' in parsed)) {
      return null;
    }
    return {
      updatedAt: parsed.updatedAt,
      data: sanitizeDraftData(parsed.data),
    };
  } catch {
    return null;
  }
}

export function writeFormDraft<T>(storageKey: string, data: T): number | null {
  const storage = getStorage();
  if (!storage) return null;
  const now = Date.now();
  try {
    const sanitized = sanitizeDraftData(data);
    storage.setItem(
      storageKey,
      JSON.stringify({
        updatedAt: now,
        data: sanitized,
      })
    );
    return now;
  } catch {
    return null;
  }
}

export function removeFormDraft(storageKey: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey);
  } catch {
    // Ignore storage failures
  }
}

export function clearAllUserDrafts(uid?: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  const targetPrefix = uid
    ? `${DRAFT_STORAGE_PREFIX}:${sanitizeSegment(uid)}:`
    : `${DRAFT_STORAGE_PREFIX}:`;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith(targetPrefix)) {
        keysToDelete.push(key);
      }
    }
    for (const k of keysToDelete) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage failures
  }
}

export type DraftSaveStatus = 'idle' | 'saving' | 'saved';

export interface UseFormDraftOptions<T> {
  uid: string | null | undefined;
  formId: string;
  recordId?: string;
  initialData: T;
  serverUpdatedAt?: unknown;
  enabled?: boolean;
  debounceMs?: number;
}

export function useFormDraft<T>({
  uid,
  formId,
  recordId,
  initialData,
  serverUpdatedAt,
  enabled = true,
  debounceMs = 350,
}: UseFormDraftOptions<T>) {
  const storageKey = uid ? buildDraftStorageKey(uid, formId, recordId) : null;
  const [data, setDataState] = useState<T>(initialData);
  const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>('idle');
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [conflictingDraft, setConflictingDraft] = useState<StoredDraft<T> | null>(null);

  const initialDataRef = useRef(initialData);
  initialDataRef.current = initialData;

  const latestDataRef = useRef<T>(data);
  latestDataRef.current = data;

  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingSave = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Re-initialize / inspect draft whenever storage key or active state changes
  useEffect(() => {
    cancelPendingSave();
    dirtyRef.current = false;

    if (!enabled || !storageKey) {
      setDataState(initialDataRef.current);
      setRestoredAt(null);
      setConflictingDraft(null);
      setSaveStatus('idle');
      return;
    }

    const stored = readFormDraft<T>(storageKey);
    if (stored) {
      if (isDraftOlderThanServer(stored.updatedAt, serverUpdatedAt)) {
        setDataState(initialDataRef.current);
        setConflictingDraft(stored);
        setRestoredAt(null);
        setSaveStatus('idle');
      } else {
        setDataState(stored.data);
        setConflictingDraft(null);
        setRestoredAt(stored.updatedAt);
        setSaveStatus('saved');
      }
    } else {
      setDataState(initialDataRef.current);
      setConflictingDraft(null);
      setRestoredAt(null);
      setSaveStatus('idle');
    }
  }, [enabled, storageKey, serverUpdatedAt, cancelPendingSave]);

  // Flush dirty draft before tab hide/unload so sudden reloads don't lose recent input
  useEffect(() => {
    if (!enabled || !storageKey) return;
    const flushNow = () => {
      if (dirtyRef.current) {
        writeFormDraft(storageKey, latestDataRef.current);
        dirtyRef.current = false;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      flushNow();
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, storageKey]);

  const scheduleSave = useCallback(
    (nextValue: T) => {
      if (!enabled || !storageKey) return;
      dirtyRef.current = true;
      setSaveStatus('saving');
      cancelPendingSave();
      timerRef.current = setTimeout(() => {
        const ts = writeFormDraft(storageKey, nextValue);
        dirtyRef.current = false;
        if (ts !== null) {
          setSaveStatus('saved');
        }
      }, debounceMs);
    },
    [cancelPendingSave, debounceMs, enabled, storageKey]
  );

  const setDraftData = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setDataState((prev) => {
        const next = typeof updater === 'function' ? (updater as (p: T) => T)(prev) : updater;
        scheduleSave(next);
        return next;
      });
    },
    [scheduleSave]
  );

  const clearDraft = useCallback(() => {
    cancelPendingSave();
    dirtyRef.current = false;
    if (storageKey) {
      removeFormDraft(storageKey);
    }
    setRestoredAt(null);
    setConflictingDraft(null);
    setSaveStatus('idle');
  }, [cancelPendingSave, storageKey]);

  const discardDraft = useCallback(
    (resetTo?: T) => {
      clearDraft();
      setDataState(resetTo !== undefined ? resetTo : initialDataRef.current);
    },
    [clearDraft]
  );

  const applyConflictingDraft = useCallback(() => {
    if (!conflictingDraft) return;
    setDataState(conflictingDraft.data);
    setRestoredAt(conflictingDraft.updatedAt);
    setConflictingDraft(null);
    setSaveStatus('saved');
    if (storageKey) {
      writeFormDraft(storageKey, conflictingDraft.data);
    }
  }, [conflictingDraft, storageKey]);

  const keepServerData = useCallback(() => {
    clearDraft();
    setDataState(initialDataRef.current);
  }, [clearDraft]);

  return {
    data,
    setDraftData,
    setTransientData: setDataState,
    saveStatus,
    restoredAt,
    hasRestoredDraft: restoredAt !== null,
    hasServerConflict: conflictingDraft !== null,
    conflictingDraftAt: conflictingDraft?.updatedAt ?? null,
    clearDraft,
    discardDraft,
    applyConflictingDraft,
    keepServerData,
  };
}
