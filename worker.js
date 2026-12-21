// Campaign Watcher v4 - Cloudflare Worker (cron every minute, 3 checks per run)
// Vars: DISCORD_PUBLIC_KEY, DISCORD_APP_ID, JOINED_CHANNEL_ID, DISCORD_WEBHOOK_URL (secret), DISCORD_BOT_TOKEN (secret)
// Bindings: STATE (KV), AI (Workers AI, optional)

const AGENCIES = {
  ClipFarm: "https://contentrewards.com/clip-farm",
  Reach: "https://contentrewards.com/reach",
  ClipLaunch: "https://contentrewards.com/cliplaunch",
  ClipHouse: "https://contentrewards.com/cliphouse",
  "Clip Influence": "https://contentrewards.com/clip-influence",
};
const BRAND_KEYS = { ClipFarm: "clipfarm", Reach: "reach", ClipLaunch: "cliplaunch", ClipHouse: "cliphouse", "Clip Influence": "clipinfluence" };
const COLORS = { ClipFarm: 0x22c55e, Reach: 0x3b82f6, ClipLaunch: 0xa855f7, ClipHouse: 0xf97316, "Clip Influence": 0xec4899 };
const WHOP_PAGES = { Reach: "https://reachclipping.whop.site" };

// Campaigns the user knows go viral fast (lowercase words to look for in the name/brief)
const PROVEN = ["milkxb", "milk xb", "hardscope", "coco jones", "clash", "house of highlights", "x shot", "xshot", "jynxzi", "coregaming", "core gaming", "jasontheween", "kai cenat", "ishowspeed", "backyard breaks"];

const CATS = {
  entertainment: { label: "😂 Entertainment / meme", words: ["vlog", "podcast", "comedy", "funny", "meme", "prank", "skit", "show", "reality", "challenge", "influencer", "irl", "youtuber", "entertainment", "talk show", "interview"] },
  streamer: { label: "🎮 Fortnite / streamer", words: ["fortnite", "twitch", "kick", "stream", "streamer", "gaming", "gamer", "warzone", "gta", "minecraft", "roblox", "valorant", "esports"] },
  movies: { label: "🎬 Movies / comedy", words: ["movie", "film", "netflix", "trailer", "series", "episode", "season", "sitcom", "anime", "short film"] },
  cards: { label: "🃏 Cards", words: ["card", "cards", "topps", "pokemon", "breaks", "pulls", "whatnot", "panini"] },
  brand: { label: "📦 Brand / product", words: ["app", "brand", "product", "crypto", "casino", "ugc", "shop", "store", "beauty", "supplement", "trading", "prop firm"] },
};
const CAT_KEYS = Object.keys(CATS);

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LINK_RE = /\/(?:c\/campaigns|discover|campaigns)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const API = "https://discord.com/api/v10";
const BUDGET_ALERTS = [20, 5];
const HIGH_RATE = 1.5;

const COMMANDS = [
  { name: "budget", description: "Budget left for the campaigns you're in (#joined)" },
  { name: "check", description: "Look up any Content Rewards campaign", options: [{ type: 3, name: "link", description: "Campaign link", required: true }] },
  { name: "new", description: "Latest campaigns from every agency" },
  { name: "setup", description: "Post the DM sign-up panel (DM alerts + categories)" },
];

// ---------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
const nameKey = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const accepting = (s) => !!s && s.toLowerCase().includes("accept");
const money = (s) => {
  const m = /\$\s?([\d,]+(?:\.\d+)?)/.exec(s || "");
  return m ? parseFloat(m[1].replace(/,/g, "")) : null;
};
const fmt = (n) => "$" + Math.round(n).toLocaleString("en-US");
const link = (id) => `https://contentrewards.com/c/campaigns/${id}`;
const hasWord = (hay, w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(hay);
// "creator key": the campaign name minus money, numbers and generic words, used to learn which creators go viral
const creatorKey = (name) =>
  (name || "")
    .toLowerCase()
    .replace(/\$[\d,.]+k?/g, " ")
    .replace(/\b(clipping|campaign|campaigns|clips?|the|x|official|budget|infinite|new|yt|content|\d+)\b/g, " ")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

async function campaign(id) {
  const info = { id, name: null, brand: null, status: null, rate: null, budget: null, remaining: null, cats: "", desc: "", text: "", ok: false, missing: false };
  let res;
  try {
    res = await fetch(`https://contentrewards.com/c/campaigns/${id}.md`, { headers: { "User-Agent": UA } });
  } catch {
    return info;
  }
  if (!res.ok) {
    info.missing = res.status === 404 || res.status === 410;
    return info;
  }
  const md = await res.text();
  info.ok = true;
  info.text = md;
  let m;
  if ((m = /^-\s*Campaign:\s*(.+)$/m.exec(md))) info.name = m[1].replace(/\\(.)/g, "$1").trim();
  if ((m = /^-\s*Brand:\s*\[?([^\]\n(]+)/m.exec(md))) info.brand = m[1].trim();
  if ((m = /^-\s*Status:\s*(.+)$/m.exec(md))) info.status = m[1].trim();
  if ((m = /^-\s*Categories:\s*(.+)$/m.exec(md))) info.cats = m[1].trim();
  if ((m = /(\$[\d.,]+(?:\s*[–-]\s*\$[\d.,]+)?)\s*\/\s*1K/.exec(md))) info.rate = m[1].replace(/\s/g, "") + "/1K";
  const descM = /\n\n([^#\n][^\n]{20,600})\n/.exec(md.split("## Campaign terms")[0] || "");
  if (descM) info.desc = descM[1].trim();
  for (const line of md.split("\n")) {
    const low = line.toLowerCase();
    if (info.remaining === null && (low.includes("remaining") || low.includes("budget left")) && line.includes("$")) info.remaining = money(line);
    else if (info.budget === null && /^\s*-\s*(total\s+)?budget\s*:/.test(low)) info.budget = money(line);
  }
  return info;
}

function pct(c) {
  return c.budget && c.remaining !== null && c.budget > 0 ? Math.max(0, (c.remaining / c.budget) * 100) : null;
}

function isHighRate(rate) {
  const vals = [...(rate || "").matchAll(/\$([\d.,]+)/g)].map((m) => parseFloat(m[1].replace(/,/g, "")));
  return vals.length > 0 && Math.max(...vals) >= HIGH_RATE;
}

// ------------------------------------------------- category + viral judging
function keywordCategory(hay) {
  let best = "entertainment", score = 0;
  for (const k of CAT_KEYS) {
    const s = CATS[k].words.filter((w) => hasWord(hay, w)).length;
    if (s > score) { best = k; score = s; }
  }
  return best;
}

async function aiJudge(env, c) {
  if (!env.AI) return null;
  const prompt = `You rate clipping campaigns for a YouTube Shorts clipper. On YouTube Shorts, funny, meme-able, Gen Z "brainrot" moments go viral: real reactions, chaotic personalities, comedy, streamers raging or laughing, viral creators. Dry product demos, ads, crypto, apps and brand UGC usually get low views.
Campaign: ${c.name}
Agency: ${c.agency}
Categories on site: ${c.cats || "unknown"}
Brief: ${(c.desc || "").slice(0, 600)}
Reply with ONLY JSON: {"category":"entertainment|streamer|movies|cards|brand","viral":0-10,"reason":"max 12 words, Gen Z casual"}`;
  try {
    const r = await Promise.race([
      env.AI.run("@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "user", content: prompt }], max_tokens: 80 }),
      sleep(6000).then(() => null),
    ]);
    const txt = r && (r.response || r.result || "");
    const j = JSON.parse((String(txt).match(/\{[\s\S]*\}/) || [])[0]);
    if (!CAT_KEYS.includes(j.category)) j.category = null;
    j.viral = Math.max(0, Math.min(10, Number(j.viral) || 0));
    return j;
  } catch {
    return null;
  }
}

async function judge(env, state, c) {
  const hay = `${c.name || ""} ${c.cats || ""} ${c.desc || ""}`.toLowerCase();
  const proven = PROVEN.some((p) => hay.includes(p)) || (state.proven || []).some((k) => k.length > 3 && creatorKey(c.name).includes(k));
  const ai = await aiJudge(env, c);
  let category = (ai && ai.category) || keywordCategory(hay);
  if (/\b(fortnite|twitch|kick|streamer|streamers)\b/.test(hay)) category = "streamer";
  else if (/\b(cards?|topps|pokemon|backyard breaks)\b/.test(hay)) category = "cards";
  const viral = ai ? ai.viral : category === "entertainment" || category === "movies" || category === "streamer" ? 6 : 3;
  const fortnite = /fortnite/.test(hay);
  const hype = proven || viral >= 7 || fortnite;
  let hypeLine = "";
  if (proven) hypeLine = "🔥 **PROVEN VIRAL — budget goes FAST. Clip it NOW!**";
  else if (fortnite) hypeLine = "🎮 **Fortnite campaign — get in early!**";
  else if (hype) hypeLine = "🔥 **CRAZY viral potential. Don't miss this one!**";
  return { category, viral, hype, proven, hypeLine, reason: ai && ai.reason };
}

// ---------------------------------------------------------------- discord
async function post(env, payload) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(env.DISCORD_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (r.status !== 429) return;
    await sleep(2000);
  }
}

function bot(env, method, path, body) {
  return fetch(API + path, {
    method,
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json", "User-Agent": "campaign-watcher (1.0)" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function getPrefs(env) {
  return (await env.STATE.get("prefs", "json")) || {};
}

async function dmMatching(env, prefs, category, hype, payload) {
  let changed = false;
  for (const [uid, p] of Object.entries(prefs)) {
    if (!p.dm) continue;
    const cats = p.cats || [];
    if (!(cats.includes(category) || (hype && cats.includes("viral")) || cats.length === 0)) continue;
    try {
      if (!p.ch) {
        const r = await bot(env, "POST", "/users/@me/channels", { recipient_id: uid });
        if (!r.ok) continue;
        p.ch = (await r.json()).id;
        changed = true;
      }
      await bot(env, "POST", `/channels/${p.ch}/messages`, payload);
    } catch (e) {
      console.log("dm failed", uid, e.message);
    }
  }
  if (changed) await env.STATE.put("prefs", JSON.stringify(prefs));
}

async function announce(env, state, prefs, c, url, footer) {
  const j = await judge(env, state, c);
  const tags = [CATS[j.category].label];
  if (isHighRate(c.rate)) tags.push("💰 high rate");
  const fields = [];
  if (c.rate) fields.push({ name: "Rate", value: c.rate, inline: true });
  if (c.budgetText) fields.push({ name: "Budget", value: c.budgetText, inline: true });
  else if (c.budget) fields.push({ name: "Budget", value: fmt(c.budget), inline: true });
  if (c.status) fields.push({ name: "Status", value: c.status, inline: true });
  if (j.reason) fields.push({ name: "Vibe check", value: `${j.reason} (${j.viral}/10)`, inline: false });
  const embed = { title: (c.name || "New campaign").slice(0, 250), url, color: COLORS[c.agency], fields, footer: { text: footer } };
  const head = `🚨 New **${c.agency}** campaign! ${tags.join(" • ")}` + (j.hypeLine ? `\n${j.hypeLine}` : "");
  await post(env, { content: `@everyone ${head}`, allowed_mentions: { parse: ["everyone"] }, embeds: [embed] });
  await dmMatching(env, prefs, j.category, j.hype, { content: head, embeds: [embed] });
  // remember it so we can learn whether it burns fast
  state.track = state.track || {};
  if (c.id && c.budget) state.track[c.id] = { name: c.name, budget: c.budget, left: c.remaining ?? c.budget, t: Date.now() };
}

// ------------------------------------------------- campaign sources
async function pageIds(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`page ${r.status}`);
  const html = await r.text();
  const ids = [];
  for (const m of html.matchAll(LINK_RE)) {
    const id = m[1].toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function checkContentRewards(env, state, first, prefs) {
  let found = false;
  for (const [agency, url] of Object.entries(AGENCIES)) {
    let ids;
    try {
      ids = await pageIds(url);
    } catch (e) {
      console.log(agency, "page failed", e.message);
      continue;
    }
    if (!ids.length) continue;
    found = true;
    const newAgency = !(agency in state.agencies);
    const known = new Set(state.agencies[agency] || []);
    const fresh = ids.filter((id) => !known.has(id));
    state.agencies[agency] = [...new Set([...known, ...ids])];
    if (first || newAgency) continue;
    for (const id of fresh.slice(0, 5).reverse()) {
      const c = await campaign(id);
      if (c.brand && norm(c.brand) !== BRAND_KEYS[agency]) continue;
      if ((state.names || []).includes(nameKey(c.name))) continue;
      state.names = [...(state.names || []), nameKey(c.name)].slice(-300);
      c.agency = agency;
      await announce(env, state, prefs, c, link(id), `${agency} • Content Rewards`);
    }
  }
  return found;
}

async function checkWhop(env, state, first, prefs) {
  state.whop = state.whop || {};
  for (const [agency, base] of Object.entries(WHOP_PAGES)) {
    let html;
    try {
      const r = await fetch(`${base}/campaigns`, { headers: { "User-Agent": UA } });
      if (!r.ok) throw new Error(`whop ${r.status}`);
      html = await r.text();
    } catch (e) {
      console.log(agency, "whop failed", e.message);
      continue;
    }
    const ids = [...new Set(html.match(/prod_[A-Za-z0-9]{8,24}/g) || [])];
    if (!ids.length) continue;
    const newSource = !(agency in state.whop);
    const known = new Set(state.whop[agency] || []);
    const fresh = ids.filter((id) => !known.has(id));
    state.whop[agency] = [...new Set([...known, ...ids])];
    if (first || newSource) continue;
    for (const id of fresh.slice(0, 3)) {
      const url = `${base}/join/${id}`;
      let page = "";
      try {
        page = await (await fetch(url, { headers: { "User-Agent": UA } })).text();
      } catch (e) {
        page = "";
      }
      const name = ((page.match(/<title>([^<]*)<\/title>/i) || [])[1] || "New campaign").replace(/&amp;/g, "&").replace(/\s*\|.*$/, "").trim();
      if ((state.names || []).includes(nameKey(name))) continue;
      state.names = [...(state.names || []), nameKey(name)].slice(-300);
      const text = page.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      const rate = (text.match(/\$[\d.,]+\s*\/\s*1K/i) || [])[0];
      const left = (text.match(/\$[\d,]+ left of \$[\d,]+/i) || [])[0];
      const c = { agency, name, rate: rate ? rate.replace(/\s/g, "") : null, budgetText: left || null, desc: text.slice(0, 600) };
      await announce(env, state, prefs, c, url, `${agency} • Whop`);
    }
  }
}

// budget-burn learning: campaigns announced in the last 12h, checked every 10 minutes
async function checkBurn(env, state) {
  const track = state.track || {};
  const now = Date.now();
  let n = 0;
  for (const [id, t] of Object.entries(track)) {
    if (now - t.t > 12 * 3600e3) { delete track[id]; continue; }
    if (t.flagged || n >= 4) continue;
    n++;
    const c = await campaign(id);
    if (!c.ok || c.remaining === null) continue;
    const spent = (t.left - c.remaining) / t.budget;
    const hours = Math.max((now - t.t) / 3600e3, 0.05);
    if (spent >= 0.15) {
      t.flagged = true;
      const key = creatorKey(t.name);
      if (key) state.proven = [...new Set([...(state.proven || []), key])].slice(-200);
      await post(env, {
        content: `@everyone ⚡ **${t.name}** is burning FAST: ${Math.round(spent * 100)}% of the budget gone in ${hours < 1 ? Math.round(hours * 60) + " min" : hours.toFixed(1) + " h"}. Clip now or miss it!`,
        allowed_mentions: { parse: ["everyone"] },
        embeds: [{ title: t.name.slice(0, 250), url: link(id), color: 0xf59e0b, fields: [{ name: "Left", value: `${fmt(c.remaining)} of ${fmt(c.budget)}`, inline: true }] }],
      });
    }
  }
  state.track = track;
}

// #joined campaigns: budget / paused / removed alerts
async function checkJoined(env, state) {
  if (!env.DISCORD_BOT_TOKEN || !env.JOINED_CHANNEL_ID) return;
  let msgs;
  try {
    const r = await bot(env, "GET", `/channels/${env.JOINED_CHANNEL_ID}/messages?limit=100`);
    if (!r.ok) throw new Error(`Discord ${r.status}`);
    msgs = await r.json();
  } catch (e) {
    console.log("joined read failed", e.message);
    return;
  }
  const entries = [];
  for (const msg of msgs) {
    const reacted = (msg.reactions || []).some((x) => x.me);
    for (const u of new Set(((msg.content || "").match(UUID_RE) || []).map((x) => x.toLowerCase()))) entries.push({ id: u, msg: msg.id, reacted });
  }
  const current = new Set(entries.map((e) => e.id));
  for (const id of Object.keys(state.joined)) if (!current.has(id)) delete state.joined[id];
  const done = new Set();
  for (const e of entries) {
    if (done.has(e.id) || done.size >= 12) continue;
    done.add(e.id);
    const c = await campaign(e.id);
    const old = state.joined[e.id];
    const name = c.name || (old && old.name) || "Your campaign";
    const url = link(e.id);
    if (!e.reacted) await bot(env, "PUT", `/channels/${env.JOINED_CHANNEL_ID}/messages/${e.msg}/reactions/${encodeURIComponent(c.ok ? "✅" : "❓")}/@me`);
    const say = (content, color) => post(env, { content: `@everyone ${content}`, allowed_mentions: { parse: ["everyone"] }, embeds: [{ title: name.slice(0, 250), url, color }] });
    if (!c.ok) {
      if (c.missing && old && !old.removed) {
        old.removed = true;
        await say(`⛔ **${name}** was removed from Content Rewards. Stop clipping it.`, 0xef4444);
      }
      continue;
    }
    const p = pct(c);
    if (!old) {
      state.joined[e.id] = { name, status: c.status, alerted: BUDGET_ALERTS.filter((t) => p !== null && p <= t) };
      const warn = [];
      if (c.status && !accepting(c.status)) warn.push(`it's **${c.status}** right now`);
      if (p !== null && p <= Math.max(...BUDGET_ALERTS)) warn.push(`only about **${p.toFixed(0)}%** of its budget is left`);
      if (warn.length) await say(`👀 Heads up on **${name}**: ${warn.join(" and ")}.`, 0xf59e0b);
      continue;
    }
    old.name = name;
    delete old.removed;
    if (c.status && c.status !== old.status) {
      if (accepting(old.status) && !accepting(c.status)) await say(`⏸️ **${name}** is now **${c.status}**. Hold your clips.`, 0xef4444);
      else if (accepting(c.status) && !accepting(old.status)) await say(`▶️ **${name}** is accepting clips again.`, 0x22c55e);
      old.status = c.status;
    }
    if (p !== null) {
      let alerted = (old.alerted || []).filter((t) => p <= t);
      if (BUDGET_ALERTS.some((t) => p <= t && !alerted.includes(t))) {
        alerted = BUDGET_ALERTS.filter((t) => p <= t);
        await say(`⚠️ **${name}** budget is low: about **${p.toFixed(0)}%** left (${fmt(c.remaining)} of ${fmt(c.budget)}). Post your clips soon!`, 0xf59e0b);
      }
      old.alerted = alerted;
    }
  }
}

// one full pass; `slow` adds the #joined + burn checks (done once per minute)
async function watch(env, slow = true) {
  let state = await env.STATE.get("state", "json");
  const first = !state;
  state = state || { agencies: {}, joined: {} };
  state.joined = state.joined || {};
  const before = JSON.stringify(state);
  const prefs = await getPrefs(env);
  const found = await checkContentRewards(env, state, first, prefs);
  await checkWhop(env, state, first, prefs);
  if (slow) {
    await checkJoined(env, state);
    if (new Date().getUTCMinutes() % 10 === 0) await checkBurn(env, state);
  }
  if (first && found) await post(env, { content: "⚡ Campaign watcher is live and checking every ~20 seconds.", allowed_mentions: { parse: [] } });
  if (JSON.stringify(state) !== before) await env.STATE.put("state", JSON.stringify(state));
}

// ------------------------------------------------- slash commands
function line(c) {
  if (!c.ok) return c.missing ? `⛔ Removed from Content Rewards\n<${link(c.id)}>` : `❓ Couldn't load <${link(c.id)}>`;
  const p = pct(c);
  const icon = !accepting(c.status) ? "⏸️" : p !== null && p <= 5 ? "🔴" : p !== null && p <= 20 ? "⚠️" : "🟢";
  const budget = p !== null ? `**${p.toFixed(0)}%** left (${fmt(c.remaining)} of ${fmt(c.budget)})` : "budget not shown";
  const name = (c.name || "Campaign").replace(/\[/g, "(").replace(/\]/g, ")");
  return `${icon} **[${name}](<${link(c.id)}>)**\n${[budget, c.rate, c.status].filter(Boolean).join(" • ")}`;
}

function chunk(lines, header) {
  const out = [];
  let cur = header;
  for (const l of lines) {
    if ((cur + "\n\n" + l).length > 1900) { out.push(cur); cur = l; } else cur += (cur ? "\n\n" : "") + l;
  }
  if (cur) out.push(cur);
  return out;
}

async function cmdBudget(env) {
  const r = await bot(env, "GET", `/channels/${env.JOINED_CHANNEL_ID}/messages?limit=100`);
  if (!r.ok) return [`Couldn't read #joined (Discord ${r.status}).`];
  const ids = [...new Set((await r.json()).flatMap((m) => ((m.content || "").match(UUID_RE) || []).map((x) => x.toLowerCase())))];
  if (!ids.length) return ["You're not tracking any campaigns yet. Paste campaign links in #joined."];
  const list = await Promise.all(ids.slice(0, 40).map(campaign));
  list.sort((a, b) => (pct(a) ?? 999) - (pct(b) ?? 999));
  return chunk(list.map(line), `📊 **Your campaigns** (${list.length}), lowest budget first`);
}

async function cmdCheck(text) {
  const id = ((text || "").match(UUID_RE) || [])[0];
  if (!id) return ["That doesn't look like a campaign link. Paste the full contentrewards.com link."];
  const c = await campaign(id.toLowerCase());
  return [(c.brand ? `**${c.brand}**\n` : "") + line(c)];
}

async function cmdNew() {
  const sections = await Promise.all(
    Object.entries(AGENCIES).map(async ([name, url]) => {
      try {
        const ids = (await pageIds(url)).slice(0, 3);
        const list = await Promise.all(ids.map(campaign));
        return `__**${name}**__\n` + (list.length ? list.map(line).join("\n") : "nothing found");
      } catch {
        return `__**${name}**__\ncouldn't load`;
      }
    })
  );
  return chunk(sections, "🆕 **Latest campaigns**");
}

function setupPanel() {
  return {
    content:
      "🔔 **Campaign DM alerts**\nGet a DM the second a new campaign drops in the categories you pick. You still see everything here in the channel.\n\n1️⃣ Turn DMs on  2️⃣ Pick your categories (pick 🔥 Viral picks to also get any hype campaign)",
    components: [
      { type: 1, components: [
        { type: 2, style: 3, label: "Turn DMs on", custom_id: "dm_on", emoji: { name: "🔔" } },
        { type: 2, style: 4, label: "Turn DMs off", custom_id: "dm_off", emoji: { name: "🔕" } },
        { type: 2, style: 2, label: "My settings", custom_id: "dm_show" },
      ] },
      { type: 1, components: [
        { type: 3, custom_id: "cats", placeholder: "Pick the categories you want DMs for", min_values: 0, max_values: CAT_KEYS.length + 1,
          options: [{ label: "Viral picks (any category)", value: "viral", emoji: { name: "🔥" } }, ...CAT_KEYS.map((k) => ({ label: CATS[k].label.slice(2).trim(), value: k, emoji: { name: CATS[k].label.split(" ")[0] } }))] },
      ] },
    ],
  };
}

async function handleComponent(env, i) {
  const uid = (i.member && i.member.user && i.member.user.id) || (i.user && i.user.id);
  const prefs = await getPrefs(env);
  const p = prefs[uid] || { dm: false, cats: [] };
  let msg;
  if (i.data.custom_id === "dm_on") { p.dm = true; msg = "🔔 DMs are **on**. Now pick your categories below (no pick = all categories)."; }
  else if (i.data.custom_id === "dm_off") { p.dm = false; msg = "🔕 DMs are **off**. You'll still see everything in the channel."; }
  else if (i.data.custom_id === "cats") { p.cats = i.data.values || []; if (!p.dm) p.dm = true; msg = "✅ Saved. You'll get DMs for: " + (p.cats.length ? p.cats.map((k) => (k === "viral" ? "🔥 Viral picks" : CATS[k].label)).join(", ") : "all categories"); }
  else msg = `Your settings: DMs **${p.dm ? "on" : "off"}**, categories: ${p.cats.length ? p.cats.map((k) => (k === "viral" ? "🔥 Viral picks" : CATS[k].label)).join(", ") : "all"}`;
  prefs[uid] = p;
  await env.STATE.put("prefs", JSON.stringify(prefs));
  return json({ type: 4, data: { content: msg + "\n(Make sure DMs from server members are allowed in your Discord privacy settings.)", flags: 64 } });
}

// ------------------------------------------------------------ discord glue
function hexToBytes(hex) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}
async function verify(request, body, publicKey) {
  const sig = request.headers.get("X-Signature-Ed25519");
  const ts = request.headers.get("X-Signature-Timestamp");
  if (!sig || !ts || !publicKey) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hexToBytes(sig), new TextEncoder().encode(ts + body));
  } catch {
    return false;
  }
}
async function followUp(env, token, parts) {
  const base = `${API}/webhooks/${env.DISCORD_APP_ID}/${token}`;
  const send = (url, method, content) => fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, allowed_mentions: { parse: [] } }) });
  await send(`${base}/messages/@original`, "PATCH", parts[0] || "Nothing to show.");
  for (const p of parts.slice(1)) await send(base, "POST", p);
}
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      await watch(env, true);
      await sleep(20000);
      await watch(env, false);
      await sleep(20000);
      await watch(env, false);
    })());
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/register") {
      const r = await bot(env, "PUT", `/applications/${env.DISCORD_APP_ID}/commands`, COMMANDS);
      return new Response(r.ok ? "✅ Commands registered: /budget /check /new /setup" : `❌ ${r.status} ${await r.text()}`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/tick") {
      await watch(env, true);
      return new Response("✅ Checked campaigns", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (request.method !== "POST") return new Response("Campaign Watcher is running.");
    const body = await request.text();
    if (!(await verify(request, body, env.DISCORD_PUBLIC_KEY))) return new Response("Bad signature", { status: 401 });
    const i = JSON.parse(body);
    if (i.type === 1) return json({ type: 1 });
    if (i.type === 3) return handleComponent(env, i);
    if (i.type === 2) {
      const name = i.data.name;
      if (name === "setup") return json({ type: 4, data: setupPanel() });
      const opt = (i.data.options || []).find((o) => o.name === "link");
      ctx.waitUntil((async () => {
        let parts;
        try {
          if (name === "budget") parts = await cmdBudget(env);
          else if (name === "check") parts = await cmdCheck(opt && opt.value);
          else if (name === "new") parts = await cmdNew();
          else parts = ["Unknown command."];
        } catch (e) {
          parts = ["Something went wrong: " + e.message];
        }
        await followUp(env, i.token, parts);
      })());
      return json({ type: 5 });
    }
    return json({ error: "unsupported" }, 400);
  },
};
