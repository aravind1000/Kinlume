"use client";

import { Compass, Lightbulb, Sparkles, Target } from "lucide-react";
import styles from "./network-orbit.module.css";

/** Abstract illustration only. It does not represent members or matching data. */
export function NetworkOrbit({ compact = false }: { compact?: boolean }) {
  return (
    <div className={styles.orbit} data-network-orbit="" data-compact={compact}>
      <div className={styles.stage} data-orbit-stage="" data-tilt-x="0" data-tilt-y="0" aria-hidden="true">
        <div className={styles.scene} data-orbit-scene="">
          <div className={styles.disc} />
          <div className={`${styles.ring} ${styles.ringOne}`} />
          <div className={`${styles.ring} ${styles.ringTwo}`} />
          <div className={`${styles.ring} ${styles.ringThree}`} />
          <span className={`${styles.point} ${styles.pointOne}`} />
          <span className={`${styles.point} ${styles.pointTwo}`} />
          <span className={`${styles.point} ${styles.pointThree}`} />
          <div className={styles.core}><span><Sparkles size={35} strokeWidth={1.6} /></span></div>
          <span className={`${styles.chip} ${styles.goals}`}><Target size={17} /> Your goals</span>
          <span className={`${styles.chip} ${styles.skills}`}><Compass size={17} /> Your strengths</span>
          <span className={`${styles.chip} ${styles.ideas}`}><Lightbulb size={17} /> New possibilities</span>
        </div>
      </div>
    </div>
  );
}
