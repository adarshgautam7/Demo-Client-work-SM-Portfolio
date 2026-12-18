/**
 * SMRITI Portfolio - Firebase Authentication Module
 * Implements:
 * 1. Google Sign-In (GoogleAuthProvider + signInWithPopup)
 * 2. Email & Password Signup with sendEmailVerification()
 * 3. Strict Email Verification enforcement on Login (user.emailVerified === true)
 * 4. Resend Verification Email flow
 * 5. Persistent Auth State via onAuthStateChanged
 * 6. Protected Resume Access for verified users only
 */

import { auth } from "./firebase-config.js";
import {
  GoogleAuthProvider,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js";

// Module state
let currentVerifiedUser = null;
let isProcessingAuthAction = false;
let pendingVerificationCreds = null; // In-memory only for Resend Verification Email
let pendingProtectedAction = null;
let authMode = "login"; // 'login' | 'signup'
let isAuthGateLocked = false;
let authGateTimer = null;
const AUTH_GATE_DELAY_MS = 2000;

// DOM Elements
const els = {
  // Navbar Auth Controls
  navAuthLoggedOut: document.getElementById("nav-auth-logged-out"),
  navAuthLoggedIn: document.getElementById("nav-auth-logged-in"),
  navOpenAuthBtn: document.getElementById("nav-open-auth-btn"),
  navUserTrigger: document.getElementById("nav-user-trigger"),
  navUserAvatar: document.getElementById("nav-user-avatar"),
  navUserInitials: document.getElementById("nav-user-initials"),
  navUserName: document.getElementById("nav-user-name"),
  navUserDropdown: document.getElementById("nav-user-dropdown"),
  dropdownUserAvatar: document.getElementById("dropdown-user-avatar"),
  dropdownUserInitials: document.getElementById("dropdown-user-initials"),
  dropdownUserName: document.getElementById("dropdown-user-name"),
  dropdownUserEmail: document.getElementById("dropdown-user-email"),
  navLogoutBtn: document.getElementById("nav-logout-btn"),

  // Auth Modal
  authModal: document.getElementById("auth-modal"),
  authModalClose: document.getElementById("auth-modal-close"),
  authTabLogin: document.getElementById("auth-tab-login"),
  authTabSignup: document.getElementById("auth-tab-signup"),
  authGoogleBtn: document.getElementById("auth-google-btn"),
  authForm: document.getElementById("auth-form"),
  authNameGroup: document.getElementById("auth-name-group"),
  authNameInput: document.getElementById("auth-name"),
  authEmailInput: document.getElementById("auth-email"),
  authPasswordInput: document.getElementById("auth-password"),
  authTogglePw: document.getElementById("auth-toggle-pw"),
  authForgotBtn: document.getElementById("auth-forgot-btn"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  authFeedback: document.getElementById("auth-feedback"),
  authResendContainer: document.getElementById("auth-resend-container"),
  authResendBtn: document.getElementById("auth-resend-btn")
};

// Map Firebase Auth error codes to clean, user-friendly messages
function getFriendlyAuthError(error) {
  const code = error?.code || "";
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Invalid email or password. If you haven't created an email account yet, use the Sign Up tab — or if you previously signed in with Google, use Continue with Google or Forgot password?.";
    case "auth/email-already-in-use":
      return "An account with this email already exists. Please log in instead.";
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/weak-password":
      return "Password is too weak. Please use at least 6 characters.";
    case "auth/popup-closed-by-user":
      return "Google sign-in popup was closed before completing. Please try again.";
    case "auth/cancelled-popup-request":
      return "Sign-in request was cancelled. Please try again.";
    case "auth/popup-blocked":
      return "Sign-in popup was blocked by your browser. Please allow popups for this site.";
    case "auth/unauthorized-domain":
      return "This domain is not authorized for Google Sign-In in Firebase Console.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a few minutes before trying again.";
    case "auth/network-request-failed":
      return "Network error. Please check your internet connection and try again.";
    case "auth/user-disabled":
      return "This account has been disabled. Please contact support.";
    default:
      return error?.message || "Authentication failed. Please try again.";
  }
}

// Helper for toast notifications (uses global showToast from script.js if present)
function notifyToast(message) {
  if (typeof window.showToast === "function") {
    window.showToast(message);
  }
}

// Feedback Banner Helpers
function clearAuthFeedback() {
  if (!els.authFeedback) return;
  els.authFeedback.textContent = "";
  els.authFeedback.className = "auth-feedback hidden";
  if (els.authResendContainer) {
    els.authResendContainer.classList.add("hidden");
  }
}

function showAuthFeedback(message, type = "error", showResend = false) {
  if (!els.authFeedback) return;
  els.authFeedback.textContent = message;
  els.authFeedback.className = `auth-feedback auth-feedback-${type}`;
  if (els.authResendContainer) {
    if (showResend) {
      els.authResendContainer.classList.remove("hidden");
    } else {
      els.authResendContainer.classList.add("hidden");
    }
  }
}

// Loading State Helpers
function setButtonLoading(button, isLoading, loadingText) {
  if (!button) return;
  if (isLoading) {
    button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add("is-loading");
    button.innerHTML = `<span class="auth-spinner" aria-hidden="true"></span><span>${loadingText}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove("is-loading");
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

function setAllAuthButtonsDisabled(disabled) {
  if (els.authGoogleBtn) els.authGoogleBtn.disabled = disabled;
  if (els.authSubmitBtn) els.authSubmitBtn.disabled = disabled;
  if (els.authResendBtn) els.authResendBtn.disabled = disabled;
}

// Mandatory Auth Gate Helpers
function setAuthGateLocked(locked) {
  isAuthGateLocked = locked;
  if (locked) {
    document.body.setAttribute("data-auth-locked", "true");
    els.authModal?.classList.add("auth-gate-locked");
    els.authModalClose?.classList.add("hidden");
  } else {
    document.body.removeAttribute("data-auth-locked");
    els.authModal?.classList.remove("auth-gate-locked");
    els.authModalClose?.classList.remove("hidden");
  }
}

function cancelAuthGate() {
  if (authGateTimer) {
    clearTimeout(authGateTimer);
    authGateTimer = null;
  }
  setAuthGateLocked(false);
}

function scheduleAuthGate() {
  if (authGateTimer) {
    clearTimeout(authGateTimer);
  }
  if (currentVerifiedUser) return;

  authGateTimer = setTimeout(() => {
    authGateTimer = null;
    if (!currentVerifiedUser && !isProcessingAuthAction) {
      setAuthGateLocked(true);
      openAuthModal(
        "login",
        "Please sign in with Google or a verified email to continue exploring the portfolio."
      );
    }
  }, AUTH_GATE_DELAY_MS);
}

// Modal Open / Close
function openAuthModal(mode = "login", infoMessage = null) {
  if (!els.authModal) return;
  switchAuthMode(mode);
  if (infoMessage) {
    showAuthFeedback(infoMessage, "info", false);
  }
  els.authModal.classList.add("active");
  els.authModal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeAuthModal(force = false) {
  if (!els.authModal) return;
  if (isAuthGateLocked && !force) return;
  els.authModal.classList.remove("active");
  els.authModal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  pendingProtectedAction = null;
}

function switchAuthMode(mode) {
  authMode = mode;
  clearAuthFeedback();

  if (mode === "signup") {
    els.authTabSignup?.classList.add("active");
    els.authTabLogin?.classList.remove("active");
    els.authNameGroup?.classList.remove("hidden");
    els.authForgotBtn?.classList.add("hidden");
    if (els.authSubmitBtn) {
      els.authSubmitBtn.innerHTML = `<span>Create Account &amp; Verify Email</span>`;
    }
    if (els.authPasswordInput) {
      els.authPasswordInput.setAttribute("autocomplete", "new-password");
    }
  } else {
    els.authTabLogin?.classList.add("active");
    els.authTabSignup?.classList.remove("active");
    els.authNameGroup?.classList.add("hidden");
    els.authForgotBtn?.classList.remove("hidden");
    if (els.authSubmitBtn) {
      els.authSubmitBtn.innerHTML = `<span>Sign In with Email</span>`;
    }
    if (els.authPasswordInput) {
      els.authPasswordInput.setAttribute("autocomplete", "current-password");
    }
  }
}

// User Avatar & Profile Rendering
function getInitials(name, email) {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function renderAvatar(imgEl, initialsEl, photoURL, displayName, email) {
  const initials = getInitials(displayName, email);
  if (initialsEl) initialsEl.textContent = initials;

  if (photoURL && imgEl) {
    imgEl.src = photoURL;
    imgEl.alt = displayName || "User profile";
    imgEl.classList.remove("hidden");
    if (initialsEl) initialsEl.classList.add("hidden");
    imgEl.onerror = () => {
      imgEl.classList.add("hidden");
      if (initialsEl) initialsEl.classList.remove("hidden");
    };
  } else {
    if (imgEl) {
      imgEl.src = "";
      imgEl.classList.add("hidden");
    }
    if (initialsEl) initialsEl.classList.remove("hidden");
  }
}

function updateAuthUI(user) {
  const isVerified = Boolean(user && user.emailVerified);
  currentVerifiedUser = isVerified ? user : null;

  if (isVerified) {
    cancelAuthGate();
    const displayName = user.displayName || user.email?.split("@")[0] || "Verified User";
    const email = user.email || "";

    els.navAuthLoggedOut?.classList.add("hidden");
    els.navAuthLoggedIn?.classList.remove("hidden");

    if (els.navUserName) els.navUserName.textContent = displayName;
    if (els.dropdownUserName) els.dropdownUserName.textContent = displayName;
    if (els.dropdownUserEmail) els.dropdownUserEmail.textContent = email;

    renderAvatar(els.navUserAvatar, els.navUserInitials, user.photoURL, displayName, email);
    renderAvatar(els.dropdownUserAvatar, els.dropdownUserInitials, user.photoURL, displayName, email);

    document.body.setAttribute("data-auth", "verified");
    if (els.authModal?.classList.contains("active")) {
      closeAuthModal(true);
    }
  } else {
    els.navAuthLoggedIn?.classList.add("hidden");
    els.navAuthLoggedOut?.classList.remove("hidden");
    els.navUserDropdown?.classList.remove("open");
    els.navUserTrigger?.setAttribute("aria-expanded", "false");
    document.body.setAttribute("data-auth", "guest");
    scheduleAuthGate();
  }
}

// 1. Primary Login: Google Sign-In
async function handleGoogleSignIn() {
  clearAuthFeedback();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  setButtonLoading(els.authGoogleBtn, true, "Signing in with Google...");
  setAllAuthButtonsDisabled(true);

  try {
    const result = await signInWithPopup(auth, provider);
    const user = result.user;

    if (!user.emailVerified) {
      // Defensive check: ensure Google account is verified
      isProcessingAuthAction = true;
      await signOut(auth);
      isProcessingAuthAction = false;
      showAuthFeedback("Please verify your email from your inbox before logging in.", "warning", false);
      return;
    }

    pendingVerificationCreds = null;
    const actionToResume = pendingProtectedAction;
    cancelAuthGate();
    closeAuthModal(true);
    notifyToast(`Welcome, ${user.displayName || user.email}!`);

    if (typeof actionToResume === "function") {
      actionToResume();
    }
  } catch (error) {
    console.error("Google Sign-In Error:", error);
    showAuthFeedback(getFriendlyAuthError(error), "error", false);
  } finally {
    setButtonLoading(els.authGoogleBtn, false);
    setAllAuthButtonsDisabled(false);
  }
}

// 2. Secondary Login / Signup: Email & Password with Strict Email Verification
async function handleEmailAuthSubmit(event) {
  event.preventDefault();
  clearAuthFeedback();

  const name = els.authNameInput?.value.trim() || "";
  const email = els.authEmailInput?.value.trim() || "";
  const password = els.authPasswordInput?.value || "";

  if (!email || !password) {
    showAuthFeedback("Please enter both your email and password.", "error", false);
    return;
  }

  if (authMode === "signup" && password.length < 6) {
    showAuthFeedback("Password must be at least 6 characters long.", "error", false);
    return;
  }

  const loadingText = authMode === "signup" ? "Creating account..." : "Signing in...";
  setButtonLoading(els.authSubmitBtn, true, loadingText);
  setAllAuthButtonsDisabled(true);
  isProcessingAuthAction = true;

  try {
    if (authMode === "signup") {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      if (name) {
        await updateProfile(user, { displayName: name });
      }

      // Send Firebase standard email verification
      await sendEmailVerification(user);

      // Keep credentials in memory briefly so Resend Verification Email works if clicked
      pendingVerificationCreds = { email, password };

      // Sign out immediately so unverified user cannot access protected state
      await signOut(auth);

      showAuthFeedback(
        `Verification email sent to ${email}. Please verify your email from your inbox before logging in.`,
        "success",
        true
      );
      els.authPasswordInput.value = "";
    } else {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      // Strict verification check
      if (user.emailVerified !== true) {
        pendingVerificationCreds = { email, password };
        await signOut(auth);
        showAuthFeedback(
          "Please verify your email from your inbox before logging in.",
          "warning",
          true
        );
        return;
      }

      pendingVerificationCreds = null;
      const actionToResume = pendingProtectedAction;
      els.authForm?.reset();
      cancelAuthGate();
      closeAuthModal(true);
      notifyToast(`Welcome back, ${user.displayName || user.email}!`);

      if (typeof actionToResume === "function") {
        actionToResume();
      }
    }
  } catch (error) {
    console.error("Email Auth Error:", error);
    showAuthFeedback(getFriendlyAuthError(error), "error", false);
  } finally {
    isProcessingAuthAction = false;
    setButtonLoading(els.authSubmitBtn, false);
    setAllAuthButtonsDisabled(false);
  }
}

// 3. Resend Verification Email
async function handleResendVerification() {
  const email = pendingVerificationCreds?.email || els.authEmailInput?.value.trim();
  const password = pendingVerificationCreds?.password || els.authPasswordInput?.value;

  if (!email || !password) {
    showAuthFeedback(
      "Please enter your email and password above, then click Resend Verification Email.",
      "info",
      true
    );
    return;
  }

  setButtonLoading(els.authResendBtn, true, "Sending...");
  setAllAuthButtonsDisabled(true);
  isProcessingAuthAction = true;

  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    if (user.emailVerified) {
      isProcessingAuthAction = false;
      pendingVerificationCreds = null;
      cancelAuthGate();
      updateAuthUI(user);
      closeAuthModal(true);
      notifyToast("Your email is already verified! You are now signed in.");
      return;
    }

    await sendEmailVerification(user);
    await signOut(auth);

    showAuthFeedback(
      `Verification email resent to ${email}. Please check your inbox (and spam folder).`,
      "success",
      true
    );
  } catch (error) {
    console.error("Resend Verification Error:", error);
    showAuthFeedback(getFriendlyAuthError(error), "error", true);
  } finally {
    isProcessingAuthAction = false;
    setButtonLoading(els.authResendBtn, false);
    setAllAuthButtonsDisabled(false);
  }
}

// 4. Forgot Password (Password Reset Email)
async function handleForgotPassword() {
  clearAuthFeedback();
  const email = els.authEmailInput?.value.trim() || "";

  if (!email) {
    showAuthFeedback("Please enter your email address above, then click Forgot password?.", "info", false);
    els.authEmailInput?.focus();
    return;
  }

  try {
    await sendPasswordResetEmail(auth, email);
    showAuthFeedback(
      `Password reset email sent to ${email}. Check your inbox (and spam folder) to set or reset your password.`,
      "success",
      false
    );
  } catch (error) {
    console.error("Password Reset Error:", error);
    showAuthFeedback(getFriendlyAuthError(error), "error", false);
  }
}

// Toggle Password Visibility
function togglePasswordVisibility() {
  if (!els.authPasswordInput || !els.authTogglePw) return;
  const isPassword = els.authPasswordInput.type === "password";
  els.authPasswordInput.type = isPassword ? "text" : "password";
  els.authTogglePw.setAttribute("aria-label", isPassword ? "Hide password" : "Show password");
  els.authTogglePw.setAttribute("title", isPassword ? "Hide password" : "Show password");
  els.authTogglePw.querySelector(".eye-open")?.classList.toggle("hidden", isPassword);
  els.authTogglePw.querySelector(".eye-closed")?.classList.toggle("hidden", !isPassword);
}

// 5. Logout
async function handleLogout() {
  try {
    await signOut(auth);
    pendingVerificationCreds = null;
    notifyToast("You have been logged out.");
  } catch (error) {
    console.error("Logout Error:", error);
    notifyToast("Failed to log out. Please try again.");
  }
}

// 5. Protected Resource Gate (Resume Download)
function setupProtectedResources() {
  const resumeLinks = document.querySelectorAll('a[href="assets/resume.html"]');
  resumeLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      if (!currentVerifiedUser) {
        event.preventDefault();
        pendingProtectedAction = () => {
          window.open(link.getAttribute("href"), "_blank", "noopener,noreferrer");
        };
        openAuthModal(
          "login",
          "Please sign in with a verified account to access or download the resume."
        );
      }
    });
  });
}

// Initialize Event Listeners & Auth Observer
function initAuth() {
  // Observe persistent auth state
  onAuthStateChanged(auth, async (user) => {
    if (isProcessingAuthAction) {
      return;
    }

    if (user && !user.emailVerified) {
      // Never allow an unverified session to stay active across refreshes
      await signOut(auth);
      updateAuthUI(null);
      return;
    }

    updateAuthUI(user);
  });

  // Navbar triggers
  els.navOpenAuthBtn?.addEventListener("click", () => openAuthModal("login"));

  els.navUserTrigger?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = els.navUserDropdown?.classList.toggle("open");
    els.navUserTrigger.setAttribute("aria-expanded", String(Boolean(isOpen)));
  });

  document.addEventListener("click", (e) => {
    if (
      els.navUserDropdown?.classList.contains("open") &&
      !els.navAuthLoggedIn?.contains(e.target)
    ) {
      els.navUserDropdown.classList.remove("open");
      els.navUserTrigger?.setAttribute("aria-expanded", "false");
    }
  });

  els.navLogoutBtn?.addEventListener("click", handleLogout);

  // Modal controls
  els.authModalClose?.addEventListener("click", closeAuthModal);
  els.authModal?.addEventListener("click", (e) => {
    if (e.target === els.authModal) closeAuthModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.authModal?.classList.contains("active")) {
      closeAuthModal();
    }
  });

  els.authTabLogin?.addEventListener("click", () => switchAuthMode("login"));
  els.authTabSignup?.addEventListener("click", () => switchAuthMode("signup"));

  // Auth actions
  els.authGoogleBtn?.addEventListener("click", handleGoogleSignIn);
  els.authForm?.addEventListener("submit", handleEmailAuthSubmit);
  els.authResendBtn?.addEventListener("click", handleResendVerification);
  els.authForgotBtn?.addEventListener("click", handleForgotPassword);
  els.authTogglePw?.addEventListener("click", togglePasswordVisibility);

  // Gate protected resume links
  setupProtectedResources();
}

document.addEventListener("DOMContentLoaded", initAuth);

// Expose helper globally if needed
window.openAuthModal = openAuthModal;
