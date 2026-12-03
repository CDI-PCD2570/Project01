import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
];

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};

const effectiveFirebaseConfig = {
  ...firebaseConfig,
  apiKey: env.VITE_FIREBASE_API_KEY?.trim() || firebaseConfig.apiKey,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || firebaseConfig.authDomain,
  projectId: env.VITE_FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId,
  appId: env.VITE_FIREBASE_APP_ID?.trim() || firebaseConfig.appId,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || firebaseConfig.storageBucket,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || firebaseConfig.messagingSenderId,
};

const effectiveOAuthClientId =
  env.VITE_GOOGLE_OAUTH_CLIENT_ID?.trim() ||
  (firebaseConfig as { oAuthClientId?: string }).oAuthClientId ||
  '';

const firebaseApp = initializeApp(effectiveFirebaseConfig);
const auth = getAuth(firebaseApp);

function buildProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'consent select_account' });
  return provider;
}

export interface GoogleUserProfile {
  email?: string | null;
  displayName?: string | null;
}

export interface GoogleAuthSnapshot {
  connected: boolean;
  user: GoogleUserProfile | null;
  accessToken: string | null;
}

export class GoogleUnauthorizedDomainError extends Error {
  hostname: string;
  consoleUrl: string;

  constructor(hostname: string, projectId: string) {
    const consoleUrl = `https://console.firebase.google.com/project/${projectId}/authentication/settings`;
    super(
      `โดเมน "${hostname}" ยังไม่ได้รับอนุญาตใน Firebase Authentication (auth/unauthorized-domain) กรุณาเพิ่ม "${hostname}" ใน Authorized domains ของโปรเจกต์ ${projectId} หรือเข้าใช้งานผ่านโดเมนหลักที่อนุญาตไว้`
    );
    this.name = 'GoogleUnauthorizedDomainError';
    this.hostname = hostname;
    this.consoleUrl = consoleUrl;
  }
}

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        prompt?: string;
        callback: (resp: GisTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => { requestAccessToken: (overrideConfig?: { prompt?: string }) => void };
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

let isSigningIn = false;
let authSource: 'firebase' | 'gis' | null = null;
let cachedAccessToken: string | null = null;
let cachedGoogleUser: GoogleUserProfile | null = null;
const listeners = new Set<(snap: GoogleAuthSnapshot) => void>();

function emitState(): void {
  const snap: GoogleAuthSnapshot = {
    connected: Boolean(cachedAccessToken && cachedGoogleUser),
    user: cachedGoogleUser,
    accessToken: cachedAccessToken,
  };
  for (const listener of listeners) {
    listener(snap);
  }
}

let gisScriptPromise: Promise<void> | null = null;
function loadGisScript(): Promise<void> {
  const w = window as unknown as { google?: GisGlobal };
  if (w.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (!gisScriptPromise) {
    gisScriptPromise = new Promise<void>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-gis-client="true"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error('ไม่สามารถโหลด Google Identity Services ได้')), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.gisClient = 'true';
      const timer = window.setTimeout(() => {
        gisScriptPromise = null;
        reject(new Error('โหลด Google Identity Services หมดเวลา'));
      }, 8000);
      script.onload = () => {
        window.clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        gisScriptPromise = null;
        reject(new Error('ไม่สามารถโหลด Google Identity Services ได้'));
      };
      document.head.appendChild(script);
    });
  }
  return gisScriptPromise;
}

async function fetchGoogleDriveUserEmail(accessToken: string): Promise<GoogleUserProfile> {
  try {
    const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = (await res.json()) as { user?: { emailAddress?: string; displayName?: string } };
      if (json.user?.emailAddress) {
        return {
          email: json.user.emailAddress,
          displayName: json.user.displayName || json.user.emailAddress,
        };
      }
    }
  } catch {
    // ignore optional profile lookup failure
  }
  return { email: 'บัญชี Google ที่เชื่อมต่อแล้ว', displayName: 'Google Account' };
}

async function signInWithGisFallback(): Promise<{ user: GoogleUserProfile; accessToken: string }> {
  if (!effectiveOAuthClientId) {
    throw new Error('ไม่พบ Google OAuth Client ID สำหรับเชื่อมต่อสำรอง');
  }
  await loadGisScript();
  const w = window as unknown as { google?: GisGlobal };
  const oauth2 = w.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services ยังไม่พร้อมใช้งาน');
  }

  const accessToken = await new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: effectiveOAuthClientId,
      scope: SCOPES.join(' '),
      prompt: 'consent select_account',
      callback: (resp: GisTokenResponse) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'การเชื่อมต่อ Google ถูกยกเลิก'));
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || err?.type || 'ไม่สามารถเปิดหน้าต่างเข้าสู่ระบบ Google ได้'));
      },
    });
    client.requestAccessToken({ prompt: 'consent select_account' });
  });

  const profile = await fetchGoogleDriveUserEmail(accessToken);
  return { user: profile, accessToken };
}

export function initGoogleAuth(): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      cachedGoogleUser = {
        email: user.email,
        displayName: user.displayName,
      };
      authSource = 'firebase';
      if (!cachedAccessToken && !isSigningIn) {
        cachedAccessToken = null;
      }
    } else if (authSource !== 'gis') {
      cachedGoogleUser = null;
      cachedAccessToken = null;
      authSource = null;
    }
    emitState();
  });
}

export function subscribeGoogleAuth(listener: (snap: GoogleAuthSnapshot) => void): () => void {
  listeners.add(listener);
  listener({
    connected: Boolean(cachedAccessToken && cachedGoogleUser),
    user: cachedGoogleUser,
    accessToken: cachedAccessToken,
  });
  return () => {
    listeners.delete(listener);
  };
}

function isUnauthorizedDomainError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code || '';
  const message = (err as { message?: string }).message || '';
  return code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain');
}

export async function googleSignIn(): Promise<{ user: GoogleUserProfile; accessToken: string }> {
  try {
    isSigningIn = true;
    const provider = buildProvider();
    try {
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error('ไม่ได้รับ Access Token สำหรับ Google Sheets และ Google Drive');
      }
      cachedAccessToken = credential.accessToken;
      cachedGoogleUser = {
        email: result.user.email,
        displayName: result.user.displayName,
      };
      authSource = 'firebase';
      emitState();
      return { user: cachedGoogleUser, accessToken: cachedAccessToken };
    } catch (firebaseErr) {
      if (!isUnauthorizedDomainError(firebaseErr)) {
        throw firebaseErr;
      }

      // Automatic fallback to Google Identity Services (GIS) when Firebase Auth blocks an unauthorized domain
      try {
        const gisResult = await signInWithGisFallback();
        cachedAccessToken = gisResult.accessToken;
        cachedGoogleUser = gisResult.user;
        authSource = 'gis';
        emitState();
        return gisResult;
      } catch (gisErr) {
        const msg = gisErr instanceof Error ? gisErr.message : '';
        if (msg.includes('popup_closed') || msg.includes('access_denied')) {
          throw new Error('ยกเลิกการเข้าสู่ระบบด้วย Google');
        }
        throw new GoogleUnauthorizedDomainError(
          window.location.hostname || window.location.host,
          effectiveFirebaseConfig.projectId
        );
      }
    }
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export async function googleSignOut(): Promise<void> {
  if (authSource === 'gis' && cachedAccessToken) {
    const w = window as unknown as { google?: GisGlobal };
    w.google?.accounts?.oauth2?.revoke?.(cachedAccessToken);
  }
  await signOut(auth);
  cachedAccessToken = null;
  cachedGoogleUser = null;
  authSource = null;
  emitState();
}
