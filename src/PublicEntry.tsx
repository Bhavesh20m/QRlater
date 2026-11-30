import React from 'react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PublicCardPage } from './pages/PublicCardPage.tsx';

/**
 * Customer-facing entry for permanent QR/NFC links (/c/:slug).
 * Intentionally tiny: no auth provider, no console code, no database SDKs.
 */
export function PublicEntry() {
  const match = window.location.pathname.match(/^\/c\/([a-zA-Z0-9_-]{8,64})\/?$/);

  if (!match) {
    return (
      <ErrorBoundary>
        <PublicCardPage slug="" />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <PublicCardPage slug={match[1]} />
    </ErrorBoundary>
  );
}
