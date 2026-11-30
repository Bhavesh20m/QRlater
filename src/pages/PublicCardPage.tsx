import React, { useEffect, useState } from 'react';
import {
  Ban,
  Building2,
  Clock,
  ExternalLink,
  Globe,
  Instagram,
  Linkedin,
  Mail,
  MessageCircle,
  Nfc,
  Phone,
  SearchX,
  Star,
} from 'lucide-react';
import type { PublicCardPayload } from '../types/platform.ts';
import { validateDestinationUrl } from '../shared/validation.ts';

// The review experience is its own chunk: a profile or direct-URL card never
// downloads the AI review UI.
const AiReviewExperience = React.lazy(() =>
  import('../components/AiReviewExperience.tsx').then((m) => ({ default: m.AiReviewExperience }))
);

interface PublicCardPageProps {
  slug: string;
}

export function PublicCardPage({ slug }: PublicCardPageProps) {
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [card, setCard] = useState<PublicCardPayload | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setNotFound(false);

    fetch(`/api/public/cards/${encodeURIComponent(slug)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 404) {
          if (active) setNotFound(true);
          return;
        }
        if (!res.ok) throw new Error('Unable to load card.');
        const data = (await res.json()) as { card: PublicCardPayload };
        if (!active) return;

        // If Direct URL mode is active, safely validate HTTP/HTTPS and redirect immediately
        if (
          (data.card.status === 'Activated' || data.card.status === 'Change Requested') &&
          data.card.destinationType === 'direct_url' &&
          data.card.directUrl
        ) {
          const check = validateDestinationUrl(data.card.directUrl, true);
          if (check.valid && check.normalizedUrl) {
            window.location.replace(check.normalizedUrl);
            return;
          }
        }

        setCard(data.card);
      })
      .catch(() => {
        if (active) setNotFound(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [slug]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-8 h-8 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin" />
      </div>
    );
  }

  if (notFound || !card) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center mb-4">
            <SearchX className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">404 — Card Not Found</h1>
          <p className="mt-2 text-sm text-slate-600">
            This NFC / QR card link does not match an active card record.
          </p>
        </div>
      </div>
    );
  }

  if (card.status === 'Suspended' || card.status === 'Archived') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mb-4">
            <Ban className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Card Unavailable</h1>
          <p className="mt-2 text-sm text-slate-600">
            This smart card has been suspended or deactivated by its administrator.
          </p>
        </div>
      </div>
    );
  }

  if (card.status === 'Created' || card.status === 'Available' || card.status === 'Assigned' || card.destinationType === 'none') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <div className="mx-auto w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
            <Clock className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">This card is not activated yet.</h1>
          <p className="mt-2 text-sm text-slate-600">
            Once an authorized retailer activates this NFC/QR card, scanning or tapping will automatically open its assigned destination.
          </p>
        </div>
      </div>
    );
  }

  if (card.destinationType === 'ai_review') {
    return (
      <React.Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[var(--color-canvas)]">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
          </div>
        }
      >
        <AiReviewExperience slug={slug} card={card} />
      </React.Suspense>
    );
  }

  // Digital Profile Mode (Zero private PII or internal IDs exposed)
  const p = card.profileData || {};
  const profileLinks: Array<{
    label: string;
    href: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [];

  if (p.website) profileLinks.push({ label: 'Visit Website', href: p.website, icon: Globe });
  if (p.instagram) profileLinks.push({ label: 'Instagram', href: p.instagram, icon: Instagram });
  if (p.linkedin) profileLinks.push({ label: 'LinkedIn', href: p.linkedin, icon: Linkedin });
  if (p.googleReview) profileLinks.push({ label: 'Leave a Google Review', href: p.googleReview, icon: Star });
  if (p.whatsapp) {
    const waHref = /^https?:\/\//i.test(p.whatsapp)
      ? p.whatsapp
      : `https://wa.me/${p.whatsapp.replace(/[^0-9]/g, '')}`;
    profileLinks.push({ label: 'Chat on WhatsApp', href: waHref, icon: MessageCircle });
  }
  if (p.emailPublic) {
    profileLinks.push({ label: p.emailPublic, href: `mailto:${p.emailPublic}`, icon: Mail });
  }
  if (p.phonePublic) {
    profileLinks.push({ label: p.phonePublic, href: `tel:${p.phonePublic}`, icon: Phone });
  }

  return (
    <div className="min-h-screen bg-slate-100 py-10 px-4 flex flex-col items-center justify-center">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-3xl shadow-sm overflow-hidden">
        <div className="h-24 bg-gradient-to-r from-indigo-600 to-indigo-800 relative">
          <div className="absolute -bottom-10 left-6">
            {p.avatarUrl ? (
              <img
                src={p.avatarUrl}
                alt={p.displayName || card.cardName}
                className="w-20 h-20 rounded-2xl object-cover border-4 border-white bg-white shadow-sm"
              />
            ) : (
              <div className="w-20 h-20 rounded-2xl border-4 border-white bg-indigo-50 text-indigo-700 flex items-center justify-center font-display text-2xl font-bold shadow-sm">
                {(p.displayName || card.cardName || 'C').slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>
        </div>

        <div className="pt-14 px-6 pb-7 space-y-5">
          <div>
            <h1 className="type-page-title">
              {p.displayName || card.cardName}
            </h1>
            {p.businessName && (
              <div className="mt-1 flex items-center gap-1.5 text-sm font-medium text-indigo-700">
                <Building2 className="h-4 w-4" />
                <span>{p.businessName}</span>
              </div>
            )}
            {p.bio && <p className="mt-3 text-sm text-slate-600 leading-relaxed">{p.bio}</p>}
          </div>

          <div className="space-y-2.5">
            {profileLinks.length === 0 ? (
              <p className="text-sm text-slate-500">No public links configured on this profile.</p>
            ) : (
              profileLinks.map((item, idx) => {
                const Icon = item.icon;
                return (
                  <a
                    key={idx}
                    href={item.href}
                    target={item.href.startsWith('http') ? '_blank' : undefined}
                    rel={item.href.startsWith('http') ? 'noopener noreferrer' : undefined}
                    className="flex items-center justify-between w-full rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-indigo-50 hover:border-indigo-200 px-4 py-3 text-sm font-medium text-slate-900 transition-colors"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="h-4 w-4 text-indigo-600 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <ExternalLink className="h-4 w-4 text-slate-400 shrink-0" />
                  </a>
                );
              })
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <Nfc className="h-3.5 w-3.5" /> Verified Smart Card
            </span>
            <span className="font-mono">{card.cardCode}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
