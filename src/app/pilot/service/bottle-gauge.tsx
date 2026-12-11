import styles from "./pilot-flow.module.css";

/** Neutral fill: remaining volume is recorded; wine style is not inferred. */
export function BottleGauge({ remainingMl, capacityMl }: { remainingMl: number; capacityMl: number }) {
  const fraction = capacityMl > 0 ? Math.max(0, Math.min(1, remainingMl / capacityMl)) : 0;
  return <div className={styles.gauge} role="meter" aria-label="Bottle volume remaining" aria-valuemin={0} aria-valuemax={capacityMl} aria-valuenow={remainingMl} aria-valuetext={`${remainingMl} of ${capacityMl} ml remaining`}>
    <div className={styles.gaugeInner}><div className={styles.gaugeFill} style={{ transform: `scaleY(${fraction})` }} /></div>
  </div>;
}
