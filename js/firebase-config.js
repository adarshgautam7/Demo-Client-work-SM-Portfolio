/**
 * Public Firebase Web App Configuration
 * Safe to expose in frontend code (never place Admin SDK keys or email API keys here).
 * Replace the placeholder values below with your Firebase Web App SDK config
 * from Firebase Console -> Project Settings -> Your apps -> Web app.
 */
export const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

/**
 * Optional Firebase App Check reCAPTCHA v3 Site Key (public).
 * Register your site at Firebase Console -> App Check -> Apps -> Register (reCAPTCHA v3).
 */
export const recaptchaV3SiteKey = "";

/**
 * Cloud Functions base URL (e.g. https://us-central1-<project-id>.cloudfunctions.net)
 * Leave empty to auto-derive from firebaseConfig.projectId.
 */
export const functionsBaseUrlOverride = "";

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
  );
}

export function getFunctionsBaseUrl() {
  if (functionsBaseUrlOverride) {
    return functionsBaseUrlOverride.replace(/\/$/, "");
  }
  if (!firebaseConfig.projectId) return "";
  return `https://us-central1-${firebaseConfig.projectId}.cloudfunctions.net`;
}
