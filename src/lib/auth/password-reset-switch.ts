/**
 * Password reset is off until an environment says it is ready: Auth's site URL is this app's own address (the emailed link
 * is built from it) and Auth can deliver mail to outside addresses. Neither can be seen from here, so it is stated.
 */
export function passwordResetOn(): boolean {
  return process.env.TERROIR_PASSWORD_RESET?.trim() === "on";
}
