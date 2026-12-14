import {
  subscribeAuthState,
  signInWithGoogle,
  requestEmailOtp,
  verifyEmailOtp
} from "./auth-service.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const loadingEl = document.getElementById("auth-loading");
const cardEl = document.getElementById("auth-card");
const alertEl = document.getElementById("auth-alert");
const stepEmailEl = document.getElementById("step-email");
const stepOtpEl = document.getElementById("step-otp");
const authHeadingEl = document.getElementById("auth-heading");
const authSubtitleEl = document.getElementById("auth-subtitle");

const googleBtn = document.getElementById("btn-google-signin");
const emailForm = document.getElementById("email-form");
const emailInput = document.getElementById("auth-email");
const emailContinueBtn = document.getElementById("btn-email-continue");

const otpForm = document.getElementById("otp-form");
const otpBoxes = Array.from(document.querySelectorAll(".otp-box"));
const otpTargetEmailEl = document.getElementById("otp-target-email");
const changeEmailBtn = document.getElementById("btn-change-email");
const verifyOtpBtn = document.getElementById("btn-verify-otp");
const resendOtpBtn = document.getElementById("btn-resend-otp");

let currentEmail = "";
let resendTimerId = null;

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

function clearAlert() {
  alertEl.textContent = "";
  alertEl.className = "auth-alert hidden";
}

function setButtonLoading(button, isLoading, loadingText, defaultHtml) {
  if (!button) return;
  button.disabled = isLoading;
  if (isLoading) {
    button.dataset.defaultHtml = button.innerHTML;
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${loadingText}</span>`;
  } else {
    button.innerHTML = defaultHtml || button.dataset.defaultHtml || button.innerHTML;
  }
}

function startResendCountdown(seconds = 60) {
  if (resendTimerId) clearInterval(resendTimerId);
  let remaining = Math.max(1, seconds);

  const render = () => {
    if (remaining > 0) {
      resendOtpBtn.disabled = true;
      resendOtpBtn.innerHTML = `Resend code in <span id="resend-countdown">${remaining}</span>s`;
    } else {
      clearInterval(resendTimerId);
      resendTimerId = null;
      resendOtpBtn.disabled = false;
      resendOtpBtn.textContent = "Resend OTP";
    }
  };

  render();
  resendTimerId = setInterval(() => {
    remaining -= 1;
    render();
  }, 1000);
}

function showOtpStep(email) {
  currentEmail = email;
  otpTargetEmailEl.textContent = email;
  authHeadingEl.textContent = "Verify Your Email";
  authSubtitleEl.textContent = "Enter the 6-digit code sent to your inbox.";
  stepEmailEl.classList.add("hidden");
  stepOtpEl.classList.remove("hidden");
  otpBoxes.forEach((box) => {
    box.value = "";
  });
  otpBoxes[0]?.focus();
}

function showEmailStep() {
  if (resendTimerId) {
    clearInterval(resendTimerId);
    resendTimerId = null;
  }
  clearAlert();
  authHeadingEl.textContent = "Welcome Back";
  authSubtitleEl.textContent = "Sign in with Google or a one-time 6-digit email verification code.";
  stepOtpEl.classList.add("hidden");
  stepEmailEl.classList.remove("hidden");
  emailInput.focus();
}

function getOtpValue() {
  return otpBoxes.map((box) => box.value.trim()).join("");
}

function setupOtpInputs() {
  otpBoxes.forEach((box, idx) => {
    box.addEventListener("input", (e) => {
      const digits = e.target.value.replace(/\D/g, "");
      if (digits.length > 1) {
        // Support autofill / paste into single box
        digits.slice(0, 6).split("").forEach((d, offset) => {
          if (otpBoxes[idx + offset]) {
            otpBoxes[idx + offset].value = d;
          }
        });
        const nextIdx = Math.min(5, idx + digits.length);
        otpBoxes[nextIdx]?.focus();
        return;
      }

      e.target.value = digits;
      if (digits && idx < otpBoxes.length - 1) {
        otpBoxes[idx + 1].focus();
      }
    });

    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && idx > 0) {
        otpBoxes[idx - 1].focus();
      }
    });

    box.addEventListener("paste", (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
      if (!pasted) return;
      pasted.split("").forEach((digit, i) => {
        if (otpBoxes[i]) otpBoxes[i].value = digit;
      });
      otpBoxes[Math.min(5, pasted.length - 1)]?.focus();
    });
  });
}

// Google Sign-In
googleBtn.addEventListener("click", async () => {
  clearAlert();
  const defaultHtml = googleBtn.innerHTML;
  setButtonLoading(googleBtn, true, "Connecting to Google...", defaultHtml);

  try {
    await signInWithGoogle();
    showAlert("Signed in successfully! Redirecting...", "success");
    window.location.replace("/dashboard");
  } catch (err) {
    showAlert(err.message || "Google sign-in failed.");
    setButtonLoading(googleBtn, false, "", defaultHtml);
  }
});

// Request Email OTP
emailForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();

  const email = emailInput.value.trim().toLowerCase();
  if (!EMAIL_REGEX.test(email) || email.length > 254) {
    showAlert("Please enter a valid email address.");
    emailInput.focus();
    return;
  }

  const defaultHtml = emailContinueBtn.innerHTML;
  setButtonLoading(emailContinueBtn, true, "Sending code...", defaultHtml);

  try {
    const res = await requestEmailOtp(email);
    showOtpStep(email);
    showAlert(res.message || "Verification code sent to your email.", "success");
    startResendCountdown(res.cooldownSeconds || 60);
  } catch (err) {
    showAlert(err.message || "Unable to send verification code.");
    if (err.retryAfterSeconds > 0) {
      showOtpStep(email);
      startResendCountdown(err.retryAfterSeconds);
    }
  } finally {
    setButtonLoading(emailContinueBtn, false, "", defaultHtml);
  }
});

// Verify 6-Digit OTP
otpForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();

  const otp = getOtpValue();
  if (!/^\d{6}$/.test(otp)) {
    showAlert("Please enter all 6 digits of your verification code.");
    otpBoxes.find((b) => !b.value)?.focus();
    return;
  }

  const defaultHtml = verifyOtpBtn.innerHTML;
  setButtonLoading(verifyOtpBtn, true, "Verifying...", defaultHtml);

  try {
    await verifyEmailOtp(currentEmail, otp);
    showAlert("Verified! Redirecting to your dashboard...", "success");
    window.location.replace("/dashboard");
  } catch (err) {
    showAlert(err.message || "Invalid or expired verification code.");
    setButtonLoading(verifyOtpBtn, false, "", defaultHtml);
  }
});

// Resend OTP
resendOtpBtn.addEventListener("click", async () => {
  if (!currentEmail || resendOtpBtn.disabled) return;
  clearAlert();
  resendOtpBtn.disabled = true;
  resendOtpBtn.textContent = "Sending...";

  try {
    const res = await requestEmailOtp(currentEmail);
    showAlert("A new 6-digit code has been sent. Previous codes are invalidated.", "success");
    otpBoxes.forEach((b) => (b.value = ""));
    otpBoxes[0]?.focus();
    startResendCountdown(res.cooldownSeconds || 60);
  } catch (err) {
    showAlert(err.message || "Unable to resend code.");
    startResendCountdown(err.retryAfterSeconds || 60);
  }
});

changeEmailBtn.addEventListener("click", showEmailStep);

// Initialize
initThemeToggle();
setupOtpInputs();

subscribeAuthState((user, meta) => {
  if (user) {
    window.location.replace("/dashboard");
    return;
  }
  loadingEl.classList.add("hidden");
  cardEl.classList.remove("hidden");
  if (meta?.unconfigured) {
    showAlert("Firebase is not yet configured in js/firebase-config.js.", "error");
  }
});
