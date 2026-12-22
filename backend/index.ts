// Supabase Edge Function entry point.
// The bot's token is the TALLY_BOT_TOKEN secret or, until that is set, the one the owner saved for this bot in the earlier Tally.
import postgres from "npm:postgres@3.4.5";
import { createApp } from "./core.js";

const BOT = "Tallysale_bot";

async function start() {
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });
  const [conf] = await sql`select cron_key, web_url from tallybook.config`;
  let token = Deno.env.get("TALLY_BOT_TOKEN")?.trim() ?? "";
  if (!token) {
    const [old] = await sql`select token from tally.shops where bot = ${BOT} and token is not null order by updated desc limit 1`;
    token = old?.token ?? "";
  }
  if (!token) { await sql.end(); return null; }

  async function tg(method: string, body: unknown) {
    let r: Response;
    // fetch puts the address, and so the token, in its error text.
    try {
      r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch { throw new Error(`telegram ${method}: no connection`); }
    const j = await r.json();
    if (!j.ok) throw new Error(`telegram ${method}: ${j.description}`);
    return j.result;
  }

  return createApp({
    q: (text: string, params: unknown[] = []) => sql.unsafe(text, params as never[]),
    tg,
    botToken: token,
    cronKey: conf.cron_key,
    webUrl: conf.web_url,
    selfUrl: `${Deno.env.get("SUPABASE_URL")}/functions/v1/tally`,
  });
}

let app: ReturnType<typeof start> | null = null;
Deno.serve(async (req: Request) => {
  // A failed start is tried again on the next request instead of being remembered.
  app ??= start().catch((e) => { app = null; throw e; });
  const handle = await app;
  if (!handle) { app = null; return Response.json({ error: "not_configured" }, { status: 503 }); }
  return handle(req);
});
