"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Bell, Check, Compass, CreditCard, Eye, LockKeyhole, MessageCircle, Settings2, ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { AccountSecurity } from "./account-security";
import { NotificationPreferencesPanel } from "./notification-preferences-panel";
import { Avatar, LoadingState } from "./ui";
import { NEXION_PROFILE_CHANGED_EVENT } from "./profile-events";
import { SettingsAppearance } from "./settings-appearance";
import { SettingsPlanPanel } from "./settings-plan-panel";
import { BlockedAccounts } from "./blocked-accounts";
import { MessageSoundPreference } from "./message-alerts";
import { ResourceDialog } from "./resource-dialog";
import { effectiveLocation, parseSettings, settingsDraft, settingsPatch, settingsPatchConfirmed, type SettingsDraft, type SettingsUser, type SettingsVisibility } from "./settings-data";
import styles from "./settings-experience.module.css";

const sections = [
  { id: "discovery", label: "Discovery", icon: Compass },
  { id: "privacy", label: "Privacy", icon: LockKeyhole },
  { id: "communication", label: "Communication", icon: MessageCircle },
  { id: "notifications", label: "Email", icon: Bell },
  { id: "plan", label: "Plan", icon: CreditCard },
  { id: "account", label: "Account", icon: Settings2 },
] as const;
const visibilityOptions = <><option value="PRIVATE">Private</option><option value="MATCHING_ONLY">Matching only</option><option value="CONNECTIONS_ONLY">Connections only</option><option value="PUBLIC">Public</option></>;

function SelectRow({ label, description, value, onChange, children, disabled }: { label: string; description: string; value: string; onChange: (value: string) => void; children: ReactNode; disabled: boolean }) {
  const id = `settings-${label.toLowerCase().replaceAll(" ", "-")}`;
  return <div className={styles.row}><div><label htmlFor={id}>{label}</label><p id={`${id}-help`}>{description}</p></div><select id={id} value={value} disabled={disabled} aria-describedby={`${id}-help`} onChange={(event) => onChange(event.target.value)}>{children}</select></div>;
}
function ToggleRow({ label, description, checked, onChange, disabled }: { label: string; description: string; checked: boolean; onChange: (value: boolean) => void; disabled: boolean }) {
  const id = `settings-${label.toLowerCase().replaceAll(" ", "-")}`;
  return <div className={styles.row}><div><label htmlFor={id}>{label}</label><p id={`${id}-help`}>{description}</p></div><input className={styles.toggle} id={id} type="checkbox" checked={checked} disabled={disabled} aria-describedby={`${id}-help`} onChange={(event) => onChange(event.target.checked)} /></div>;
}
function Section({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return <section className={styles.section} id={id} aria-labelledby={`${id}-heading`}><header><h2 id={`${id}-heading`}>{title}</h2><p>{description}</p></header>{children}</section>;
}

export function SettingsExperience() {
  const params = useSearchParams();
  const router = useRouter();
  const activeTab = sections.find((section) => section.id === params.get("tab"))?.id ?? "discovery";
  const [user, setUser] = useState<SettingsUser | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [verificationNeeded, setVerificationNeeded] = useState(false);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [emailDirty, setEmailDirty] = useState(false);
  const [leaveDestination, setLeaveDestination] = useState<string | null>(null);
  const [emailVisited, setEmailVisited] = useState(activeTab === "notifications");
  // Preserve email drafts across section navigation, but never retain password fields.
  if (activeTab === "notifications" && !emailVisited) setEmailVisited(true);
  const mutation = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const busy = saving || securityBusy || emailBusy || blockBusy;
  const dirty = Boolean(user && draft && Object.keys(settingsPatch(user, draft)).length);
  const setSecurityBusyStable = useCallback((value: boolean) => setSecurityBusy(value), []);
  const setEmailBusyStable = useCallback((value: boolean) => setEmailBusy(value), []);
  const setEmailDirtyStable = useCallback((value: boolean) => setEmailDirty(value), []);
  const setBlockBusyStable = useCallback((value: boolean) => setBlockBusy(value), []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; mutation.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    apiRequest<unknown>("/api/me", { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      const parsed = parseSettings(payload);
      if (!parsed) throw new Error("Unexpected settings response");
      setUser(parsed); setDraft(settingsDraft(parsed)); setError("");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setUser(null); setDraft(null);
        setError(cause instanceof NexusApiError ? cause.message : "Your saved settings could not be verified. No defaults have been applied.");
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);
  useEffect(() => {
    if (!dirty && !emailDirty && !busy) return;
    const guard = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const destination = new URL(anchor.href, window.location.href);
      if (!['http:', 'https:'].includes(destination.protocol)) return;
      if (!busy && destination.origin === window.location.origin && destination.pathname === "/settings") return;
      // Let link click handlers close an open navigation menu. Next Link honors
      // defaultPrevented, so navigation still waits for explicit confirmation.
      event.preventDefault();
      if (busy) { setNotice("Please wait for the current settings action to finish."); return; }
      setLeaveDestination(destination.origin === window.location.origin ? `${destination.pathname}${destination.search}${destination.hash}` : destination.href);
    };
    document.addEventListener("click", guard, true);
    return () => document.removeEventListener("click", guard, true);
  }, [busy, dirty, emailDirty]);

  function update<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) {
    if (busy || mutation.current) return;
    setDraft((current) => current ? { ...current, [key]: value } : null); setNotice("");
  }
  function preference<K extends keyof SettingsDraft["preferences"]>(key: K, value: SettingsDraft["preferences"][K]) {
    if (!draft) return;
    update("preferences", { ...draft.preferences, [key]: value });
  }
  async function save() {
    if (!user || !draft || !dirty || busy || verificationNeeded || mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller; setSaving(true); setError(""); setNotice("");
    try {
      const patch = settingsPatch(user, draft);
      const payload = await apiRequest<unknown>("/api/me", { method: "PATCH", signal: controller.signal, body: JSON.stringify(patch) });
      if (!mounted.current || controller.signal.aborted) return;
      const saved = parseSettings(payload);
      if (!saved || saved.id !== user.id || !settingsPatchConfirmed(saved, patch)) {
        setVerificationNeeded(true);
        throw new Error("The saved settings could not be verified. Reload saved settings before making further changes. Reloading replaces your local draft.");
      }
      setUser(saved); setDraft(settingsDraft(saved)); setNotice("Settings saved.");
      window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT));
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted) return;
      if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) { setUser(null); setDraft(null); }
      if (cause instanceof NexusApiError && [0, 504].includes(cause.status)) setVerificationNeeded(true);
      setError(cause instanceof Error ? cause.message : "Settings could not be saved. Your changes are still here.");
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (mounted.current) setSaving(false);
    }
  }
  const header = <header className={styles.pageHeader}><div><h1>Settings &amp; privacy.</h1><p>A little control. A network that works for you.</p></div><Link className={styles.textLink} href="/profile"><Eye size={15} /> View profile</Link></header>;
  if (loading) return <div className={styles.page}>{header}<div className={styles.section}><LoadingState label="Loading your settings…" /></div></div>;
  if (!user || !draft) return <div className={styles.page}>{header}<div className={styles.empty}><ShieldCheck size={25} /><h2>Your settings are unavailable.</h2><p role="alert">{error}</p><button className={styles.primary} onClick={() => { setLoading(true); setError(""); setRefresh((value) => value + 1); }}>Retry loading settings</button></div></div>;
  const accountSettingsTab = ["discovery", "privacy", "communication"].includes(activeTab);
  const preferences = draft.preferences;
  return <div className={`${styles.page} settings-page`}>
    {header}
    <nav className={styles.navigation} aria-label="Settings sections" data-horizontal-scroll>{sections.map(({ id, label, icon: Icon }) => <Link key={id} href={`/settings?tab=${id}#${id}`} scroll={false} aria-current={id === activeTab ? "page" : undefined} aria-disabled={busy || undefined} onClick={(event) => { if (busy) event.preventDefault(); }}><Icon size={15} /><span>{label}</span></Link>)}</nav>
    {error ? <div className={styles.error} role="alert">{error}{verificationNeeded ? <button className={styles.textButton} disabled={busy} onClick={() => { setLoading(true); setVerificationNeeded(false); setNotice(""); setRefresh((value) => value + 1); }}>Reload saved settings</button> : null}</div> : null}
    {notice ? <div className={styles.notice} role="status"><Check size={15} />{notice}</div> : null}
    {dirty && !accountSettingsTab ? <div className={styles.pending}><span>Your discovery, privacy, or communication changes are not saved yet.</span><button className={styles.textButton} disabled={busy || verificationNeeded} onClick={() => void save()}>Save changes</button><button className={styles.textButton} disabled={busy || verificationNeeded} onClick={() => { setDraft(settingsDraft(user)); setNotice(""); setError(""); }}>Discard changes</button></div> : null}
    <div className={styles.content}>
      {activeTab === "discovery" ? <Section id="discovery" title="Discovery preferences" description="Decide when your profile can be considered for new introductions.">
        <ToggleRow label="Appear in discovery" description="Allow recommendations when your discovery mode is visible and your privacy and request settings permit it." checked={draft.discoverable} disabled={busy} onChange={(value) => update("discoverable", value)} />
        <SelectRow label="Discovery mode" description="Hidden limits your profile to existing connections. Opted out hides your profile even from connections; existing chats remain available." value={draft.discoveryMode} disabled={busy} onChange={(value) => update("discoveryMode", value as SettingsDraft["discoveryMode"])}><option value="VISIBLE">Visible</option><option value="HIDDEN">Hidden</option><option value="OPTED_OUT">Opted out</option></SelectRow>
        <div className={styles.note}><Compass size={17} /><p>{!draft.discoverable || draft.discoveryMode !== "VISIBLE" ? "You are not eligible to appear in discovery with these settings." : preferences.messagingPermission !== "REQUESTS" ? "New introductions are paused because connection requests are restricted." : preferences.defaultProfileVisibility === "PRIVATE" ? "Your private profile setting prevents new discovery recommendations." : "Your settings allow discovery. Matches still depend on mutual goals, safety checks, and compatibility."} Changes take effect after saving.</p></div>
        <Link className={styles.sectionLink} href="/profile/edit#focus">Improve your matching context <ArrowRight size={14} /></Link>
      </Section> : null}
      {activeTab === "privacy" ? <Section id="privacy" title="Visibility & privacy" description="Matching-only context can help recommendations without being shown to other members.">
        <SelectRow label="Default profile visibility" description="Applies to profile fields without an individual override. Existing field-specific privacy rules stay unchanged." value={preferences.defaultProfileVisibility} disabled={busy} onChange={(value) => preference("defaultProfileVisibility", value as SettingsVisibility)}>{visibilityOptions}</SelectRow>
        <SelectRow label="Location visibility" description="Shows the most restrictive of your location rules. Changing this updates both rules; only coarse location can be shown." value={effectiveLocation(user, draft)} disabled={busy} onChange={(value) => update("locationOverride", value as SettingsVisibility)}>{visibilityOptions}</SelectRow>
        <div className={styles.subheading}><h3>New profile entries</h3><p>Defaults for future entries. Change existing entries in your profile editor.</p></div>
        {([['defaultGoalVisibility', 'New goal visibility'], ['defaultNeedVisibility', 'New need visibility'], ['defaultOfferVisibility', 'New offer visibility']] as const).map(([key, label]) => <SelectRow key={key} label={label} description={key === "defaultGoalVisibility" ? "Your ambitions and objectives." : key === "defaultNeedVisibility" ? "The skills, advice, and support you need." : "The help and expertise you can offer."} value={preferences[key]} disabled={busy} onChange={(value) => preference(key, value as SettingsVisibility)}>{visibilityOptions}</SelectRow>)}
        <Link className={styles.sectionLink} href="/profile/edit#privacy"><LockKeyhole size={14} /> Manage individual profile fields <ArrowRight size={14} /></Link>
      </Section> : null}
      {activeTab === "communication" ? <Section id="communication" title="Connections & communication" description="Set boundaries for introductions and your online status.">
        <SelectRow label="Connection requests" description="Controls new connection requests. Existing connections and conversations remain available in every mode." value={preferences.messagingPermission} disabled={busy} onChange={(value) => preference("messagingPermission", value as SettingsDraft["preferences"]["messagingPermission"])}><option value="REQUESTS">Allow new requests</option><option value="CONNECTIONS">Existing connections only</option><option value="NOBODY">No new requests</option></SelectRow>
        <SelectRow label="Online status visibility" description="Everyone applies only while you have a public, discoverable profile. Blocked and ineligible members cannot see your status." value={preferences.presenceVisibility} disabled={busy} onChange={(value) => preference("presenceVisibility", value as SettingsDraft["preferences"]["presenceVisibility"])}><option value="NOBODY">Nobody</option><option value="CONNECTIONS">Connections only</option><option value="EVERYONE">Everyone eligible</option></SelectRow>
        <ToggleRow label="Anonymous introductions" description="Allow context-first introductions. Your identity is revealed only after both people agree." checked={preferences.anonymousIntroductions} disabled={busy} onChange={(value) => preference("anonymousIntroductions", value)} />
        <ToggleRow label="Read receipts" description="Let connections see when you read their messages. Both people must enable this to see read receipts. Sent and delivered indicators remain available; anonymous chats hide receipts until identity is mutually revealed." checked={preferences.readReceipts} disabled={busy} onChange={(value) => preference("readReceipts", value)} />
        <MessageSoundPreference userId={user.id} />
        <div className={styles.note}><ShieldCheck size={17} /><p>You can block or report someone from their profile or conversation. These settings never override your blocks.</p></div>
        <Link className={styles.sectionLink} href="/connections">Manage your connections <ArrowRight size={14} /></Link>
      </Section> : null}
      {emailVisited ? <div hidden={activeTab !== "notifications"}><NotificationPreferencesPanel onBusyChange={setEmailBusyStable} onDirtyChange={setEmailDirtyStable} /></div> : null}
      {activeTab === "privacy" ? <BlockedAccounts disabled={saving || securityBusy || emailBusy} onBusyChange={setBlockBusyStable} /> : null}
      {activeTab === "plan" ? <SettingsPlanPanel /> : null}
      {activeTab === "account" ? <div className={styles.account}>
        <Section id="account" title="Account preferences" description="Your identity, appearance, and account security in one place.">
          <div className={styles.identity}><Avatar name={`${user.profile.firstName} ${user.profile.lastName}`} initials={`${user.profile.firstName[0] ?? ""}${user.profile.lastName[0] ?? ""}`} src={user.profile.avatarUrl ?? undefined} size="md" /><div><strong>{user.profile.firstName} {user.profile.lastName}</strong><p>{user.email}</p><small>{user.emailVerifiedAt ? "Verified email" : "Email not verified"} · {user.role.toLowerCase()}</small></div><Link className={styles.textLink} href="/profile/edit">Edit profile <ArrowRight size={14} /></Link></div>
          <SettingsAppearance />
        </Section>
        <AccountSecurity onBusyChange={setSecurityBusyStable} />
      </div> : null}
      {accountSettingsTab ? <footer className={styles.saveBar}><span>{saving ? "Saving your preferences…" : verificationNeeded ? "Reload to verify your saved settings." : dirty ? "You have unsaved changes." : "Your saved preferences are up to date."}</span><div><button type="button" className={styles.secondary} disabled={!dirty || busy || verificationNeeded} onClick={() => { setDraft(settingsDraft(user)); setNotice(""); setError(""); }}>Discard changes</button><button type="button" className={styles.primary} disabled={!dirty || busy || verificationNeeded} onClick={() => void save()}>{saving ? "Saving…" : "Save changes"}</button></div></footer> : null}
    </div>
    <p className={styles.footer}><ShieldCheck size={14} /> Your privacy settings apply to recommendations and AI-assisted discovery too.</p>
    {leaveDestination ? <ResourceDialog title="Leave without saving?" description="Your unsaved settings and email preferences will be lost. Stay here to save them first." onClose={() => setLeaveDestination(null)}><div className={styles.leaveActions}><button className={styles.secondary} onClick={() => setLeaveDestination(null)}>Keep editing</button><button className={styles.primary} onClick={() => {
      const destination = leaveDestination;
      setLeaveDestination(null);
      if (destination.startsWith("/")) router.push(destination);
      else window.location.assign(destination);
    }}>Discard and leave</button></div></ResourceDialog> : null}
  </div>;
}
