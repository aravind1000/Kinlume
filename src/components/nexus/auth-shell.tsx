import Link from "next/link";
import { ArrowUpRight, Compass, MessageCircle, ShieldCheck } from "lucide-react";
import { NexusMark } from "@/components/nexus/brand";
import { NetworkOrbit } from "./network-orbit";
import styles from "./auth-shell.module.css";

/** Shared presentation only; route layouts own session and eligibility checks. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className={`auth-layout ${styles.layout}`} id="main-content">
      <header className={styles.header}>
        <NexusMark href="/" />
        <Link href="/">Explore Kinlume <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </header>
      <div className={styles.body}>
      <section className={styles.aside} aria-label="Welcome to Kinlume">
        <div className={styles.copy}>
          <span>A network with intent</span>
          <h2>Good people.<br />New possibilities.</h2>
          <p>Meet people who share your direction, complement your skills, and help you move forward.</p>
        </div>
        <div className={styles.illustration}><NetworkOrbit compact /></div>
        <ul className={styles.benefits}>
          <li><Compass size={17} aria-hidden="true" /><span>Discover people beyond your usual network</span></li>
          <li><MessageCircle size={17} aria-hidden="true" /><span>Start conversations with shared context</span></li>
          <li><ShieldCheck size={17} aria-hidden="true" /><span>Choose what you share and who you connect with</span></li>
        </ul>
      </section>
      <section className={`auth-main ${styles.main}`}>
        <div className={styles.formContent}>{children}</div>
      </section>
      </div>
      <footer className={styles.footer}><span>Built for meaningful connections.</span><nav aria-label="Account information"><Link href="/help">Help</Link><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></nav></footer>
    </main>
  );
}
