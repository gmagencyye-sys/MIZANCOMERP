import { getApps, initializeApp, type FirebaseApp } from "@firebase/app";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from "@firebase/auth";

/**
 * MIZAN ERP — Web Firebase Authentication Adapter (ADR-023 / CON-10)
 *
 * Security invariants:
 * - Firebase is used strictly for Authentication Identity ONLY (zero Firestore financial ledger).
 * - Strict `inMemoryPersistence`: ZERO Firebase ID tokens or refresh tokens are written to
 *   localStorage, sessionStorage, or IndexedDB.
 * - Fail-closed when `VITE_FIREBASE_*` environment variables are missing.
 * - Anonymous users are strictly rejected for financial operations.
 */

export interface FirebaseWebEnvConfig {
  readonly apiKey: string;
  readonly authDomain: string;
  readonly projectId: string;
  readonly appId: string;
}

export interface AuthSessionSnapshot {
  readonly configured: boolean;
  readonly signedIn: boolean;
  readonly uid: string | null;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly emailVerified: boolean;
}

export class FirebaseAuthNotConfiguredError extends Error {
  readonly code = "FIREBASE_AUTH_NOT_CONFIGURED";
  constructor() {
    super(
      "Firebase Authentication environment variables (VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID) are not configured. Fail-closed."
    );
    this.name = "FirebaseAuthNotConfiguredError";
  }
}

export function readFirebaseEnvConfig(
  envSource?: Record<string, string | undefined>
): FirebaseWebEnvConfig | null {
  const env: Record<string, string | undefined> =
    envSource ??
    (import.meta.env
      ? {
          VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
          VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
          VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
          VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
        }
      : {});
  const apiKey = (env.VITE_FIREBASE_API_KEY ?? "").trim();
  const authDomain = (env.VITE_FIREBASE_AUTH_DOMAIN ?? "").trim();
  const projectId = (env.VITE_FIREBASE_PROJECT_ID ?? "").trim();
  const appId = (env.VITE_FIREBASE_APP_ID ?? "").trim();

  if (!apiKey || !authDomain || !projectId || !appId) {
    return null;
  }
  return { apiKey, authDomain, projectId, appId };
}

export function isFirebaseConfigured(
  envSource?: Record<string, string | undefined>
): boolean {
  return readFirebaseEnvConfig(envSource) !== null;
}

export function readFirebaseAuthEmulatorUrl(
  envSource?: Record<string, string | undefined>
): string | null {
  const raw = (
    envSource
      ? envSource.VITE_FIREBASE_AUTH_EMULATOR_URL
      : import.meta.env
        ? import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL
        : undefined
  )?.trim() ?? "";
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let emulatorApplied = false;
let persistenceApplied = false;

async function ensureAuthInstance(
  envSource?: Record<string, string | undefined>
): Promise<Auth> {
  const config = readFirebaseEnvConfig(envSource);
  if (!config) {
    throw new FirebaseAuthNotConfiguredError();
  }
  if (!cachedApp) {
    const existing = getApps();
    cachedApp = existing.length > 0 ? existing[0] : initializeApp(config);
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(cachedApp);
  }
  if (!emulatorApplied) {
    const emulatorUrl = readFirebaseAuthEmulatorUrl(envSource);
    if (emulatorUrl) {
      connectAuthEmulator(cachedAuth, emulatorUrl, { disableWarnings: true });
    }
    emulatorApplied = true;
  }
  if (!persistenceApplied) {
    await setPersistence(cachedAuth, inMemoryPersistence);
    persistenceApplied = true;
  }
  return cachedAuth;
}

function toSnapshot(configured: boolean, user: User | null): AuthSessionSnapshot {
  if (!user || user.isAnonymous) {
    return {
      configured,
      signedIn: false,
      uid: null,
      email: null,
      displayName: null,
      emailVerified: false,
    };
  }
  return {
    configured,
    signedIn: true,
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    emailVerified: user.emailVerified === true,
  };
}

export function subscribeFirebaseAuthState(
  onUpdate: (snapshot: AuthSessionSnapshot) => void,
  envSource?: Record<string, string | undefined>
): () => void {
  if (!isFirebaseConfigured(envSource)) {
    onUpdate(toSnapshot(false, null));
    return () => {};
  }

  let unsubscribed = false;
  let innerUnsub: (() => void) | null = null;

  void ensureAuthInstance(envSource)
    .then((auth) => {
      if (unsubscribed) return;
      innerUnsub = onAuthStateChanged(auth, (user) => {
        onUpdate(toSnapshot(true, user));
      });
    })
    .catch(() => {
      if (!unsubscribed) {
        onUpdate(toSnapshot(false, null));
      }
    });

  return () => {
    unsubscribed = true;
    if (innerUnsub) {
      innerUnsub();
    }
  };
}

export async function signInWithFirebaseEmail(
  email: string,
  password: string,
  envSource?: Record<string, string | undefined>
): Promise<AuthSessionSnapshot> {
  const auth = await ensureAuthInstance(envSource);
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  if (credential.user.isAnonymous) {
    await signOut(auth);
    throw new Error("ANONYMOUS_AUTH_FORBIDDEN");
  }
  return toSnapshot(true, credential.user);
}

export async function signUpWithFirebaseEmail(
  email: string,
  password: string,
  envSource?: Record<string, string | undefined>
): Promise<AuthSessionSnapshot> {
  const auth = await ensureAuthInstance(envSource);
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  return toSnapshot(true, credential.user);
}

export async function signOutFirebaseSession(): Promise<void> {
  if (!cachedAuth) return;
  await signOut(cachedAuth);
}

export async function getFirebaseBearerIdToken(
  forceRefresh = false,
  envSource?: Record<string, string | undefined>
): Promise<string | null> {
  if (!isFirebaseConfigured(envSource)) {
    return null;
  }
  const auth = await ensureAuthInstance(envSource);
  const user = auth.currentUser;
  if (!user || user.isAnonymous) {
    return null;
  }
  const token = await user.getIdToken(forceRefresh);
  return token && token.trim().length > 0 ? token.trim() : null;
}
