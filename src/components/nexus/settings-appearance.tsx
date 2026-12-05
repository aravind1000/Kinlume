"use client";

import { useState, useSyncExternalStore } from "react";
import { currentTheme, setTheme } from "@/lib/ui/theme";
import styles from "./settings-experience.module.css";

function subscribeTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}
export function SettingsAppearance() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light");
  const [notice, setNotice] = useState("");
  return <div className={styles.row}>
    <div><label htmlFor="settings-color-theme">Color theme</label><p>Applies immediately on this device, not to your account.</p>{notice ? <small role="status">{notice}</small> : null}</div>
    <select id="settings-color-theme" value={theme} onChange={(event) => {
      const saved = setTheme(event.target.value === "dark" ? "dark" : "light", { animate: true });
      setNotice(saved ? "Theme saved on this device." : "Theme applied in this tab. Browser storage is unavailable.");
    }}><option value="light">Light</option><option value="dark">Dark</option></select>
  </div>;
}
