// Supabase Edge Function entry point. Needs one secret: TALLY_BOT_TOKEN.
import postgres from "npm:postgres@3.4.5";
import { createApp } from "./core.js";

const token = Deno.env.get("TALLY_BOT_TOKEN")?.trim() ?? "";

async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description}`);
  return j.result;
}

async function start() {
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });
  const [conf] = await sql`select cron_key, web_url from tallybook.config`;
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
  if (!token) return Response.json({ error: "not_configured" }, { status: 503 });
  // A failed start is tried again on the next request instead of being remembered.
  app ??= start().catch((e) => { app = null; throw e; });
  return (await app)(req);
});
