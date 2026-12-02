import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
];

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);

function buildProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'consent select_account' });
  return provider;
}

export interface GoogleAuthSnapshot {
  connected: boolean;
  user: User | null;
  accessToken: string | null;
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedGoogleUser: User | null = null;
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

export function initGoogleAuth(): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      cachedGoogleUser = user;
      if (!cachedAccessToken && !isSigningIn) {
        cachedAccessToken = null;
      }
    } else {
      cachedGoogleUser = null;
      cachedAccessToken = null;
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

export async function googleSignIn(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const provider = buildProvider();
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('ไม่ได้รับ Access Token สำหรับ Google Sheets และ Google Drive');
    }
    cachedAccessToken = credential.accessToken;
    cachedGoogleUser = result.user;
    emitState();
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export async function googleSignOut(): Promise<void> {
  await signOut(auth);
  cachedAccessToken = null;
  cachedGoogleUser = null;
  emitState();
}
