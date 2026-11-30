import React from 'react';
import { ArrowLeft, SearchX } from 'lucide-react';
import { Button } from '../components/ui/button.tsx';

export function NotFoundPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
        <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center mb-4">
          <SearchX className="h-6 w-6" />
        </div>
        <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Page Not Found</h1>
        <p className="mt-2 text-sm text-slate-600">
          The page you requested does not exist or you do not have permission to view it.
        </p>
        <Button className="mt-6" variant="outline" onClick={() => onNavigate('/')}>
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back to Home
        </Button>
      </div>
    </div>
  );
}
