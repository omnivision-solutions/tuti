import { callerNow } from "./helpers";
import { said } from "./team";

/** Account's photo and Autopilot emails (account.setAvatar, account.setAutopilotEmails) through tRPC, as the person acting (actAs): `{}`, or `{ error }`. */
export async function setAvatar(media: string | null) {
  return said((await callerNow()).account.setAvatar({ media }));
}

export async function setAutopilotEmails(choice: string, timeZone?: string) {
  return said((await callerNow()).account.setAutopilotEmails({ choice: choice as "OFF", timeZone }));
}
