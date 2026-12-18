/**
 * Firebase Configuration & Initialization
 * Uses Firebase Modular SDK (v11.4.0) via official Google CDN.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyCWLJvMb7MzJv5fo-TP5mz9EUbjVwWTbn4",
  authDomain: "smriti-protfolio-db.firebaseapp.com",
  projectId: "smriti-protfolio-db",
  storageBucket: "smriti-protfolio-db.firebasestorage.app",
  messagingSenderId: "926878334897",
  appId: "1:926878334897:web:d91b6bca0c5a3650e6c790"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

export { app, auth };
