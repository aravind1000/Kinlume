import { cancelThemeTransition, pendingTheme, transitionTheme } from "./theme-transition";

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "nexus-theme";
export const THEME_COLORS: Record<Theme, string> = { light: "#f3f2ef", dark: "#141719" };
const SYSTEM_THEME_QUERY = "(prefers-color-scheme: dark)";

// Keep this literal bootstrap independent of bundler function serialization. It
// runs with the root layout's nonce before paint, including when storage is denied.
export const THEME_BOOTSTRAP_SCRIPT = `(function(){
  var saved=null;
  try{saved=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});}catch(_){}
  var theme=saved==='light'||saved==='dark'?saved:null;
  if(!theme){
    theme='light';
    try{if(window.matchMedia(${JSON.stringify(SYSTEM_THEME_QUERY)}).matches)theme='dark';}catch(_){}
  }
  document.documentElement.dataset.theme=theme;
  var meta=document.querySelector('meta[name="theme-color"]');
  if(!meta){meta=document.createElement('meta');meta.name='theme-color';}
  meta.content=${JSON.stringify(THEME_COLORS)}[theme];
  if(!meta.parentNode)document.head.appendChild(meta);
})();`;

// A selection still belongs to this tab when the browser refuses to persist it.
let tabPreference: Theme | null = null;

function validTheme(value: unknown): Theme | null {
  return value === "light" || value === "dark" ? value : null;
}

function savedTheme(): Theme | null {
  try { return validTheme(window.localStorage.getItem(THEME_STORAGE_KEY)); }
  catch { return null; }
}

function systemThemeQuery(): MediaQueryList | null {
  try { return window.matchMedia(SYSTEM_THEME_QUERY); }
  catch { return null; }
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  // This node belongs to the theme runtime, not React's hoisted metadata. A
  // React-owned meta mutated before hydration is matched by its old content
  // and duplicated during hydration, even with suppressHydrationWarning.
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
  }
  meta.content = THEME_COLORS[theme];
  if (!meta.parentNode) document.head.appendChild(meta);
}

function changeTheme(theme: Theme, animate = false) {
  // Automatic synchronization should not interrupt a user-selected reveal when
  // it already targets the same theme (for example an OS change mid-animation).
  if (pendingTheme() === theme) return;
  if (pendingTheme() === null && currentTheme() === theme) {
    applyTheme(theme);
    return;
  }
  transitionTheme(theme, () => applyTheme(theme), animate);
}

/** Persist immediately; user controls can opt into the finite visual reveal. */
export function setTheme(theme: Theme, { animate = false }: { animate?: boolean } = {}): boolean {
  tabPreference = theme;
  changeTheme(theme, animate);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    return true;
  } catch { return false; }
}

export function toggleTheme() {
  setTheme((pendingTheme() ?? currentTheme()) === "dark" ? "light" : "dark", { animate: true });
}

/** Mount once in the root layout; cleanup supports React's development remount. */
export function synchronizeTheme(): () => void {
  const media = systemThemeQuery();
  const systemTheme = (): Theme => media?.matches ? "dark" : "light";
  const onSystemChange = () => changeTheme(tabPreference ?? savedTheme() ?? systemTheme());
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    try { if (event.storageArea !== window.localStorage) return; }
    catch { return; }
    tabPreference = validTheme(event.newValue);
    changeTheme(tabPreference ?? systemTheme());
  };

  onSystemChange();
  media?.addEventListener("change", onSystemChange);
  window.addEventListener("storage", onStorage);
  return () => {
    cancelThemeTransition();
    media?.removeEventListener("change", onSystemChange);
    window.removeEventListener("storage", onStorage);
  };
}
