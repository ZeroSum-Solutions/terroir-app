import styles from "./brand-mark.module.css";

/**
 * The Terroir mark: a cellar shelf with a bottle end under it, which also reads
 * as a T. The bar is where you ask; the red dot is what listens and answers.
 * - still: the logo.
 * - arrive: the dot drops off the shelf once.
 * - think: the dot rolls along the shelf while something is being looked up.
 * - done: the dot bounces once.
 * Decorative: the words beside it carry the meaning. Reduced motion keeps it still.
 */
export type BrandMarkState = "still" | "arrive" | "think" | "done";

export function BrandMark({ state = "still", className }: { state?: BrandMarkState; className?: string }) {
  return (
    <span className={className ? `${styles.mark} ${className}` : styles.mark} data-brand-mark={state} aria-hidden="true">
      <span className={styles.dot} />
      <span className={styles.bar} />
    </span>
  );
}
