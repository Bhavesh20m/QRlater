import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase.ts';
import { isSupabaseEnabled, supabase } from '../lib/supabase.ts';
import { clearAllUserDrafts } from '../lib/useFormDraft.ts';
import { DEFAULT_PLATFORM_SETTINGS } from '../lib/platformService.ts';
import type { RetailerRecord, UserAccount, UserRole } from '../types/platform.ts';

export interface AuthSessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
}

interface AppConfig {
  backendProvider?: 'supabase' | 'firebase';
  publicBaseUrl: string;
  bootstrapSecretRequired: boolean;
  retailerAdminReady?: boolean;
  ownerBootstrapped?: boolean;
}

interface AuthContextValue {
  firebaseUser: AuthSessionUser | null;
  account: UserAccount | null;
  retailer: RetailerRecord | null;
  role: UserRole | null;
  isBootstrapped: boolean | null;
  setupError: string | null;
  config: AppConfig;
  loading: boolean;
  refreshProfile: () => Promise<void>;
  signInWithGoogle: (skipAutoPending?: boolean) => Promise<AuthSessionUser>;
  signInWithEmail: (email: string, password: string) => Promise<AuthSessionUser & { role: UserRole | null }>;
  signUpWithEmail: (email: string, password: string, displayName: string, skipAutoPending?: boolean) => Promise<AuthSessionUser>;
  sendPasswordReset: (email: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  sendRetailerLoginOtp: (email: string) => Promise<void>;
  verifyRetailerLoginOtp: (email: string, token: string) => Promise<{ role: UserRole | null }>;
  claimOwnerBootstrap: (secret: string) => Promise<void>;
  acceptInvitation: (inviteId: string) => Promise<void>;
  updateOwnDisplayName: (displayName: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isSupabaseSchemaMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: string; message?: string };
  const code = obj.code || '';
  const msg = (obj.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    code === '42883' ||
    code === '42501' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    msg.includes('permission denied for table')
  );
}

const SUPABASE_SCHEMA_SETUP_MSG =
  'Supabase database tables or permissions are not initialized yet. Run the updated /supabase/migrations/001_enterprise_nfc_qr_schema.sql in your Supabase SQL Editor.';

function toSessionUserFromFirebase(fbUser: FirebaseUser): AuthSessionUser {
  return {
    uid: fbUser.uid,
    email: fbUser.email,
    displayName: fbUser.displayName,
    emailVerified: fbUser.emailVerified,
  };
}

function toSessionUserFromSupabase(sbUser: SupabaseUser): AuthSessionUser {
  const meta = (sbUser.user_metadata || {}) as { full_name?: string; name?: string };
  return {
    uid: sbUser.id,
    email: sbUser.email ?? null,
    displayName: meta.full_name || meta.name || sbUser.email?.split('@')[0] || null,
    emailVerified: Boolean(sbUser.email_confirmed_at),
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [sessionUser, setSessionUser] = useState<AuthSessionUser | null>(null);
  const [rawSupabaseUser, setRawSupabaseUser] = useState<SupabaseUser | null>(null);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [retailer, setRetailer] = useState<RetailerRecord | null>(null);
  const [isBootstrapped, setIsBootstrapped] = useState<boolean | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [config, setConfig] = useState<AppConfig>({
    backendProvider: isSupabaseEnabled ? 'supabase' : 'firebase',
    publicBaseUrl: typeof window !== 'undefined' ? window.location.origin : '',
    bootstrapSecretRequired: false,
    retailerAdminReady: false,
  });
  const inFlightSupabaseLoads = React.useRef<Map<string, Promise<UserRole | null>>>(new Map());

  useEffect(() => {
    let active = true;
    fetch('/api/config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: AppConfig | null) => {
        if (active && data?.publicBaseUrl) {
          setConfig(data);
        }
      })
      .catch(() => {
        // Fallback to window.location.origin
      })
      .finally(() => {
        if (active) setConfigLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // ============================================================================
  // SUPABASE PROFILE LOADER (serialized & outside auth callback locks)
  // ============================================================================
  const loadSupabaseProfile = useCallback(async (sbUser: SupabaseUser, autoCreatePending = true): Promise<UserRole | null> => {
    if (!supabase) return null;
    if (!sbUser.email_confirmed_at) {
      setAccount(null);
      setRetailer(null);
      return null;
    }

    const existingPromise = inFlightSupabaseLoads.current.get(sbUser.id);
    if (existingPromise) {
      return await existingPromise;
    }

    const runLoad = async (): Promise<UserRole | null> => {
      if (!supabase) return null;

      const { data: bootData, error: bootErr } = await supabase
        .from('bootstrap_config')
        .select('id')
        .eq('id', 'owner')
        .maybeSingle();

      if (bootErr && isSupabaseSchemaMissingError(bootErr)) {
        setSetupError(SUPABASE_SCHEMA_SETUP_MSG);
        setIsBootstrapped(false);
        setAccount(null);
        setRetailer(null);
        return null;
      }
      setIsBootstrapped(Boolean(bootData));

      let userAcc: UserAccount | null = null;
      const { data: uRow, error: uErr } = await supabase
        .from('users')
        .select('*')
        .eq('uid', sbUser.id)
        .maybeSingle();

      if (uErr) {
        if (isSupabaseSchemaMissingError(uErr)) {
          setSetupError(SUPABASE_SCHEMA_SETUP_MSG);
          setAccount(null);
          setRetailer(null);
          return null;
        }
        throw new Error(uErr.message);
      }

      setSetupError(null);

      if (uRow) {
        userAcc = {
          uid: uRow.uid,
          email: uRow.email,
          displayName: uRow.display_name,
          role: uRow.role,
          retailerId: uRow.retailer_id ?? undefined,
          inviteId: uRow.invite_id ?? undefined,
          invitedByUid: uRow.invited_by_uid ?? undefined,
        };
      } else if (autoCreatePending && sbUser.email) {
        const meta = (sbUser.user_metadata || {}) as { full_name?: string; name?: string };
        const displayName = (meta.full_name || meta.name || sbUser.email.split('@')[0] || 'User').slice(0, 120);
        const { error: insErr } = await supabase.from('users').insert({
          uid: sbUser.id,
          email: sbUser.email.toLowerCase(),
          display_name: displayName,
          role: 'pending',
        });

        if (insErr) {
          if (insErr.code === '23505') {
            const { data: retryRow } = await supabase
              .from('users')
              .select('*')
              .eq('uid', sbUser.id)
              .maybeSingle();
            if (retryRow) {
              userAcc = {
                uid: retryRow.uid,
                email: retryRow.email,
                displayName: retryRow.display_name,
                role: retryRow.role,
                retailerId: retryRow.retailer_id ?? undefined,
                inviteId: retryRow.invite_id ?? undefined,
                invitedByUid: retryRow.invited_by_uid ?? undefined,
              };
            }
          } else if (isSupabaseSchemaMissingError(insErr)) {
            setSetupError(SUPABASE_SCHEMA_SETUP_MSG);
            setAccount(null);
            setRetailer(null);
            return null;
          } else {
            throw new Error(insErr.message);
          }
        } else {
          userAcc = {
            uid: sbUser.id,
            email: sbUser.email.toLowerCase(),
            displayName,
            role: 'pending',
          };
        }
      }

      if (userAcc?.role === 'owner') {
        const { data: adm } = await supabase.from('admins').select('uid').eq('uid', sbUser.id).maybeSingle();
        if (!adm) userAcc = { ...userAcc, role: 'pending' };
      }

      let retRecord: RetailerRecord | null = null;
      if (userAcc?.role === 'retailer' && userAcc.retailerId) {
        const { data: rRow } = await supabase
          .from('retailers')
          .select('*')
          .eq('id', userAcc.retailerId)
          .maybeSingle();
        if (rRow) {
          retRecord = {
            id: rRow.id,
            uid: rRow.uid ?? undefined,
            name: rRow.name,
            email: rRow.email,
            phone: rRow.phone ?? undefined,
            companyName: rRow.company_name ?? undefined,
            status: rRow.status,
            createdByUid: rRow.created_by_uid,
          };
          if (retRecord.status !== 'active') {
            userAcc = { ...userAcc, role: 'suspended' };
          }
        } else {
          userAcc = { ...userAcc, role: 'suspended' };
        }
      }

      setAccount(userAcc);
      setRetailer(retRecord);
      return userAcc?.role ?? null;
    };

    const promise = runLoad().finally(() => {
      inFlightSupabaseLoads.current.delete(sbUser.id);
    });
    inFlightSupabaseLoads.current.set(sbUser.id, promise);
    return await promise;
  }, []);

  // ============================================================================
  // FIREBASE PROFILE LOADER (Fallback when Supabase env vars are unset)
  // ============================================================================
  const loadFirebaseProfile = useCallback(async (fbUser: FirebaseUser, autoCreatePending = true): Promise<UserRole | null> => {
    if (!fbUser.emailVerified) {
      setAccount(null);
      setRetailer(null);
      return null;
    }

    try {
      const bootSnap = await getDoc(doc(db, 'bootstrapConfig', 'owner'));
      setIsBootstrapped(bootSnap.exists());
    } catch {
      setIsBootstrapped(null);
    }

    let userAcc: UserAccount | null = null;
    try {
      const uSnap = await getDoc(doc(db, 'users', fbUser.uid));
      if (uSnap.exists()) {
        userAcc = uSnap.data() as UserAccount;
      } else if (autoCreatePending && fbUser.email) {
        const newPending: UserAccount = {
          uid: fbUser.uid,
          email: fbUser.email.toLowerCase(),
          displayName: (fbUser.displayName || fbUser.email.split('@')[0] || 'User').slice(0, 120),
          role: 'pending',
        };
        await setDoc(doc(db, 'users', fbUser.uid), {
          ...newPending,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        userAcc = newPending;
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`);
    }

    if (userAcc?.role === 'owner') {
      try {
        const adminSnap = await getDoc(doc(db, 'admins', fbUser.uid));
        if (!adminSnap.exists()) {
          userAcc = { ...userAcc, role: 'pending' };
        }
      } catch {
        userAcc = { ...userAcc, role: 'pending' };
      }
    }

    let retRecord: RetailerRecord | null = null;
    if (userAcc?.role === 'retailer' && userAcc.retailerId) {
      try {
        const rSnap = await getDoc(doc(db, 'retailers', userAcc.retailerId));
        if (rSnap.exists()) {
          retRecord = rSnap.data() as RetailerRecord;
          if (retRecord.status !== 'active') {
            userAcc = { ...userAcc, role: 'suspended' };
          }
        } else {
          userAcc = { ...userAcc, role: 'suspended' };
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `retailers/${userAcc.retailerId}`);
      }
    }

    setAccount(userAcc);
    setRetailer(retRecord);
    return userAcc?.role ?? null;
  }, []);

  // Auth listener: keep Supabase onAuthStateChange strictly synchronous to avoid auth-lock deadlocks
  useEffect(() => {
    if (isSupabaseEnabled && supabase) {
      let mounted = true;
      supabase.auth
        .getSession()
        .then(({ data }) => {
          if (!mounted) return;
          const sbUser = data.session?.user ?? null;
          setRawSupabaseUser(sbUser);
          setSessionUser(sbUser ? toSessionUserFromSupabase(sbUser) : null);
          if (!sbUser) {
            setLoading(false);
          }
        })
        .catch(() => {
          if (mounted) setLoading(false);
        });

      const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!mounted) return;
        const sbUser = session?.user ?? null;
        setRawSupabaseUser(sbUser);
        setSessionUser(sbUser ? toSessionUserFromSupabase(sbUser) : null);
        if (!sbUser) {
          setAccount(null);
          setRetailer(null);
          setIsBootstrapped(null);
          setSetupError(null);
          setLoading(false);
        }
      });

      return () => {
        mounted = false;
        sub.subscription.unsubscribe();
      };
    }

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setSessionUser(fbUser ? toSessionUserFromFirebase(fbUser) : null);
      if (!fbUser) {
        setAccount(null);
        setRetailer(null);
        setIsBootstrapped(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        await loadFirebaseProfile(fbUser, true);
      } catch (err) {
        console.error('Auth profile load error:', err);
      } finally {
        setLoading(false);
      }
    });
    return unsub;
  }, [loadFirebaseProfile]);

  // Separate effect loads Supabase profile outside Supabase's internal _notifyAllSubscribers lock
  useEffect(() => {
    if (!isSupabaseEnabled || !supabase || !rawSupabaseUser) return;
    let active = true;
    setLoading(true);
    loadSupabaseProfile(rawSupabaseUser, true)
      .catch((err) => {
        if (active) {
          setSetupError(err instanceof Error ? err.message : 'Unable to load Supabase profile.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [rawSupabaseUser, loadSupabaseProfile]);

  const refreshProfile = useCallback(async () => {
    if (isSupabaseEnabled && supabase) {
      const { data } = await supabase.auth.getUser();
      if (data.user) {
        setRawSupabaseUser(data.user);
        setSessionUser(toSessionUserFromSupabase(data.user));
        await loadSupabaseProfile(data.user, true);
      }
      return;
    }
    const cur = auth.currentUser;
    if (!cur) return;
    await cur.reload();
    setSessionUser(auth.currentUser ? toSessionUserFromFirebase(auth.currentUser) : null);
    if (auth.currentUser) {
      await loadFirebaseProfile(auth.currentUser, true);
    }
  }, [loadFirebaseProfile, loadSupabaseProfile]);

  const signInWithGoogle = useCallback(
    async (skipAutoPending = false): Promise<AuthSessionUser> => {
      if (isSupabaseEnabled && supabase) {
        const redirectTo = `${window.location.origin}${window.location.pathname}`;
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo },
        });
        if (error) throw new Error(error.message);
        // Browser navigates to Google OAuth consent screen
        return { uid: '', email: null, displayName: null, emailVerified: false };
      }

      const cred = await signInWithPopup(auth, googleProvider);
      if (!skipAutoPending) {
        await loadFirebaseProfile(cred.user, true);
      }
      return toSessionUserFromFirebase(cred.user);
    },
    [loadFirebaseProfile]
  );

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<AuthSessionUser & { role: UserRole | null }> => {
      if (isSupabaseEnabled && supabase) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error || !data.user) throw new Error(error?.message || 'Sign in failed.');
        setRawSupabaseUser(data.user);
        setSessionUser(toSessionUserFromSupabase(data.user));
        const resolvedRole = await loadSupabaseProfile(data.user, true);
        return { ...toSessionUserFromSupabase(data.user), role: resolvedRole };
      }

      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      const resolvedRole = await loadFirebaseProfile(cred.user, true);
      return { ...toSessionUserFromFirebase(cred.user), role: resolvedRole };
    },
    [loadFirebaseProfile, loadSupabaseProfile]
  );

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string, skipAutoPending = false): Promise<AuthSessionUser> => {
      if (config.ownerBootstrapped === true || isBootstrapped !== false) {
        throw new Error('Public account creation is permanently disabled. Existing Owners can create accounts only from inside the Owner Dashboard.');
      }
      if (isSupabaseEnabled && supabase) {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: { full_name: displayName.trim().slice(0, 120) },
            emailRedirectTo: `${window.location.origin}${window.location.pathname}`,
          },
        });
        if (error || !data.user) throw new Error(error?.message || 'Sign up failed.');
        setRawSupabaseUser(data.user);
        setSessionUser(toSessionUserFromSupabase(data.user));
        if (!skipAutoPending && data.user.email_confirmed_at) {
          await loadSupabaseProfile(data.user, true);
        }
        return toSessionUserFromSupabase(data.user);
      }

      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      if (displayName.trim()) {
        await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 120) });
      }
      await sendEmailVerification(cred.user);
      if (!skipAutoPending && cred.user.emailVerified) {
        await loadFirebaseProfile(cred.user, true);
      }
      return toSessionUserFromFirebase(cred.user);
    },
    [config.ownerBootstrapped, isBootstrapped, loadFirebaseProfile, loadSupabaseProfile]
  );

  const sendPasswordReset = useCallback(async (email: string) => {
    if (isSupabaseEnabled && supabase) {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/login`,
      });
      if (error) throw new Error(error.message);
      return;
    }
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const resendVerification = useCallback(async () => {
    if (isSupabaseEnabled && supabase) {
      if (sessionUser?.email) {
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email: sessionUser.email,
        });
        if (error) throw new Error(error.message);
      }
      return;
    }
    if (auth.currentUser && !auth.currentUser.emailVerified) {
      await sendEmailVerification(auth.currentUser);
    }
  }, [sessionUser?.email]);

  // Retailer two-factor step: provider-issued single-use email OTP (Supabase Auth).
  const sendRetailerLoginOtp = useCallback(async (email: string) => {
    if (!isSupabaseEnabled || !supabase) {
      throw new Error(
        'Email OTP verification requires Supabase authentication on this deployment.'
      );
    }
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        shouldCreateUser: false,
        emailRedirectTo: `${window.location.origin}/login`,
      },
    });
    if (error) {
      throw new Error(
        error.message || 'Unable to send a verification code. Please try again shortly.'
      );
    }
  }, []);

  const verifyRetailerLoginOtp = useCallback(
    async (email: string, token: string): Promise<{ role: UserRole | null }> => {
      if (!isSupabaseEnabled || !supabase) {
        throw new Error(
          'Email OTP verification requires Supabase authentication on this deployment.'
        );
      }
      const cleanToken = token.replace(/\D/g, '');
      if (cleanToken.length !== 6) {
        throw new Error('Enter the 6-digit verification code from your email.');
      }
      const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: cleanToken,
        type: 'email',
      });
      if (error || !data.user) {
        throw new Error('That verification code is invalid, expired, or already used.');
      }
      setRawSupabaseUser(data.user);
      setSessionUser(toSessionUserFromSupabase(data.user));
      const resolvedRole = await loadSupabaseProfile(data.user, true);
      return { role: resolvedRole };
    },
    [loadSupabaseProfile]
  );

  const claimOwnerBootstrap = useCallback(
    async (secret: string) => {
      if (isSupabaseEnabled && supabase) {
        const { data: sesData } = await supabase.auth.getSession();
        const accessToken = sesData.session?.access_token;
        const sbUser = sesData.session?.user;
        if (!accessToken || !sbUser || !sbUser.email_confirmed_at) {
          throw new Error('Please sign in with a verified account first.');
        }

        const verifyRes = await fetch('/api/bootstrap/verify-secret', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ secret }),
        });
        const verifyBody = (await verifyRes.json()) as { error?: string; verified?: boolean };
        if (!verifyRes.ok || !verifyBody.verified) {
          throw new Error(verifyBody.error || 'Owner bootstrap verification failed.');
        }

        const { error } = await supabase.rpc('bootstrap_first_owner', {
          p_canonical_domain: config.publicBaseUrl || window.location.origin,
        });
        if (error) throw new Error(error.message);

        await loadSupabaseProfile(sbUser, false);
        return;
      }

      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified || !fbUser.email) {
        throw new Error('Please sign in with a verified Google/email account first.');
      }
      const idToken = await fbUser.getIdToken();
      const verifyRes = await fetch('/api/bootstrap/verify-secret', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ secret }),
      });

      const verifyBody = (await verifyRes.json()) as { error?: string; verified?: boolean };
      if (!verifyRes.ok || !verifyBody.verified) {
        throw new Error(verifyBody.error || 'Owner bootstrap verification failed.');
      }

      const displayName = (fbUser.displayName || fbUser.email.split('@')[0] || 'Platform Owner').slice(0, 120);
      const batch = writeBatch(db);
      batch.set(doc(db, 'bootstrapConfig', 'owner'), {
        ownerUid: fbUser.uid,
        ownerEmail: fbUser.email.toLowerCase(),
        bootstrappedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'admins', fbUser.uid), {
        uid: fbUser.uid,
        email: fbUser.email.toLowerCase(),
        grantedBy: 'bootstrap',
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', fbUser.uid), {
        uid: fbUser.uid,
        email: fbUser.email.toLowerCase(),
        displayName,
        role: 'owner',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'platformSettings', 'global'), {
        ...DEFAULT_PLATFORM_SETTINGS,
        canonicalDomain: config.publicBaseUrl || window.location.origin,
        updatedByUid: fbUser.uid,
        updatedAt: serverTimestamp(),
      });

      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'bootstrapConfig/owner');
      }

      await loadFirebaseProfile(fbUser, false);
    },
    [config.publicBaseUrl, loadFirebaseProfile, loadSupabaseProfile]
  );

  const acceptInvitation = useCallback(
    async (inviteId: string) => {
      if (isSupabaseEnabled && supabase) {
        const { data: userData } = await supabase.auth.getUser();
        if (!userData.user || !userData.user.email_confirmed_at) {
          throw new Error('Please sign in with your invited verified Gmail account first.');
        }
        const { error } = await supabase.rpc('accept_retailer_invitation', {
          p_invite_id: inviteId.trim(),
        });
        if (error) throw new Error(error.message);
        await loadSupabaseProfile(userData.user, false);
        return;
      }

      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified || !fbUser.email) {
        throw new Error('Please sign in with your invited verified Gmail account first.');
      }
      const cleanId = inviteId.trim();
      const invSnap = await getDoc(doc(db, 'invitations', cleanId));
      if (!invSnap.exists()) {
        throw new Error('Invitation not found or you are signed in with a different email than invited.');
      }
      const inv = invSnap.data() as {
        id: string;
        email: string;
        retailerName: string;
        retailerId: string;
        status: string;
        invitedByUid: string;
      };
      if (inv.status !== 'pending') {
        throw new Error(`This invitation is ${inv.status}.`);
      }
      if (inv.email.toLowerCase() !== fbUser.email.toLowerCase()) {
        throw new Error(`This invitation is issued to ${inv.email}, but you signed in as ${fbUser.email}.`);
      }

      const existingUserSnap = await getDoc(doc(db, 'users', fbUser.uid));
      const batch = writeBatch(db);

      batch.update(doc(db, 'invitations', inv.id), {
        status: 'accepted',
        acceptedUid: fbUser.uid,
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'retailers', inv.retailerId), {
        uid: fbUser.uid,
        status: 'active',
        updatedAt: serverTimestamp(),
      });

      if (existingUserSnap.exists()) {
        batch.update(doc(db, 'users', fbUser.uid), {
          role: 'retailer',
          retailerId: inv.retailerId,
          inviteId: inv.id,
          invitedByUid: inv.invitedByUid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(doc(db, 'users', fbUser.uid), {
          uid: fbUser.uid,
          email: fbUser.email.toLowerCase(),
          displayName: (fbUser.displayName || inv.retailerName || 'Retailer').slice(0, 120),
          role: 'retailer',
          retailerId: inv.retailerId,
          inviteId: inv.id,
          invitedByUid: inv.invitedByUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `invitations/${inv.id}`);
      }

      await loadFirebaseProfile(fbUser, false);
    },
    [loadFirebaseProfile, loadSupabaseProfile]
  );

  const updateOwnDisplayName = useCallback(
    async (displayName: string) => {
      if (!account) return;
      const clean = displayName.trim().slice(0, 120);
      if (!clean) throw new Error('Display name is required.');

      if (isSupabaseEnabled && supabase) {
        const { error } = await supabase
          .from('users')
          .update({ display_name: clean, updated_at: new Date().toISOString() })
          .eq('uid', account.uid);
        if (error) throw new Error(error.message);
        setAccount({ ...account, displayName: clean });
        return;
      }

      const fbUser = auth.currentUser;
      if (!fbUser) return;
      try {
        await updateDoc(doc(db, 'users', fbUser.uid), {
          displayName: clean,
          updatedAt: serverTimestamp(),
        });
        setAccount({ ...account, displayName: clean });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${fbUser.uid}`);
      }
    },
    [account]
  );

  const logout = useCallback(async () => {
    clearAllUserDrafts(sessionUser?.uid);
    if (isSupabaseEnabled && supabase) {
      await supabase.auth.signOut();
    } else {
      await signOut(auth);
    }
    setAccount(null);
    setRetailer(null);
    setRawSupabaseUser(null);
    setSessionUser(null);
    setSetupError(null);
  }, [sessionUser?.uid]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser: sessionUser,
        account,
        retailer,
        role: account?.role ?? null,
        isBootstrapped,
        setupError,
        config,
        loading: loading || !configLoaded,
        refreshProfile,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        resendVerification,
        sendRetailerLoginOtp,
        verifyRetailerLoginOtp,
        claimOwnerBootstrap,
        acceptInvitation,
        updateOwnDisplayName,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
