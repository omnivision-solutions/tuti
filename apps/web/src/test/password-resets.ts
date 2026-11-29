import { portalCaller } from "./sign-in-links";
import { said } from "./team";

/**
 * "Forgot your password?" and "Set new password" (passwordResets.*) through tRPC as their pages call them, on the host the
 * test set (a portal's, or the app's): what they answer, or `{ error }`.
 */
export const emailPasswordReset = async (form: FormData) => {
  const portal = form.get("portal");
  return said((await portalCaller()).passwordResets.request({ email: String(form.get("email") ?? ""), ...(typeof portal === "string" && { portal }) }));
};

export const setNewPassword = async (form: FormData) =>
  said(
    (await portalCaller()).passwordResets.complete({
      token: String(form.get("token") ?? ""),
      password: String(form.get("password") ?? ""),
      confirm: String(form.get("confirm") ?? ""),
    }),
  );
