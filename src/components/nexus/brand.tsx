import Link from "next/link";
import { KINLUME_SYMBOL_PATHS } from "./brand-symbol";
import styles from "./brand.module.css";

export function NexusMark({ compact = false, href = "/home" }: { compact?: boolean; href?: string }) {
  return (
    <Link href={href} className={`nexus-brand ${styles.brand}${compact ? " nexus-brand-compact" : ""}`} aria-label="Kinlume home">
      <span className={`nexus-mark ${styles.mark}`} aria-hidden="true">
        <svg viewBox="0 0 32 32" focusable="false">
          <path d={KINLUME_SYMBOL_PATHS.far} className={styles.far} />
          <path d={KINLUME_SYMBOL_PATHS.near} className={styles.near} />
        </svg>
      </span>
      {compact ? null : <span className={`nexus-wordmark ${styles.wordmark}`}>Kinlume</span>}
    </Link>
  );
}
