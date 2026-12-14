import { subscribeAuthState } from "./auth-service.js";

const navAuthBtn = document.getElementById("header-auth-btn");
const navAuthLabel = document.getElementById("header-auth-label");

if (navAuthBtn && navAuthLabel) {
  subscribeAuthState((user) => {
    if (user) {
      navAuthBtn.href = "/dashboard";
      navAuthLabel.textContent = "Dashboard";
      navAuthBtn.classList.add("nav-auth-active");
    } else {
      navAuthBtn.href = "/login";
      navAuthLabel.textContent = "Sign In";
      navAuthBtn.classList.remove("nav-auth-active");
    }
  });
}
