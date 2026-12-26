// What each commit shows, where the first rows on screen are on each frame they move, and how many rows were drawn: sent to the check.
const nodes = new Map<string, any>(); const last: Record<string, string> = {}; let looping = false; let out: object[] = []; let rowsDrawn = 0;
const say = (what: string, o: unknown) => { const s = JSON.stringify(o); if (last[what] === s) return; last[what] = s; if (!out.length) setTimeout(() => { const body = JSON.stringify(out); out = []; void fetch("http://localhost:7801/log", { method: "POST", body }).catch(() => {}); }, 150); out.push({ t: Date.now(), what, ...(o as object) }); };
const drawn: Record<string, boolean> = {};
export const drew = () => void rowsDrawn++;
export function shows(what: string, o: { rows: number } & Record<string, unknown>) {
  say(what, { ...o, ...(what === "inbox" && { rowsDrawn }) }); rowsDrawn = 0;
  if (o.rows > 0 && !drawn[what]) { drawn[what] = true; requestAnimationFrame(() => requestAnimationFrame(() => say(`drawn ${what}`, {}))); }
}
export function node(kind: string, id: string | number, n: any) {
  const key = `${kind}${id}`; if (n) nodes.set(key, n); else nodes.delete(key); if (looping) return; looping = true;
  const tick = () => { for (const k of ["row", "msg"]) { const seen: [string, number][] = [];
      for (const [i, one] of nodes) if (i.startsWith(k)) { const r = one.getBoundingClientRect?.(); if (r && r.height && r.y > 130 && r.y < 600) seen.push([i, Math.round(r.y)]); }
      if (seen.length) { seen.sort((a, b) => a[1] - b[1]); say(`at-${k}`, { at: seen.slice(0, 2) }); } } requestAnimationFrame(tick); }; requestAnimationFrame(tick);
}
say("js", {});
