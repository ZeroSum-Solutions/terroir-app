import { NO_STORE } from "./recovery-http";
import { isFreshRecoveryToken, readRecoveryToken, recoveryEmail, recoverySecondsLeft } from "./recovery-session";

/**
 * Says whether this browser is between Continue and Save password, so a refreshed page can
 * return to the password step. It asks Auth nothing and proves nothing: saving checks again.
 */
export function recoveryStatusRoute(request: Request): Response {
  const token = readRecoveryToken(request);
  const ready = token !== null && isFreshRecoveryToken(token);
  return Response.json({ ready, email: ready ? recoveryEmail(token) : null, secondsLeft: ready ? recoverySecondsLeft(token) : 0 }, { headers: NO_STORE });
}
