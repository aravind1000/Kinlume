"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Bell, BookOpen, ChevronDown, CircleHelp, CreditCard, ExternalLink, LockKeyhole, Search, ShieldCheck, UserRound, X } from "lucide-react";
import styles from "./help-experience.module.css";

const categories = [
  { id: "all", label: "All topics" },
  { id: "privacy", label: "Account & privacy" },
  { id: "connections", label: "Connections & messages" },
  { id: "plans", label: "Plans & referrals" },
  { id: "discovery", label: "Discovery & AI" },
] as const;
type Category = (typeof categories)[number]["id"];
type HelpAnswer = {
  id: string;
  category: Exclude<Category, "all">;
  question: string;
  answer: string;
  keywords: string;
  href: string;
  action: string;
};

export const helpAnswers: readonly HelpAnswer[] = [
  { id: "profile-privacy", category: "privacy", question: "Who can see my profile and matching information?", answer: "Choose public, connections-only, matching-only, or private visibility in Settings. Matching-only fields may inform recommendations without being shown to another member. Individual field rules remain in place when you change a default; review existing fields in Edit profile too.", keywords: "visibility goals needs offers skills personal data private hidden", href: "/settings?tab=privacy", action: "Review privacy settings" },
  { id: "pause-discovery", category: "privacy", question: "How do I pause new introductions?", answer: "Turn off Appear in discovery or change your discovery mode in Settings. In Communication, you can also restrict new connection requests. Existing connections and conversations remain available. Save your changes for them to take effect.", keywords: "hide opt out pause discoverable requests stop", href: "/settings?tab=discovery", action: "Manage discovery" },
  { id: "location-and-presence", category: "privacy", question: "Can I hide my location or online status?", answer: "Location visibility is controlled in Privacy; only coarse location is shown. Online status has its own control in Communication. Choosing Nobody hides your presence, while Connections only limits it to eligible connections.", keywords: "city coordinates geography offline online presence", href: "/settings?tab=communication", action: "Manage communication" },
  { id: "account-data", category: "privacy", question: "How do I download my data or delete my account?", answer: "Open Account in Settings and confirm your current password. Download account data creates a JSON export. Account deletion has a separate confirmation and cannot be undone. Read the deletion and retention notices before confirming.", keywords: "export download json personal data remove delete account retention", href: "/settings?tab=account", action: "Open account controls" },
  { id: "account-password", category: "privacy", question: "How do I change my password?", answer: "Use Account in Settings to enter your current password and confirm a new one. A successful password change signs you out on all devices. If you cannot sign in, use the password-reset option on the login page.", keywords: "security login reset credentials sessions sign out", href: "/settings?tab=account", action: "Change account password" },
  { id: "email-preferences", category: "privacy", question: "How do I choose which emails I receive?", answer: "Open Email in Settings to review notification categories and delivery preferences. Save any changes before leaving. The Notifications page lets you review in-app activity separately.", keywords: "notifications unsubscribe digest quiet hours timezone email alerts", href: "/settings?tab=notifications", action: "Choose email preferences" },
  { id: "connection-requests", category: "connections", question: "What happens after I send a connection request?", answer: "A request gives the other person context for why you want to meet. They can accept or decline; sending a request does not open unrestricted messaging. Connections is where you review requests and find accepted introductions.", keywords: "accept decline incoming sent pending reason invite people", href: "/connections", action: "Open connections" },
  { id: "anonymous-introductions", category: "connections", question: "When is my identity revealed in an anonymous introduction?", answer: "Anonymous introductions begin with shared context instead of your full profile. Identity is revealed only after both people agree. Use the conversation controls to request a reveal, end the conversation, block, or report.", keywords: "anonymous identity reveal mutual consent request hidden", href: "/messages", action: "Open messages" },
  { id: "manage-messages", category: "connections", question: "How do I organize or remove a conversation?", answer: "In Messages, use the conversation controls to star, archive, mute, or delete a chat from your inbox. Removing a chat is not the same as blocking someone, and does not delete their copy. Search and inbox filters help you find conversations again.", keywords: "chat messaging inbox delete clear history archive starred focused other mute search", href: "/messages", action: "Manage conversations" },
  { id: "report-and-block", category: "connections", question: "How do I report or block someone?", answer: "Use Report on the relevant person, message, or Circle discussion so the correct context is attached. Blocking and reporting are separate actions: reporting asks for review, while blocking restricts contact. For immediate danger, contact local emergency services; this is not an emergency response channel.", keywords: "safety harassment spam fraud abuse scam block unsafe moderation", href: "/connections", action: "Find a connection" },
  { id: "plan-usage", category: "plans", question: "Where can I see plan limits and remaining usage?", answer: "Plans & billing shows your current plan, usage windows, reset dates, and any earned referral allowances. Compare plans before choosing an upgrade. Availability and prices come from the configured billing provider.", keywords: "free pro elite allowance quota discoveries ai compiler limit subscription upgrade payment", href: "/billing?tab=usage", action: "View plan usage" },
  { id: "cancel-subscription", category: "plans", question: "How do I manage or cancel a subscription?", answer: "Open Subscription in Plans & billing. The available controls depend on your billing provider and subscription state. Review the confirmation and access end date before cancelling renewal. A demo activation does not charge money or create a real payment.", keywords: "cancel renewal billing checkout invoice payment card portal subscription demo mock", href: "/billing?tab=subscription", action: "Manage subscription" },
  { id: "referral-rewards", category: "plans", question: "Where can I find my referral link and rewards?", answer: "Referrals shows your personal invite link, recorded referral progress, and earned rewards. Sharing a link is not the same as a completed referral. Check recorded milestones and your current plan usage instead of assuming a reward has been granted.", keywords: "referral invite friends reward bonus sharing code link registered onboarded", href: "/referrals", action: "Open referrals" },
  { id: "better-matches", category: "discovery", question: "How can I get more relevant recommendations?", answer: "Keep your current goals, what you are building, and the help you can give or need up to date. Review each recommendation’s explanation, use discovery filters, and give feedback on accepted connections. Privacy, availability, safety, and plan limits also affect what appears.", keywords: "matches matching compatibility score ranking profile skills interests feedback recommend", href: "/profile/edit", action: "Update your profile" },
  { id: "agent-boundaries", category: "discovery", question: "What can the Kinlume Agent use or do?", answer: "The Agent searches authorized people, opportunities, and community records and can help draft introductions. It does not give you permission to see private information. Review sources and drafts before relying on them; AI output can be incomplete or incorrect.", keywords: "ai assistant source privacy hallucination fabricate introduction compiler team permissions", href: "/agent", action: "Open Kinlume Agent" },
];

const quickControls = [
  { title: "Privacy settings", text: "Profile visibility and location", href: "/settings?tab=privacy", icon: LockKeyhole },
  { title: "Account & data", text: "Password, export, or deletion", href: "/settings?tab=account", icon: UserRound },
  { title: "Email preferences", text: "Choose the updates you receive", href: "/settings?tab=notifications", icon: Bell },
  { title: "Plans & billing", text: "Usage and subscription controls", href: "/billing", icon: CreditCard },
] as const;

export function HelpExperience() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const [anchor, setAnchor] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const frame = useRef<number | null>(null);
  const normalized = query.trim().toLocaleLowerCase("en-US");
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const answers = helpAnswers.filter((item) => (category === "all" || item.category === category)
    && tokens.every((token) => `${item.question} ${item.answer} ${item.keywords}`.toLocaleLowerCase("en-US").includes(token)));

  const revealAnswer = useCallback((id: string) => {
      if (!helpAnswers.some((item) => item.id === id)) return;
      setQuery(""); setCategory("all"); setAnchor(id);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const target = document.getElementById(id);
        if (target instanceof HTMLDetailsElement) target.open = true;
        target?.scrollIntoView?.({ block: "start", behavior: "instant" });
        frame.current = null;
      });
  }, []);

  useEffect(() => {
    const reveal = () => revealAnswer(window.location.hash.slice(1));
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => { window.removeEventListener("hashchange", reveal); if (frame.current !== null) cancelAnimationFrame(frame.current); };
  }, [revealAnswer]);

  function reset() { setQuery(""); setCategory("all"); setAnchor(""); search.current?.focus(); }

  return <div className={styles.page}>
    <header className={styles.header}>
      <div><h1>Help &amp; privacy.</h1><p>Clear answers. The right controls, one step away.</p></div>
      <Link className={styles.headerLink} href="/settings?tab=privacy"><ShieldCheck size={16} aria-hidden="true" /> Privacy settings</Link>
    </header>
    <section className={styles.controls} aria-labelledby="help-controls-heading">
      <h2 id="help-controls-heading">Your controls</h2>
      <div className={styles.controlGrid}>{quickControls.map(({ title, text, href, icon: Icon }) => <Link href={href} className={styles.control} key={title}><span className={styles.controlIcon}><Icon size={18} aria-hidden="true" /></span><span><strong>{title}</strong><small>{text}</small></span><ArrowRight size={15} aria-hidden="true" /></Link>)}</div>
    </section>
    <section className={styles.answers} aria-labelledby="help-answers-heading">
      <div className={styles.answerHeader}><h2 id="help-answers-heading">Find an answer</h2><span>Product guidance</span></div>
      <div className={styles.searchBox}><Search size={18} aria-hidden="true" /><input ref={search} aria-label="Search help" type="search" value={query} maxLength={200} placeholder="Try privacy, requests, or billing" onChange={(event) => { setQuery(event.target.value); setAnchor(""); }} />{query ? <button aria-label="Clear help search" type="button" onClick={() => { setQuery(""); search.current?.focus(); }}><X size={16} aria-hidden="true" /></button> : null}</div>
      <div className={styles.categories} role="group" aria-label="Help topics">{categories.map((item) => <button type="button" key={item.id} aria-pressed={category === item.id} onClick={() => { setCategory(item.id); setAnchor(""); }}>{item.label}</button>)}</div>
      <p className={styles.resultCount} role="status">{answers.length} {answers.length === 1 ? "answer" : "answers"}{normalized ? ` for “${query.trim()}”` : category !== "all" ? ` in ${categories.find((item) => item.id === category)?.label}` : " to common questions"}</p>
      {answers.length ? <div>{answers.map((item) => <details key={`${item.id}-${Boolean(normalized)}-${anchor === item.id}`} id={item.id} className={styles.answer} open={normalized || anchor === item.id ? true : undefined}>
        <summary><span>{item.question}</span><ChevronDown size={17} aria-hidden="true" /></summary>
        <div className={styles.answerBody}><p>{item.answer}</p><div><Link className={styles.textLink} href={item.href}>{item.action}<ArrowRight size={14} aria-hidden="true" /></Link><a className={styles.permalink} href={`#${item.id}`} onClick={() => revealAnswer(item.id)} aria-label={`Link to answer: ${item.question}`}><ExternalLink size={13} aria-hidden="true" /><span>Link to answer</span></a></div></div>
      </details>)}</div> : <div className={styles.empty}><CircleHelp size={23} aria-hidden="true" /><h3>No matching answers</h3><p>Try a shorter search or another topic. Your search stays on this page.</p><button type="button" onClick={reset}>Clear search and filters</button></div>}
    </section>
    <section className={styles.safety} aria-labelledby="help-safety-heading"><ShieldCheck size={19} aria-hidden="true" /><div><h2 id="help-safety-heading">Something doesn’t feel right?</h2><p>Report from the person, message, or discussion involved. This attaches the right context for review. If anyone is in immediate danger, contact local emergency services.</p><a className={styles.textLink} href="#report-and-block" onClick={() => revealAnswer("report-and-block")}>How reporting and blocking work<ArrowRight size={14} aria-hidden="true" /></a></div></section>
    <footer className={styles.policyFooter}><div><BookOpen size={17} aria-hidden="true" /><span>Read the full policies</span></div><nav aria-label="Policy documents"><Link href="/privacy">Privacy policy</Link><Link href="/terms">Terms of use</Link><Link href="/terms#legal-section-4">Community rules</Link></nav><p>These links open the versioned documents. Product guidance above does not replace their terms.</p></footer>
  </div>;
}
