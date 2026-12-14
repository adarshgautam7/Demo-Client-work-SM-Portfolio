import {
  subscribeAuthState,
  getUserProfile,
  updateUserProfile,
  signOutUser
} from "./auth-service.js";

const loadingEl = document.getElementById("dash-loading");
const contentEl = document.getElementById("dash-content");
const signOutBtn = document.getElementById("btn-sign-out");

const avatarEl = document.getElementById("dash-avatar");
const welcomeEl = document.getElementById("dash-welcome");
const emailEl = document.getElementById("dash-email");
const providerBadgeEl = document.getElementById("dash-provider-badge");
const roleBadgeEl = document.getElementById("dash-role-badge");
const verifiedBadgeEl = document.getElementById("dash-verified-badge");

const displayNameInput = document.getElementById("profile-display-name");
const profileCompletedInput = document.getElementById("profile-completed");
const profileForm = document.getElementById("profile-form");
const saveProfileBtn = document.getElementById("btn-save-profile");
const alertEl = document.getElementById("dash-alert");

const metaUidEl = document.getElementById("meta-uid");
const metaLastLoginEl = document.getElementById("meta-last-login");
const metaCreatedAtEl = document.getElementById("meta-created-at");

let activeUser = null;

function initThemeToggle() {
  const toggleBtn = document.getElementById("theme-toggle");
  const savedTheme = localStorage.getItem("smriti_theme") || "light";
  document.body.setAttribute("data-theme", savedTheme);

  toggleBtn?.addEventListener("click", () => {
    const current = document.body.getAttribute("data-theme");
    const next = current === "light" ? "blueprint" : "light";
    document.body.setAttribute("data-theme", next);
    localStorage.setItem("smriti_theme", next);
  });
}

function showAlert(message, type = "error") {
  alertEl.textContent = message;
  alertEl.className = `auth-alert auth-alert-${type}`;
  alertEl.classList.remove("hidden");
}

function formatTimestamp(ts) {
  if (!ts) return "Just now";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return "Just now";
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function renderAvatar(displayName, photoURL) {
  if (photoURL) {
    const img = document.createElement("img");
    img.src = photoURL;
    img.alt = displayName || "User avatar";
    img.referrerPolicy = "no-referrer";
    avatarEl.innerHTML = "";
    avatarEl.appendChild(img);
    return;
  }
  const initial = (displayName || "U").trim().charAt(0).toUpperCase();
  avatarEl.textContent = initial;
}

async function loadDashboard(user) {
  activeUser = user;
  let profile = null;
  try {
    profile = await getUserProfile(user.uid);
  } catch {
    profile = null;
  }

  const displayName = profile?.displayName || user.displayName || (user.email ? user.email.split("@")[0] : "Member");
  const email = profile?.email || user.email || "Verified Account";
  const provider = profile?.provider === "google" ? "Google" : profile?.provider === "email_otp" ? "Email OTP" : "Firebase Auth";
  const role = profile?.role || "user";
  const verified = profile?.emailVerified ?? user.emailVerified;

  welcomeEl.textContent = `Welcome, ${displayName}`;
  emailEl.textContent = email;
  renderAvatar(displayName, profile?.photoURL || user.photoURL);

  providerBadgeEl.textContent = `Provider: ${provider}`;
  roleBadgeEl.textContent = `Role: ${role}`;
  verifiedBadgeEl.textContent = verified ? "Email Verified" : "Unverified";

  displayNameInput.value = displayName;
  profileCompletedInput.checked = Boolean(profile?.profileCompleted);

  metaUidEl.textContent = user.uid;
  metaLastLoginEl.textContent = formatTimestamp(profile?.lastLoginAt);
  metaCreatedAtEl.textContent = formatTimestamp(profile?.createdAt);

  loadingEl.classList.add("hidden");
  contentEl.classList.remove("hidden");
  signOutBtn.classList.remove("hidden");
}

profileForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeUser) return;
  alertEl.classList.add("hidden");

  const nextName = displayNameInput.value.trim();
  if (!nextName || nextName.length > 100) {
    showAlert("Display name must be between 1 and 100 characters.");
    return;
  }

  const defaultHtml = saveProfileBtn.innerHTML;
  saveProfileBtn.disabled = true;
  saveProfileBtn.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span><span>Saving...</span>';

  try {
    await updateUserProfile(activeUser.uid, {
      displayName: nextName,
      profileCompleted: profileCompletedInput.checked
    });
    welcomeEl.textContent = `Welcome, ${nextName}`;
    renderAvatar(nextName, activeUser.photoURL);
    showAlert("Profile updated successfully.", "success");
  } catch (err) {
    showAlert(err.message || "Failed to update profile.");
  } finally {
    saveProfileBtn.disabled = false;
    saveProfileBtn.innerHTML = defaultHtml;
  }
});

signOutBtn.addEventListener("click", async () => {
  signOutBtn.disabled = true;
  await signOutUser();
  window.location.replace("/login");
});

initThemeToggle();

// Strict route guard: redirect unauthenticated users immediately
subscribeAuthState((user) => {
  if (!user) {
    window.location.replace("/login");
    return;
  }
  loadDashboard(user);
});
