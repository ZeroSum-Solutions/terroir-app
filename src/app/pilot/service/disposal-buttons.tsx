"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { DISPOSAL_KINDS, DISPOSAL_NAME, type DisposalKind } from "./service-disposal";

/** "Write off" and "Sold whole", in the quieter tone beside Open. `name` is given where several bottles are listed. */
export function DisposalButtons({ name, disabled, onChoose }: { name?: string; disabled: boolean; onChoose: (kind: DisposalKind) => void }) {
  return <>{DISPOSAL_KINDS.map(kind => <PressButton key={kind} className="min-h-12" data-disposal={kind}
    aria-label={name ? `${DISPOSAL_NAME[kind]}: ${name}` : undefined} disabled={disabled} onClick={() => onChoose(kind)}>{DISPOSAL_NAME[kind]}</PressButton>)}</>;
}
