type Decided = { status: string; undoState: string; undoEligible: boolean; canUndo: boolean };

/** Where a receipt or count stands, as one value: its decision, and who may undo it. Every read makes a new object, so only this says whether anything changed. */
export const decisionState = (item: Decided) => `${item.status}:${item.undoState}:${item.undoEligible}:${item.canUndo}`;

/** True when both were decided the same way, whoever may undo them. */
export const sameDecision = (a: Decided, b: Decided) => a.status === b.status && a.undoState === b.undoState;
