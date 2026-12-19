"""
Campaign Watcher - Discord pings for clipping campaigns on Content Rewards.

What it does every run:
  1. NEW CAMPAIGNS: pings you when ClipFarm / Reach / ClipHouse posts a new one.
     Adds 🔥 if it matches your niches and 💰 if it pays $1.50/1K or more.
  2. YOUR CAMPAIGNS: for every campaign you've joined, pings you when
     - its budget drops below 20% (and again below 5%)
     - it gets paused, stops accepting clips, or is removed

How it knows which campaigns you've joined:
  - Links you post in your #joined Discord channel (needs the bot token), and/or
  - Links in joined.txt in this repo (one per line).
  Delete the message / line when you leave a campaign.

Env vars (GitHub Secrets):
  DISCORD_WEBHOOK_URL  - webhook of the channel the alerts go to (required)
  DISCORD_USER_ID      - your Discord user ID, so alerts ping you
  DISCORD_BOT_TOKEN    - bot token, to read the #joined channel (optional)
  JOINED_CHANNEL_ID    - ID of the #joined channel (optional)
Uses only the Python standard library.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# ---------------------------------------------------------------- settings
AGENCIES = {
    "ClipFarm": {
        "url": "https://contentrewards.com/clip-farm",
        "brand_keys": {"clipfarm"},
        "color": 0x22C55E,  # green
    },
    "Reach": {
        "url": "https://contentrewards.com/reach",
        "brand_keys": {"reach"},
        "color": 0x3B82F6,  # blue
    },
    "ClipHouse": {
        "url": "https://contentrewards.com/cliphouse",
        "brand_keys": {"cliphouse"},  # not "ClipHaus", a different agency
        "color": 0xF97316,  # orange
    },
}

# 🔥 when a new campaign's name or brief mentions one of these (edit freely)
NICHE_WORDS = [
    "fortnite", "twitch", "kick", "streamer", "stream", "gaming", "gamer",
    "card", "cards", "topps", "pokemon", "breaks", "roblox",
]
HIGH_RATE = 1.50          # 💰 at or above this $ per 1K views
BUDGET_ALERTS = [20, 5]   # % of budget left that trigger a warning

# ------------------------------------------------------------------ setup
HERE = Path(__file__).parent
SEEN_FILE = HERE / "seen.json"
JOINED_FILE = HERE / "joined.txt"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
UUID_RE = re.compile(UUID, re.I)
LINK_RE = re.compile(r"/(?:c/campaigns|discover|campaigns)/(" + UUID + r")", re.I)
MONEY_RE = re.compile(r"\$\s?([\d,]+(?:\.\d+)?)")
DISCORD_API = "https://discord.com/api/v10"


def fetch(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def money(text: str) -> float | None:
    m = MONEY_RE.search(text or "")
    return float(m.group(1).replace(",", "")) if m else None


# ------------------------------------------------------ campaign pages
def campaign_ids(page_url: str) -> list[str]:
    html = fetch(page_url)
    ids = []
    for m in LINK_RE.finditer(html):
        cid = m.group(1).lower()
        if cid not in ids:
            ids.append(cid)
    return ids


def campaign_details(cid: str) -> dict:
    """Read the campaign's plain-text (.md) page."""
    info = {"name": None, "brand": None, "status": None, "rate": None,
            "budget": None, "remaining": None, "text": "", "missing": False,
            "ok": False}
    try:
        md = fetch(f"https://contentrewards.com/c/campaigns/{cid}.md")
    except urllib.error.HTTPError as e:
        info["missing"] = e.code in (404, 410)
        return info
    except Exception:
        return info
    info["ok"] = True
    info["text"] = md
    m = re.search(r"^-\s*Campaign:\s*(.+)$", md, re.M)
    if m:
        info["name"] = re.sub(r"\\(.)", r"\1", m.group(1)).strip()
    m = re.search(r"^-\s*Brand:\s*\[?([^\]\n(]+)", md, re.M)
    if m:
        info["brand"] = m.group(1).strip()
    m = re.search(r"^-\s*Status:\s*(.+)$", md, re.M)
    if m:
        info["status"] = m.group(1).strip()
    m = re.search(r"(\$[\d.,]+(?:\s*[–-]\s*\$[\d.,]+)?)\s*/\s*1K", md)
    if m:
        info["rate"] = m.group(1).replace(" ", "") + "/1K"
    for line in md.splitlines():
        low = line.lower()
        if info["remaining"] is None and ("remaining" in low or "budget left" in low) and "$" in line:
            info["remaining"] = money(line)
        elif info["budget"] is None and re.match(r"^\s*-\s*(total\s+)?budget\s*:", low):
            info["budget"] = money(line)
    return info


def brand_matches(brand: str | None, keys: set[str]) -> bool:
    if not brand:
        return True  # couldn't read the brand: better to ping than to miss it
    return re.sub(r"[^a-z]", "", brand.lower()) in keys


def is_niche(d: dict) -> bool:
    hay = f"{d.get('name') or ''}\n{d.get('text') or ''}".lower()
    return any(re.search(rf"\b{re.escape(w)}\b", hay) for w in NICHE_WORDS)


def is_high_rate(d: dict) -> bool:
    vals = [float(v.replace(",", "")) for v in re.findall(r"\$([\d.,]+)", d.get("rate") or "")]
    return bool(vals) and max(vals) >= HIGH_RATE


def accepting(status: str | None) -> bool:
    return bool(status) and "accept" in status.lower()


# --------------------------------------------------------------- discord
def post_discord(webhook: str, payload: dict) -> None:
    data = json.dumps(payload).encode()
    req = urllib.request.Request(
        webhook, data=data,
        headers={"Content-Type": "application/json", "User-Agent": UA},
    )
    for attempt in range(3):
        try:
            urllib.request.urlopen(req, timeout=30).read()
            break
        except urllib.error.HTTPError as e:
            if e.code == 429:  # rate limited
                time.sleep(2 + attempt * 2)
                continue
            raise
    time.sleep(1)


def bot_call(token: str, method: str, path: str):
    req = urllib.request.Request(
        DISCORD_API + path, method=method,
        headers={"Authorization": f"Bot {token}", "User-Agent": "campaign-watcher (1.0)",
                 "Content-Length": "0"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
    return json.loads(body) if body else None


def joined_from_channel(token: str, channel_id: str) -> list[tuple[str, str, bool]]:
    """(campaign_id, message_id, already_reacted) for every link in #joined."""
    out = []
    before = None
    for _ in range(5):  # up to 500 messages
        q = "?limit=100" + (f"&before={before}" if before else "")
        msgs = bot_call(token, "GET", f"/channels/{channel_id}/messages{q}") or []
        for msg in msgs:
            reacted = any(r.get("me") for r in msg.get("reactions", []))
            for cid in dict.fromkeys(u.lower() for u in UUID_RE.findall(msg.get("content", ""))):
                out.append((cid, msg["id"], reacted))
        if len(msgs) < 100:
            break
        before = msgs[-1]["id"]
    return out


def react(token: str, channel_id: str, msg_id: str, emoji: str) -> None:
    try:
        e = urllib.parse.quote(emoji)
        bot_call(token, "PUT", f"/channels/{channel_id}/messages/{msg_id}/reactions/{e}/@me")
        time.sleep(0.4)
    except Exception as ex:
        print(f"could not react: {ex}")


# ------------------------------------------------------------------ main
def load_config() -> dict:
    keys = ["DISCORD_WEBHOOK_URL", "DISCORD_USER_ID", "DISCORD_BOT_TOKEN", "JOINED_CHANNEL_ID"]
    cfg = {k: os.environ.get(k, "").strip() for k in keys}
    cfg_file = HERE / "config.json"
    if not cfg["DISCORD_WEBHOOK_URL"] and cfg_file.exists():
        data = json.loads(cfg_file.read_text())
        cfg = {k: str(data.get(k, "")).strip() for k in keys}
    return cfg


def check_new_campaigns(seen, first_run, webhook, ping, mentions) -> tuple[bool, int]:
    found_any, new_count = False, 0
    for agency, cfg in AGENCIES.items():
        try:
            ids = campaign_ids(cfg["url"])
        except Exception as e:
            print(f"[{agency}] could not load page: {e}")
            continue
        print(f"[{agency}] {len(ids)} campaigns on page")
        if ids:
            found_any = True
        new_agency = agency not in seen
        known = set(seen.get(agency, []))
        fresh = [c for c in ids if c not in known]
        seen[agency] = sorted(known | set(ids))
        if first_run:
            continue
        if new_agency:
            post_discord(webhook, {
                "content": f"➕ Now also watching **{agency}** ({len(ids)} existing campaigns).",
                "allowed_mentions": {"parse": []},
            })
            continue

        for cid in reversed(fresh):  # oldest of the new ones first
            d = campaign_details(cid)
            if not brand_matches(d["brand"], cfg["brand_keys"]):
                print(f"[{agency}] skip {cid} (brand {d['brand']})")
                continue
            tags = ""
            if is_niche(d):
                tags += " 🔥 **your niche**"
            if is_high_rate(d):
                tags += " 💰 **high rate**"
            fields = []
            if d["rate"]:
                fields.append({"name": "Rate", "value": d["rate"], "inline": True})
            if d["budget"]:
                fields.append({"name": "Budget", "value": f"${d['budget']:,.0f}", "inline": True})
            if d["status"]:
                fields.append({"name": "Status", "value": d["status"], "inline": True})
            post_discord(webhook, {
                "content": f"{ping}🚨 New **{agency}** campaign just dropped!{tags}",
                "allowed_mentions": mentions,
                "embeds": [{
                    "title": (d["name"] or "New campaign")[:250],
                    "url": f"https://contentrewards.com/c/campaigns/{cid}",
                    "color": cfg["color"],
                    "fields": fields,
                    "footer": {"text": f"{agency} • Content Rewards"},
                }],
            })
            new_count += 1
            print(f"[{agency}] NEW: {d['name']}{tags}")
    return found_any, new_count


def check_joined(seen, cfg, webhook, ping, mentions) -> None:
    token, channel = cfg["DISCORD_BOT_TOKEN"], cfg["JOINED_CHANNEL_ID"]
    entries: list[tuple[str, str | None, bool]] = []
    if token and channel:
        try:
            entries += joined_from_channel(token, channel)
        except Exception as e:
            print(f"could not read #joined channel: {e}")
            return  # don't forget joined campaigns just because Discord hiccuped
    if JOINED_FILE.exists():
        for cid in UUID_RE.findall(JOINED_FILE.read_text()):
            entries.append((cid.lower(), None, True))

    state: dict = seen.setdefault("_joined", {})
    current = {cid for cid, _, _ in entries}
    for cid in list(state):
        if cid not in current:
            del state[cid]  # you left it

    done = set()
    for cid, msg_id, reacted in entries:
        if cid in done:
            continue
        done.add(cid)
        d = campaign_details(cid)
        link = f"https://contentrewards.com/c/campaigns/{cid}"
        old = state.get(cid)
        name = d["name"] or (old or {}).get("name") or "Your campaign"

        if msg_id and not reacted:
            react(token, channel, msg_id, "✅" if d["ok"] else "❓")

        if not d["ok"]:
            if d["missing"] and old and not old.get("removed"):
                old["removed"] = True
                post_discord(webhook, {
                    "content": f"{ping}⛔ **{name}** was removed from Content Rewards. Stop clipping it.",
                    "allowed_mentions": mentions,
                })
            continue

        pct = None
        if d["budget"] and d["remaining"] is not None and d["budget"] > 0:
            pct = max(0.0, d["remaining"] / d["budget"] * 100)

        if old is None:  # just joined: record it quietly
            state[cid] = {"name": name, "status": d["status"],
                          "alerted": [t for t in BUDGET_ALERTS if pct is not None and pct <= t]}
            print(f"now tracking: {name} ({pct and round(pct)}% left)")
            warn = []
            if d["status"] and not accepting(d["status"]):
                warn.append(f"it's **{d['status']}** right now")
            if pct is not None and pct <= max(BUDGET_ALERTS):
                warn.append(f"only about **{pct:.0f}%** of its budget is left")
            if warn:
                post_discord(webhook, {
                    "content": f"{ping}👀 Heads up on **{name}**: " + " and ".join(warn) + ".",
                    "allowed_mentions": mentions,
                    "embeds": [{"title": name[:250], "url": link, "color": 0xF59E0B}],
                })
            continue

        old["name"] = name
        old.pop("removed", None)

        # paused / not accepting clips / back on
        if d["status"] and d["status"] != old.get("status"):
            if accepting(old.get("status")) and not accepting(d["status"]):
                post_discord(webhook, {
                    "content": f"{ping}⏸️ **{name}** is now **{d['status']}**. Hold your clips.",
                    "allowed_mentions": mentions,
                    "embeds": [{"title": name[:250], "url": link, "color": 0xEF4444}],
                })
            elif accepting(d["status"]) and not accepting(old.get("status")):
                post_discord(webhook, {
                    "content": f"{ping}▶️ **{name}** is accepting clips again.",
                    "allowed_mentions": mentions,
                    "embeds": [{"title": name[:250], "url": link, "color": 0x22C55E}],
                })
            old["status"] = d["status"]

        # budget running low
        if pct is not None:
            alerted = [t for t in old.get("alerted", []) if pct <= t]  # reset if topped up
            for t in sorted(BUDGET_ALERTS):  # lowest first, so one ping per run
                if pct <= t and t not in alerted:
                    alerted = sorted(set(alerted) | {x for x in BUDGET_ALERTS if pct <= x})
                    post_discord(webhook, {
                        "content": (f"{ping}⚠️ **{name}** budget is low: about **{pct:.0f}%** left "
                                    f"(${d['remaining']:,.0f} of ${d['budget']:,.0f}). "
                                    f"Post your clips soon, the budget could run out."),
                        "allowed_mentions": mentions,
                        "embeds": [{"title": name[:250], "url": link, "color": 0xF59E0B}],
                    })
                    break
            old["alerted"] = alerted


def main() -> int:
    cfg = load_config()
    webhook, user_id = cfg["DISCORD_WEBHOOK_URL"], cfg["DISCORD_USER_ID"]
    if not webhook:
        print("DISCORD_WEBHOOK_URL is not set")
        return 1
    ping = f"<@{user_id}> " if user_id else ""
    mentions = {"users": [user_id]} if user_id else {"parse": []}

    first_run = not SEEN_FILE.exists()
    seen: dict = {} if first_run else json.loads(SEEN_FILE.read_text())

    found_any, new_count = check_new_campaigns(seen, first_run, webhook, ping, mentions)
    try:
        check_joined(seen, cfg, webhook, ping, mentions)
    except Exception as e:
        print(f"joined-campaign check failed: {e}")

    if not found_any:
        print("No campaigns found on any page - the site layout may have changed.")
        SEEN_FILE.write_text(json.dumps(seen, indent=1, sort_keys=True) + "\n")
        return 1

    SEEN_FILE.write_text(json.dumps(seen, indent=1, sort_keys=True) + "\n")

    if first_run:
        total = sum(len(v) for k, v in seen.items() if not k.startswith("_"))
        post_discord(webhook, {
            "content": (f"{ping}✅ Campaign watcher is live. Tracking {total} existing "
                        f"campaigns. You'll get pinged here when a new one drops."),
            "allowed_mentions": mentions,
        })
    print(f"Done. {new_count} new campaign(s).")
    return 0


if __name__ == "__main__":
    # "python campaign_watch.py --loop 60" keeps checking every 60s (PC mode)
    if "--loop" in sys.argv:
        i = sys.argv.index("--loop")
        every = int(sys.argv[i + 1]) if len(sys.argv) > i + 1 else 60
        print(f"Checking every {every}s. Close this window to stop.")
        while True:
            try:
                main()
            except Exception as e:
                print(f"Check failed, retrying next round: {e}")
            time.sleep(every)
    sys.exit(main())
