import { initializeApp } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCustomToken,
  onAuthStateChanged,
  signOut,
  setPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  getToken as getAppCheckToken
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-app-check.js";
import {
  firebaseConfig,
  recaptchaV3SiteKey,
  isFirebaseConfigured,
  getFunctionsBaseUrl
} from "./firebase-config.js";

let app = null;
let auth = null;
let db = null;
let appCheck = null;

function ensureInitialized() {
  if (!isFirebaseConfigured()) {
    return false;
  }
  if (!app) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    setPersistence(auth, browserLocalPersistence).catch(() => {});

    if (recaptchaV3SiteKey) {
      appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(recaptchaV3SiteKey),
        isTokenAutoRefreshEnabled: true
      });
    }
  }
  return true;
}

async function getOptionalAppCheckHeaders() {
  if (!appCheck) return {};
  try {
    const result = await getAppCheckToken(appCheck, false);
    if (result?.token) {
      return { "X-Firebase-AppCheck": result.token };
    }
  } catch {
    // Non-blocking when App Check is optional
  }
  return {};
}

export function isBackendReady() {
  return ensureInitialized();
}

export function subscribeAuthState(callback) {
  if (!ensureInitialized()) {
    callback(null, { unconfigured: true });
    return () => {};
  }
  return onAuthStateChanged(auth, (user) => {
    callback(user, { unconfigured: false });
  });
}

export async function signInWithGoogle() {
  if (!ensureInitialized()) {
    throw new Error("Firebase is not configured yet. Add your Firebase Web App config to js/firebase-config.js.");
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  try {
    const credential = await signInWithPopup(auth, provider);
    const user = credential.user;
    await upsertGoogleUserProfile(user);
    return user;
  } catch (err) {
    if (err.code === "auth/popup-closed-by-user") {
      throw new Error("Google sign-in was cancelled.");
    }
    if (err.code === "auth/popup-blocked") {
      throw new Error("Pop-up was blocked by your browser. Please allow pop-ups and try again.");
    }
    if (err.code === "auth/account-exists-with-different-credential") {
      throw new Error("An account with this email already exists. Please sign in using Email OTP.");
    }
    if (err.code === "auth/unauthorized-domain") {
      throw new Error("This domain is not authorized in Firebase Authentication settings.");
    }
    throw new Error("Google sign-in failed. Please try again.");
  }
}

async function upsertGoogleUserProfile(user) {
  const userRef = doc(db, "users", user.uid);
  const snap = await getDoc(userRef);

  if (!snap.exists()) {
    const fallbackName = user.email ? user.email.split("@")[0] : "Portfolio User";
    await setDoc(userRef, {
      uid: user.uid,
      displayName: (user.displayName || fallbackName).slice(0, 100),
      email: user.email || "",
      photoURL: user.photoURL || null,
      emailVerified: Boolean(user.emailVerified),
      provider: "google",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
      role: "user",
      profileCompleted: false
    });
  } else {
    await updateDoc(userRef, {
      photoURL: user.photoURL || snap.data().photoURL || null,
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp()
    });
  }
}

export async function requestEmailOtp(email) {
  if (!ensureInitialized()) {
    throw new Error("Firebase is not configured yet. Add your Firebase Web App config to js/firebase-config.js.");
  }

  const baseUrl = getFunctionsBaseUrl();
  const appCheckHeaders = await getOptionalAppCheckHeaders();

  const response = await fetch(`${baseUrl}/requestEmailOtp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...appCheckHeaders
    },
    body: JSON.stringify({ email })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Unable to send verification code.");
    error.retryAfterSeconds = data.retryAfterSeconds || 0;
    throw error;
  }

  return data;
}

export async function verifyEmailOtp(email, otp) {
  if (!ensureInitialized()) {
    throw new Error("Firebase is not configured yet. Add your Firebase Web App config to js/firebase-config.js.");
  }

  const baseUrl = getFunctionsBaseUrl();
  const appCheckHeaders = await getOptionalAppCheckHeaders();

  const response = await fetch(`${baseUrl}/verifyEmailOtp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...appCheckHeaders
    },
    body: JSON.stringify({ email, otp })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.customToken) {
    throw new Error(data.error || "Invalid or expired verification code.");
  }

  const credential = await signInWithCustomToken(auth, data.customToken);
  return credential.user;
}

export async function getUserProfile(uid) {
  if (!ensureInitialized()) return null;
  const userRef = doc(db, "users", uid);
  const snap = await getDoc(userRef);
  return snap.exists() ? snap.data() : null;
}

export async function updateUserProfile(uid, { displayName, profileCompleted }) {
  if (!ensureInitialized()) {
    throw new Error("Firebase is not configured.");
  }
  const cleanName = typeof displayName === "string" ? displayName.trim() : "";
  if (cleanName.length < 1 || cleanName.length > 100) {
    throw new Error("Display name must be between 1 and 100 characters.");
  }

  const userRef = doc(db, "users", uid);
  await updateDoc(userRef, {
    displayName: cleanName,
    profileCompleted: Boolean(profileCompleted),
    updatedAt: serverTimestamp()
  });
}

export async function signOutUser() {
  if (!ensureInitialized()) return;
  await signOut(auth);
}
