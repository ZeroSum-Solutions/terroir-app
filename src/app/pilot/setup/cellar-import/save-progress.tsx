"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import styles from "@/app/pilot/service/pilot-flow.module.css";
import type { Progress } from "./use-cellar-import";

const number = new Intl.NumberFormat("en");

export function SaveProgress({ progress, total, message, onSend, onBack, onStop }: { progress: Progress; total: number; message: string | null; onSend: () => void; onBack: () => void; onStop: () => void }) {
  const { saved, next } = progress;
  const started = next > 0;
  return (
    <div className="grid gap-sm rounded-card border border-rule p-md">
      <h3 id="cellar-import" className="font-serif text-subheading">{message ? "Not everything is saved" : "Saving your cellar"}</h3>
      <p role="status" className="text-control tabular-nums">{`Saved ${number.format(saved)} of ${number.format(total)} wines`}</p>
      <div className={styles.gauge} role="progressbar" aria-label="Wines saved" aria-valuemin={0} aria-valuemax={total} aria-valuenow={saved}>
        <div className={styles.gaugeFill} style={{ transform: `scaleX(${saved / total})` }} />
      </div>
      {message ? (
        <>
          <p role="alert" className="text-control text-risk-ink">{message}</p>
          <p className="text-control text-ink-soft">{started ? "The wines saved so far stay. Sending the rest adds nothing twice." : "Sending it again adds nothing twice."}</p>
          <div className="flex flex-wrap gap-sm">
            <PressButton tone="primary" size="lg" onClick={onSend}>{started ? "Send the rest again" : "Send again"}</PressButton>
            {started ? null : <PressButton size="lg" onClick={onBack}>Back to the list</PressButton>}
            <PressButton size="lg" onClick={onStop}>Stop here</PressButton>
          </div>
        </>
      ) : null}
    </div>
  );
}
