/** Work a restart would lose (Draft with AI, a triage change, a notification's Reply or Close, a sign-in), till it settles. */
let working = 0;
export function busyWhile<T>(work: Promise<T>): Promise<T> {
  working++;
  return work.finally(() => working--);
}
/** How much of it is on its way: the update gate restarts nothing meanwhile (`isBusy` in ./conversation). */
export const busyCount = () => working;
