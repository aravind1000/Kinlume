"use client";

import Link from "next/link";
import { useState } from "react";
import { toggleTheme } from "@/lib/ui/theme";
import { ArrowRight, BriefcaseBusiness, CalendarDays, Check, ChevronDown, Compass, HandHeart, Layers3, LockKeyhole, MessageCircle, Moon, Network, ShieldCheck, Sparkles, Sprout, Sun, Target, UsersRound } from "lucide-react";
import { NexusMark } from "./brand";
import { MarketingPricing } from "./marketing-pricing";
import { NetworkOrbit } from "./network-orbit";
import styles from "./marketing-page.module.css";

// Illustrative capabilities, not fabricated members, activity, or match scores.
const previewGoals = [
  { label: "Find collaborators", you: "Backend systems", match: "Product strategy",
    reasons: ["A shared goal: build more thoughtful products", "Engineering meets product strategy", "A shared preference for async collaboration"],
    outcome: "Turn a shared product idea into a working prototype." },
  { label: "Grow my career", you: "Growing engineer", match: "Engineering mentor",
    reasons: ["A shared interest in reliable software", "Your next skill matches their experience", "Both open to a focused mentoring conversation"],
    outcome: "Get a fresh perspective on your next career step." },
  { label: "Build a team", you: "Startup founder", match: "Design partner",
    reasons: ["A shared ambition to launch something useful", "Business direction meets product design", "Complementary strengths for the first milestone"],
    outcome: "Bring the right capabilities together around one goal." },
] as const;
const reasonIcons = [Target, HandHeart, MessageCircle] as const;
const destinations = [
  { icon: Compass, title: "People & mentors", text: "Discover shared goals and complementary skills.", href: "/discover" },
  { icon: BriefcaseBusiness, title: "Opportunities", text: "Explore projects, work, and collaborations.", href: "/opportunities" },
  { icon: UsersRound, title: "Circles", text: "Ask questions and learn with your community.", href: "/circles" },
  { icon: CalendarDays, title: "Events", text: "Turn common interests into a shared experience.", href: "/events" },
  { icon: Network, title: "Human Compiler", text: "Find the roles and people your idea needs.", href: "/compiler" },
  { icon: Sprout, title: "Journeys", text: "Share your progress and learn along the way.", href: "/journeys" },
] as const;

export function MarketingPage() {
  const [goalIndex, setGoalIndex] = useState(0);
  const preview = previewGoals[goalIndex] ?? previewGoals[0];
  return (
    <div className={`marketing-shell ${styles.page}`}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <NexusMark href="/" />
          <nav className={styles.navigation} aria-label="Marketing navigation">
            <a href="#how-it-works">How it works</a><a href="#possibilities">Explore</a><a href="#pricing">Plans</a><a href="#questions">FAQs</a>
          </nav>
          <div className={styles.headerActions}>
            <button className={`icon-button ${styles.themeButton}`} type="button" onClick={toggleTheme}>
              <Sun className="theme-icon theme-icon-sun" size={17} aria-hidden="true" /><Moon className="theme-icon theme-icon-moon" size={17} aria-hidden="true" />
              <span className="sr-only theme-label-to-dark">Switch to dark theme</span><span className="sr-only theme-label-to-light">Switch to light theme</span>
            </button>
            <Link href="/login" className={styles.login}>Log in</Link>
            <Link href="/signup" className={`button button-primary ${styles.headerJoin}`}>Join now</Link>
          </div>
        </div>
      </header>
      <main id="main-content">
        <section className={styles.hero} aria-labelledby="welcome-title">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}><span className={styles.statusDot} /> A network built around your next move</p>
            <h1 id="welcome-title">Meet the people you <em>didn&apos;t know</em> you needed.</h1>
            <p className={styles.heroDescription}>The collaborator for your idea. The mentor for your next chapter. Find people who share your direction—and bring something different.</p>
            <div className={styles.heroActions}>
              <Link href="/signup" className="button button-primary">Find your people <ArrowRight size={16} aria-hidden="true" /></Link>
              <a href="#how-it-works" className={styles.textLink}>See how it works <ArrowRight size={15} aria-hidden="true" /></a>
            </div>
            <p className={styles.signinHint}>Already part of Kinlume? <Link href="/login">Log in</Link></p>
            <div className={`hero-goal-picker ${styles.goalPicker}`} aria-label="Explore a connection example">
              <p>What&apos;s your next move?</p>
              <div>{previewGoals.map((goal, index) => <button key={goal.label} type="button" aria-pressed={goalIndex === index} aria-controls="connection-example" onClick={() => setGoalIndex(index)}>{goal.label}</button>)}</div>
            </div>
          </div>
          <div className={styles.visual}>
            <div className={styles.orbitWrap}>
              <NetworkOrbit compact />
              <div className={styles.orbitLabels} aria-hidden="true"><span>Your goals</span><span>Your strengths</span><span>New possibilities</span></div>
            </div>
            <section className={styles.matchContext} id="connection-example" aria-label="A connection example" aria-live="polite" aria-atomic="true">
              <div className={styles.contextHeading}><span><Sparkles size={15} aria-hidden="true" /> A connection with purpose</span><small>Example</small></div>
              <div className={styles.capabilities}>
                <div><small>You bring</small><strong>{preview.you}</strong></div>
                <span className={styles.connectionSymbol} aria-hidden="true"><Layers3 size={17} /></span>
                <div><small>They bring</small><strong>{preview.match}</strong></div>
              </div>
              <ul className={styles.reasons}>{preview.reasons.map((text, index) => {
                const Icon = reasonIcons[index] ?? Target;
                return <li key={text}><Icon size={14} aria-hidden="true" /><span>{text}</span></li>;
              })}</ul>
              <p className={styles.outcome}><ArrowRight size={14} aria-hidden="true" />{preview.outcome}</p>
            </section>
          </div>
        </section>
        <div className={styles.principle}>
          <div><p>More than a bigger network.</p><strong>A more meaningful one.</strong></div>
          <span><Target size={18} aria-hidden="true" /> Shared direction</span>
          <span><HandHeart size={18} aria-hidden="true" /> Complementary strengths</span>
          <span><ShieldCheck size={18} aria-hidden="true" /> Your privacy, your choice</span>
        </div>
        <section className={styles.section} id="how-it-works" aria-labelledby="how-title">
          <div className={styles.sectionHeading}>
            <div><p className={styles.eyebrow}>A little context. A better connection.</p><h2 id="how-title">Your network should work for you.</h2></div>
            <p>No endless feed to keep up with. Start with what matters to you, then take one useful step.</p>
          </div>
          <ol className={styles.steps}>
            <li><span className={styles.stepNumber}>01</span><div><h3>Tell us where you&apos;re headed</h3><p>Share your goals, what you can offer, and where you could use a hand.</p></div></li>
            <li><span className={styles.stepNumber}>02</span><div><h3>Understand the connection</h3><p>Explore recommendations with reasons—not just another list of names.</p></div></li>
            <li><span className={styles.stepNumber}>03</span><div><h3>Start a real conversation</h3><p>Connect by mutual choice, with an editable introduction to break the ice.</p></div></li>
          </ol>
        </section>
        <section className={styles.exploreBand} id="possibilities" aria-labelledby="explore-title">
          <div className={styles.exploreInner}>
            <div className={styles.exploreHeading}>
              <p className={styles.eyebrow}>Make room for possibility</p><h2 id="explore-title">One place.<br /> Many ways forward.</h2>
              <p>Find your next project, your people, or a fresh perspective.</p>
              <span className={styles.memberNote}><LockKeyhole size={14} aria-hidden="true" /> Log in to explore member spaces.</span>
            </div>
            <div className={styles.destinations}>{destinations.map(({ icon: Icon, title, text, href }) => (
              <Link key={href} href={href} prefetch={false} className={styles.destination}>
                <span className={styles.destinationIcon}><Icon size={19} aria-hidden="true" /></span>
                <div><h3>{title}</h3><p>{text}</p></div><ArrowRight size={16} className={styles.destinationArrow} aria-hidden="true" />
              </Link>
            ))}</div>
          </div>
        </section>
        <MarketingPricing />
        <section className={styles.trust} id="trust" aria-labelledby="trust-title">
          <div className={styles.trustIcon}><ShieldCheck size={26} strokeWidth={1.7} aria-hidden="true" /></div>
          <div className={styles.trustCopy}><h2 id="trust-title">Open to possibility. In control of your privacy.</h2><p>Choose what you share, who can see it, and whether you appear in discovery.</p><Link href="/privacy" className={styles.textLink}>Read our privacy policy <ArrowRight size={14} aria-hidden="true" /></Link></div>
          <ul><li><Check size={15} aria-hidden="true" /> Field-level visibility</li><li><Check size={15} aria-hidden="true" /> Mutual connections</li><li><Check size={15} aria-hidden="true" /> Blocking and reporting</li></ul>
        </section>
        <section className={`${styles.section} ${styles.questions}`} id="questions" aria-labelledby="questions-title">
          <div><p className={styles.eyebrow}>Good questions. Clear answers.</p><h2 id="questions-title">Before you join.</h2><p>A few things worth knowing about your next network.</p></div>
          <div className={styles.answers}>
            <details><summary>Is Kinlume free to join?<ChevronDown size={17} aria-hidden="true" /></summary><p>Yes. The Free plan includes daily discoveries and access to connections, Circles, and opportunities. Paid plans offer higher limits. <a href="#pricing">Compare plan allowances</a>. Registration may require a launch invitation; the signup page shows current availability.</p></details>
            <details><summary>How do introductions work?<ChevronDown size={17} aria-hidden="true" /></summary><p>Start with a recommendation and its explanation. Send a connection request with your reason for reaching out. When the other person accepts, you can start a conversation with an editable introduction.</p></details>
            <details><summary>What can other people see?<ChevronDown size={17} aria-hidden="true" /></summary><p>You control visibility for profile fields, including matching-only context. Matching-only details can help find relevant people without appearing on your public profile. You can also opt out of discovery. <Link href="/privacy">Learn about privacy</Link>.</p></details>
            <details><summary>Who is Kinlume for?<ChevronDown size={17} aria-hidden="true" /></summary><p>Builders, professionals, creators, mentors, and curious people who want to learn or collaborate. You must be at least 18 to join. Start with a goal and something you can offer—your network grows from there.</p></details>
          </div>
        </section>
        <section className={styles.joinBand} aria-labelledby="join-title">
          <div><h2 id="join-title">Your next chapter starts with a connection.</h2><p>Bring your curiosity. Find your people.</p></div>
          <Link href="/signup" className="button button-primary">Get started with Kinlume <ArrowRight size={16} aria-hidden="true" /></Link>
        </section>
      </main>
      <footer className={styles.footer}>
        <NexusMark href="/" /><p>Meet the people you didn&apos;t know you needed.</p>
        <nav aria-label="Footer navigation"><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><a href="#questions">FAQs</a><Link href="/login">Log in</Link></nav>
      </footer>
    </div>
  );
}
