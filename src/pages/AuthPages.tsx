import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  LogOut,
  MailCheck,
  Nfc,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { Button } from '../components/ui/button.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';

interface AuthPagesProps {
  mode: 'login' | 'invite' | 'setup-owner' | 'retailer-restricted';
  inviteId?: string;
  portalToken?: string;
  onNavigate: (path: string) => void;
}

export function AuthPages({ mode, inviteId, portalToken, onNavigate }: AuthPagesProps) {
  const {
    firebaseUser,
    role,
    isBootstrapped,
    setupError,
    config,
    signInWithGoogle,
    signInWithEmail,
    resendVerification,
    sendRetailerLoginOtp,
    verifyRetailerLoginOtp,
    refreshProfile,
    claimOwnerBootstrap,
    acceptInvitation,
    logout,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [portalStatus, setPortalStatus] = useState<'none' | 'checking' | 'valid' | 'invalid'>(() =>
    portalToken ? 'checking' : 'none'
  );

  // Retailer second factor (provider-issued email OTP, never verified in the frontend alone).
  const [otpStage, setOtpStage] = useState<'none' | 'sent'>('none');
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpInfo, setOtpInfo] = useState<string | null>(null);
  const [otpAttempts, setOtpAttempts] = useState(0);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const ownerAlreadyExists = Boolean(isBootstrapped || config.ownerBootstrapped);

  useEffect(() => {
    if (mode !== 'login' || !portalToken) {
      setPortalStatus('none');
      return;
    }

    let cancelled = false;
    setPortalStatus('checking');
    setError(null);
    fetch(`/api/portal/verify-retailer-link?token=${encodeURIComponent(portalToken)}`, {
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : { valid: false }))
      .then((payload: { valid?: boolean }) => {
        if (!cancelled) {
          setPortalStatus(payload?.valid ? 'valid' : 'invalid');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPortalStatus('invalid');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mode, portalToken]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const signedIn = await signInWithEmail(email, password);
      if (mode === 'invite' && inviteId) {
        await acceptInvitation(inviteId);
        onNavigate('/retailer');
        return;
      }

      if (portalStatus === 'valid') {
        if (signedIn.role === 'retailer') {
          // Password accepted, but a retailer session is only granted after the
          // provider-issued single-use email code is verified below.
          const targetEmail = email.trim();
          await logout();
          await sendRetailerLoginOtp(targetEmail);
          setOtpEmail(targetEmail);
          setOtpCode('');
          setOtpError(null);
          setOtpAttempts(0);
          setResendIn(60);
          setOtpStage('sent');
          setOtpInfo(`We emailed a 6-digit code to ${targetEmail}. It expires shortly and can be used once.`);
          return;
        }
        await logout();
        if (signedIn.role === 'suspended') {
          setError('Your retailer access has been suspended by the Platform Owner.');
        } else {
          setError('This private link is exclusively for authorized Retailer accounts.');
        }
        return;
      }

      // Standard /login route without a shared Retailer Portal token is Owner Console Sign In only
      if (signedIn.role === 'owner') {
        onNavigate('/owner');
        return;
      }
      await logout();
      if (signedIn.role === 'retailer') {
        setError(
          'Retailer sign-in is disabled on the public Owner login page. Open the private Retailer Portal link shared by your Platform Owner.'
        );
      } else if (signedIn.role === 'suspended') {
        setError('This account has been suspended by the Platform Owner.');
      } else {
        setError('Only authorized Platform Owner accounts can sign in here.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpAttempts >= 5) {
      setOtpError('Too many incorrect attempts. Request a new code to continue.');
      return;
    }
    setOtpBusy(true);
    setOtpError(null);
    try {
      const { role: resolvedRole } = await verifyRetailerLoginOtp(otpEmail, otpCode);
      if (resolvedRole === 'retailer') {
        onNavigate('/retailer');
        return;
      }
      await logout();
      setOtpError(
        resolvedRole === 'suspended'
          ? 'This retailer account is suspended. Contact the Platform Owner.'
          : 'This account is not an active retailer account.'
      );
    } catch (err) {
      setOtpAttempts((n) => n + 1);
      setOtpError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendIn > 0 || otpBusy) return;
    setOtpBusy(true);
    setOtpError(null);
    try {
      await sendRetailerLoginOtp(otpEmail);
      setResendIn(60);
      setOtpAttempts(0);
      setOtpInfo(`A new code was emailed to ${otpEmail}. Older codes no longer work.`);
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'Unable to resend the code.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleSetupOwnerAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await signInWithEmail(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleForSetupOrInvite = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await signInWithGoogle(true);
      if (mode === 'invite' && inviteId) {
        await acceptInvitation(inviteId);
        onNavigate('/retailer');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleClaimBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await claimOwnerBootstrap(bootstrapSecret);
      onNavigate('/owner');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete Owner bootstrap.');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptInviteAfterLogin = async () => {
    if (!inviteId) return;
    setBusy(true);
    setError(null);
    try {
      await acceptInvitation(inviteId);
      onNavigate('/retailer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to accept invitation.');
    } finally {
      setBusy(false);
    }
  };

  // Direct visit to /retailer or /scan without an active Retailer session
  if (mode === 'retailer-restricted') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-7 shadow-sm text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Retailer Portal Link Required</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            The Retailer Login Portal is private and only opens through the official link shared by your Platform Owner.
          </p>
          <div className="flex justify-center gap-2 pt-2">
            <Button variant="outline" onClick={() => onNavigate('/')}>
              Return Home
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Unverified email state
  if (firebaseUser && !firebaseUser.emailVerified) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 shadow-sm text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <MailCheck className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Verify Your Email Address</h1>
          <p className="text-sm text-slate-600">
            We sent a verification email to <span className="font-semibold text-slate-900">{firebaseUser.email}</span>. Click the verification link, then refresh below.
          </p>
          {error && <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">{error}</div>}
          {info && <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">{info}</div>}
          <div className="flex flex-col gap-2 pt-2">
            <Button onClick={() => void refreshProfile()}>I&apos;ve Verified — Continue</Button>
            <Button variant="outline" onClick={() => void resendVerification().then(() => setInfo('Verification email resent.'))}>
              Resend Verification Email
            </Button>
            <Button variant="ghost" onClick={() => void logout()}>
              <LogOut className="h-4 w-4 mr-1.5" /> Sign Out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Signed in but unauthorized / pending
  if (firebaseUser && role === 'pending' && mode !== 'invite' && mode !== 'setup-owner') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-7 shadow-sm text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center">
            <Clock className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Account Not Authorized</h1>
          <p className="text-sm text-slate-700 leading-relaxed">
            Your account does not have active Owner or Retailer authorization. Contact the platform administrator for access.
          </p>
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600">
            Signed in as <span className="font-semibold text-slate-900">{firebaseUser.email}</span>
          </div>
          <div className="flex justify-center gap-2 pt-2">
            <Button variant="outline" onClick={() => void refreshProfile()}>
              Check Authorization
            </Button>
            <Button variant="ghost" onClick={() => void logout()}>
              Sign Out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Suspended or revoked state
  if (firebaseUser && role === 'suspended') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-7 shadow-sm text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Access Suspended</h1>
          <p className="text-sm text-slate-600">
            This account ({firebaseUser.email}) has been suspended or deactivated by the platform administrator.
          </p>
          <Button variant="outline" onClick={() => void logout()}>
            <LogOut className="h-4 w-4 mr-1.5" />
            Sign Out
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mx-auto mb-6 flex items-center justify-center gap-2.5 text-slate-900"
        >
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
            <Nfc className="h-5 w-5" />
          </div>
          <span className="font-display font-bold text-lg tracking-tight">QRLater Enterprise</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-7 shadow-sm space-y-5">
          {mode === 'setup-owner' ? (
            <div>
              <div className="flex items-center gap-2 text-indigo-700 text-xs font-semibold uppercase tracking-wider mb-1">
                <ShieldCheck className="h-4 w-4" />
                Administrator Governance
              </div>
              <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">
                {ownerAlreadyExists ? 'Owner Registration Locked' : 'Initial Owner Setup'}
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                {ownerAlreadyExists
                  ? 'Public Owner setup is permanently closed because an Owner already exists. Additional Owners must be added from inside an authenticated Owner Dashboard.'
                  : 'Complete one-time initial Owner setup using a verified administrator session and server bootstrap secret.'}
              </p>
            </div>
          ) : mode === 'invite' ? (
            <div>
              <div className="flex items-center gap-2 text-indigo-700 text-xs font-semibold uppercase tracking-wider mb-1">
                <CheckCircle2 className="h-4 w-4" />
                Retailer Invitation
              </div>
              <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Sign In to Activate Access</h1>
              <p className="mt-1 text-sm text-slate-600">
                Sign in with your authorized retailer credentials to activate your workspace.
              </p>
            </div>
          ) : portalStatus === 'checking' ? (
            <div className="py-8 flex flex-col items-center gap-3 text-center">
              <div className="w-7 h-7 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin" />
              <div className="text-sm text-slate-600">Verifying Retailer Portal link…</div>
            </div>
          ) : portalStatus === 'invalid' ? (
            <div className="space-y-4 text-center py-2">
              <div className="mx-auto w-11 h-11 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Invalid Retailer Portal Link</h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                This Retailer Portal link is invalid or has been rotated. Ask your Platform Owner to share the current Retailer Portal link.
              </p>
              <Button className="w-full" variant="outline" onClick={() => onNavigate('/')}>
                Return Home
              </Button>
            </div>
          ) : portalStatus === 'valid' ? (
            <div>
              <div className="flex items-center gap-2 text-indigo-700 text-xs font-semibold uppercase tracking-wider mb-1">
                <ShieldCheck className="h-4 w-4" />
                Owner-Shared Private Access
              </div>
              <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Authorized Retailer Portal</h1>
              <p className="mt-1 text-sm text-slate-600">
                Enter the email and password provided by your Platform Owner.
              </p>
            </div>
          ) : (
            <div>
              <div className="flex items-center gap-2 text-indigo-700 text-xs font-semibold uppercase tracking-wider mb-1">
                <Lock className="h-4 w-4" />
                Platform Administration
              </div>
              <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Owner Console Sign In</h1>
              <p className="mt-1 text-sm text-slate-600">
                Sign in with an existing Platform Owner account.
              </p>
            </div>
          )}

          {setupError && portalStatus !== 'invalid' && (
            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
              <span>{setupError}</span>
            </div>
          )}

          {error && portalStatus !== 'invalid' && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {info && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
              {info}
            </div>
          )}

          {mode === 'setup-owner' && ownerAlreadyExists ? (
            <div className="space-y-3 text-sm text-slate-700">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                Public Owner setup is disabled. Sign in to an existing Owner account and open the Owners &amp; Retailers section to add another Owner.
              </div>
              <Button className="w-full bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => onNavigate('/login')}>
                Go to Owner Sign In
              </Button>
              <Button className="w-full" variant="outline" onClick={() => onNavigate('/')}>
                Return Home
              </Button>
            </div>
          ) : mode === 'setup-owner' && firebaseUser ? (
            <form onSubmit={handleClaimBootstrap} className="space-y-4">
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">
                Authenticated as <span className="font-semibold text-slate-900">{firebaseUser.email}</span>
              </div>
              {config.bootstrapSecretRequired && (
                <div className="space-y-1.5">
                  <Label htmlFor="bootstrap-secret">Server Owner Bootstrap Secret</Label>
                  <Input
                    id="bootstrap-secret"
                    type="password"
                    value={bootstrapSecret}
                    onChange={(e) => setBootstrapSecret(e.target.value)}
                    placeholder="Enter OWNER_BOOTSTRAP_SECRET"
                    required
                  />
                </div>
              )}
              <Button type="submit" className="w-full bg-indigo-600 hover:bg-indigo-700 text-white" disabled={busy}>
                <KeyRound className="h-4 w-4 mr-2" />
                {busy ? 'Claiming Owner Role…' : 'Establish First Owner Account'}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="w-full" onClick={() => void logout()}>
                Switch Account
              </Button>
            </form>
          ) : mode === 'invite' && firebaseUser ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">
                Signed in as <span className="font-semibold text-slate-900">{firebaseUser.email}</span>
              </div>
              <Button
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
                disabled={busy}
                onClick={() => void handleAcceptInviteAfterLogin()}
              >
                {busy ? 'Activating Retailer Account…' : 'Verify & Activate Retailer Access'}
              </Button>
              <Button variant="ghost" size="sm" className="w-full" onClick={() => void logout()}>
                Sign in with a different account
              </Button>
            </div>
          ) : mode === 'setup-owner' ? (
            <div className="space-y-4">
              <Button
                type="button"
                size="lg"
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
                disabled={busy}
                onClick={() => void handleGoogleForSetupOrInvite()}
              >
                {busy ? 'Connecting to Google…' : 'Continue with Google'}
              </Button>
              <div className="relative flex py-1 items-center">
                <div className="flex-grow border-t border-slate-200" />
                <span className="shrink mx-3 text-xs text-slate-400">or sign in with existing admin email</span>
                <div className="flex-grow border-t border-slate-200" />
              </div>
              <form onSubmit={handleSetupOwnerAuth} className="space-y-3.5">
                <div className="space-y-1.5">
                  <Label htmlFor="setup-email">Email</Label>
                  <Input
                    id="setup-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@company.com"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="setup-password">Password</Label>
                  <Input
                    id="setup-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter administrator password"
                    required
                  />
                </div>
                <Button type="submit" className="w-full bg-indigo-600 hover:bg-indigo-700 text-white" disabled={busy}>
                  Sign In
                </Button>
              </form>
            </div>
          ) : portalStatus === 'checking' || portalStatus === 'invalid' ? null : (
            /* Login page (/login) — STRICTLY Email, Password, and Login button ONLY */
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="auth-email">Email</Label>
                <Input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={portalStatus === 'valid' ? 'retailer@company.com' : 'owner@company.com'}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="auth-password">Password</Label>
                <Input
                  id="auth-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  required
                />
              </div>
              <Button type="submit" className="w-full bg-indigo-600 hover:bg-indigo-700 text-white" disabled={busy}>
                {busy ? 'Logging in…' : 'Login'}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

