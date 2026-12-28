/**
 * What one storage page has to say on the next one, such as "Kitchen rack is deleted." It is kept in memory for one cellar, never in the
 * address, which anyone could write.
 */
let kept: { accountId: string; tenantId: string; words: string } | null = null;

type Whose = { accountId: string; tenantId: string };
export const leaveWords = ({ accountId, tenantId }: Whose, words: string) => { kept = { accountId, tenantId, words }; };
export const wordsFor = ({ accountId, tenantId }: Whose) => (kept?.accountId === accountId && kept.tenantId === tenantId ? kept.words : null);
export const forgetWords = () => { kept = null; };
