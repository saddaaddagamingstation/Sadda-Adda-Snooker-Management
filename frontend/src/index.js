import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import App from "@/App";

const root = ReactDOM.createRoot(document.getElementById("root"));

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/service-worker.js", {
        scope: "/",
        updateViaCache: "none",
      })
      .then((registration) => {
        return registration.update().catch((error) => {
          console.warn(
            "Cue Ops service worker update check failed",
            error
          );
        });
      })
      .catch((error) => {
        console.warn(
          "Cue Ops service worker registration failed",
          error
        );
      });
  });
}

root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);