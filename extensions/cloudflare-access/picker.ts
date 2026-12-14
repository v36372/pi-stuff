import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { defaults, discover, providers, type Entry } from "./catalog.ts";

export function picker(initial: Entry[], origin: string, auth: () => Promise<string | undefined>,
  redraw: () => void, done: (result: Entry[] | undefined) => void) {
  const items = new Map([...defaults, ...initial].map(row => [row.id, row]));
  const checked = new Set(initial.map(row => row.id));
  const abort = new AbortController();
  let query = "", cursor = 0, status = "Ctrl+R to discover more models", busy = false;
  const visible = () => [...items.values()].filter(row =>
    [row.source, row.wire, row.name].join(" ").toLowerCase().includes(query.toLowerCase()))
    .sort((a,b) => providers.indexOf(a.source) - providers.indexOf(b.source));

  async function refresh() {
    if (busy) return;
    busy = true;
    status = "Refreshing gateway lists…";
    redraw();
    try {
      const access = await auth();
      if (!access) throw new Error();
      if (abort.signal.aborted) return;
      const current = visible()[cursor]?.id;
      const results = await discover(origin, access, abort.signal);
      for (const result of results) for (const row of result.models ?? []) items.set(row.id, row);
      cursor = Math.max(0, visible().findIndex(row => row.id === current));
      status = results.map(r => r.source + ": " + (r.models?.length ?? "failed")).join("  ");
    } catch { status = "Access unavailable. Run /login and try again."; }
    finally { busy = false; if (!abort.signal.aborted) redraw(); }
  }
  return {
    dispose() { abort.abort(); },
    invalidate() {},
    render(width: number) {
      const rows = visible();
      const size = Math.max(1, Math.min(12, (process.stdout.rows || 24) - 9));
      const start = Math.max(0, cursor - size + 1);
      const lines = ["Cloudflare models · " + checked.size + " selected · " + rows.length + " matches", "Search: " + query];
      if (!rows.length) lines.push("No matches. Ctrl+U clears search.");
      for (const [i,row] of rows.slice(start, start + size).entries()) {
        lines.push((start+i === cursor ? "> " : "  ") + (checked.has(row.id) ? "[x] " : "[ ] ") + row.source + "  " + row.wire);
      }
      lines.push(status, "↑↓ move · Space toggle · Ctrl+R refresh · Ctrl+S save · Esc cancel");
      return lines.map(line => truncateToWidth(line, width));
    },
    handleInput(key: string) {
      const rows = visible();
      if (matchesKey(key, "escape") || matchesKey(key, "ctrl+c")) return done(undefined);
      if (matchesKey(key, "ctrl+r")) return void refresh();
      if (matchesKey(key, "ctrl+s")) {
        if (checked.size) return done([...items.values()].filter(row => checked.has(row.id)));
        status = "Select at least one model before saving.";
      } else if (matchesKey(key, "up")) cursor = Math.max(0, cursor - 1);
      else if (matchesKey(key, "down")) cursor = Math.max(0, Math.min(rows.length - 1, cursor + 1));
      else if (matchesKey(key, "space")) {
        const row = rows[cursor];
        if (row) checked.has(row.id) ? checked.delete(row.id) : checked.add(row.id);
      } else {
        if (matchesKey(key, "backspace")) query = query.slice(0,-1);
        else if (matchesKey(key, "ctrl+u")) query = "";
        else if (/^[!-~]$/.test(key)) query += key;
        else return;
        cursor = 0;
      }
      redraw();
    },
  };
}
