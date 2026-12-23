// Sender en mail om et nyt maleri til alle, der har sagt ja, og tager imod afmeldinger.
// Udrulles uden JWT-krav (se config.toml), fordi afmelding skal virke uden login. Udsendelse kræver ejeren.
// Hemmeligheder: RESEND_API_KEY, AFSENDER ("Garage Galleriet <nyt@ditdomæne.dk>") og, når siden får eget domæne, SIDE ("https://ditdomæne.dk")
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const env = (n: string) => Deno.env.get(n) ?? "";
const SIDE = (env("SIDE") || "https://lucas050908.github.io/HUBTECH-SOCIAL-GAMING").replace(/\/$/, "");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const cors = () => ({ "Access-Control-Allow-Origin": new URL(SIDE).origin, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST" });
const svar = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...cors(), "Content-Type": "application/json" } });
const esc = (x: unknown) => String(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function mail(m: Record<string, any>, billede: string, side: string, afmeld: string, funktion: string) {
  const pris = `${Number(m.pris).toLocaleString("da-DK")} kr.`, ud = `${side}/?afmeld=${afmeld}`, vaerk = `${side}/?maleri=${encodeURIComponent(String(m.id))}`;
  return {
    subject: `Nyt maleri: ${m.t}`,
    html: `<!DOCTYPE html><html lang="da"><body style="margin:0;background:#e5dcda;font-family:Arial,sans-serif;color:#352019"><div style="max-width:560px;margin:auto;padding:32px 20px">
<h1 style="font-size:30px;line-height:1.1;margin:0 0 20px">${esc(m.t)}</h1>
<a href="${vaerk}"><img src="${esc(billede)}" alt="${esc(m.alt)}" width="520" style="width:100%;height:auto;display:block;border:10px solid #fffaf0;box-sizing:border-box"></a>
<p style="font-size:18px;line-height:1.5;margin:20px 0">${esc(m.tek)}, ${m.b} × ${m.h} cm<br><strong style="font-size:24px">${pris}</strong></p>
<a href="${vaerk}" style="display:inline-block;background:#352019;color:#fff9ef;padding:14px 24px;border-radius:4px;text-decoration:none;font-weight:bold">Se maleriet</a>
<p style="font-size:13px;line-height:1.5;margin:36px 0 0">Du får mailen, fordi du har bedt om nyt fra Garage Galleriet. <a href="${ud}" style="color:#352019">Afmeld her</a>.</p></div></body></html>`,
    text: `${m.t}\n${m.tek}, ${m.b} × ${m.h} cm\n${pris}\n\nSe maleriet: ${vaerk}\n\nAfmeld: ${ud}`,
    headers: { "List-Unsubscribe": `<${funktion}?afmeld=${afmeld}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

export async function haandter(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors() });
  if (req.method !== "POST") return svar({ fejl: "Brug POST" }, 405);
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  // et klik på mailprogrammets egen afmeld-knap kommer som formular med koden i adressen
  const q = new URL(req.url).searchParams.get("afmeld");
  const krop = q ? { afmeld: q } : await req.json().catch(() => ({}));

  if (krop.afmeld) {
    if (!UUID.test(krop.afmeld)) return svar({ fejl: "Ukendt kode" }, 400);
    const { error } = await db.from("tilmeldte").delete().eq("afmeld", krop.afmeld);
    return error ? svar({ fejl: "Prøv igen" }, 500) : svar({ afmeldt: true });
  }

  if (!UUID.test(krop.maleri ?? "")) return svar({ fejl: "Mangler maleri" }, 400);
  const bruger = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { auth: { persistSession: false }, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: ejer } = await bruger.rpc("er_admin");
  if (ejer !== true) return svar({ fejl: "Kun ejeren kan sende" }, 403);

  // "udsendt" sættes først, så to klik ikke giver to mails
  const { data: m, error } = await db.from("malerier").update({ udsendt: new Date().toISOString() }).eq("id", krop.maleri).is("udsendt", null).select().maybeSingle();
  if (error) return svar({ fejl: "Prøv igen" }, 500);
  if (!m) return svar({ fejl: "Mailen er allerede sendt" }, 409);
  const fortryd = () => db.from("malerier").update({ udsendt: null }).eq("id", m.id);

  // shortcut: databasen giver højst 1000 rækker pr. kald; hent i sider, når listen nærmer sig 1000
  const { data: til, error: e2 } = await db.rpc("modtagere");
  if (e2) { await fortryd(); return svar({ fejl: "Prøv igen" }, 500); }
  const funktion = `${env("SUPABASE_URL")}/functions/v1/nyhedsmail`;
  const billede = db.storage.from("malerier").getPublicUrl(m.billede).data.publicUrl;
  for (let i = 0; i < til.length; i += 100) {
    const r = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      // samme nøgle ved nyt forsøg, så de hold, der allerede er sendt, ikke får mailen igen
      headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json", "Idempotency-Key": `maleri-${m.id}-${i}` },
      body: JSON.stringify(til.slice(i, i + 100).map((p: any) => ({ from: env("AFSENDER"), to: [p.mail], ...mail(m, billede, SIDE, p.afmeld, funktion) }))),
    });
    if (!r.ok) { console.error("Resend", r.status, await r.text()); await fortryd(); return svar({ fejl: "Mailen kunne ikke sendes", sendt: i }, 502); }
  }
  return svar({ sendt: til.length });
}
Deno.serve(haandter);
