"""
Campaign Watcher - pings you on Discord when ClipFarm or Reach posts a new campaign.

Checks the public Content Rewards agency pages, remembers every campaign it has
seen in seen.json, and sends a Discord webhook message for anything new.
Uses only the Python standard library (no installs needed).

Env vars (set as GitHub Secrets):
  DISCORD_WEBHOOK_URL  - the webhook URL of the Discord channel to post in (required)
  DISCORD_USER_ID      - your Discord user ID, so the message pings you (optional)
"""

import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

# Agency pages to watch. Add more lines here to watch other agencies.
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
}

SEEN_FILE = Path(__file__).with_name("seen.json")
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
LINK_RE = re.compile(r"/(?:c/campaigns|discover)/(" + UUID + r")", re.I)


def fetch(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def campaign_ids(page_url: str) -> list[str]:
    html = fetch(page_url)
    ids = []
    for m in LINK_RE.finditer(html):
        cid = m.group(1).lower()
        if cid not in ids:
            ids.append(cid)
    return ids


def campaign_details(cid: str) -> dict:
    """Read the campaign's plain-text (.md) page for name, brand, status and rate."""
    info = {"name": None, "brand": None, "status": None, "rate": None, "budget": None}
    try:
        md = fetch(f"https://contentrewards.com/c/campaigns/{cid}.md")
    except Exception:
        return info
    m = re.search(r"^-\s*Campaign:\s*(.+)$", md, re.M)
    if m:
        info["name"] = m.group(1).replace("\\|", "|").strip()
    m = re.search(r"^-\s*Brand:\s*\[?([^\]\n(]+)", md, re.M)
    if m:
        info["brand"] = m.group(1).strip()
    m = re.search(r"^-\s*Status:\s*(.+)$", md, re.M)
    if m:
        info["status"] = m.group(1).strip()
    m = re.search(r"Campaign:\s*(\$[\d.,]+(?:\s*[–-]\s*\$[\d.,]+)?/1K)", md)
    if m:
        info["rate"] = m.group(1)
    m = re.search(r"^-\s*(?:Budget|Total budget)[^:]*:\s*(.+)$", md, re.M | re.I)
    if m:
        info["budget"] = m.group(1).strip()
    return info


def brand_matches(brand: str | None, keys: set[str]) -> bool:
    if not brand:
        return True  # couldn't read the brand: better to ping than to miss it
    return re.sub(r"[^a-z]", "", brand.lower()) in keys


def post_discord(webhook: str, payload: dict) -> None:
    data = json.dumps(payload).encode()
    req = urllib.request.Request(
        webhook, data=data,
        headers={"Content-Type": "application/json", "User-Agent": UA},
    )
    for attempt in range(3):
        try:
            urllib.request.urlopen(req, timeout=30).read()
            return
        except urllib.error.HTTPError as e:
            if e.code == 429:  # rate limited
                time.sleep(2 + attempt * 2)
                continue
            raise
    time.sleep(1)


def load_config() -> tuple[str, str]:
    """GitHub uses secrets (env vars); on a PC, fill in config.json instead."""
    webhook = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    user_id = os.environ.get("DISCORD_USER_ID", "").strip()
    cfg_file = Path(__file__).with_name("config.json")
    if not webhook and cfg_file.exists():
        cfg = json.loads(cfg_file.read_text())
        webhook = str(cfg.get("DISCORD_WEBHOOK_URL", "")).strip()
        user_id = str(cfg.get("DISCORD_USER_ID", "")).strip()
    return webhook, user_id


def main() -> int:
    webhook, user_id = load_config()
    if not webhook:
        print("DISCORD_WEBHOOK_URL is not set")
        return 1
    ping = f"<@{user_id}> " if user_id else ""
    mentions = {"users": [user_id]} if user_id else {"parse": []}

    first_run = not SEEN_FILE.exists()
    seen: dict = json.loads(SEEN_FILE.read_text()) if not first_run else {}

    found_any = False
    new_count = 0
    for agency, cfg in AGENCIES.items():
        try:
            ids = campaign_ids(cfg["url"])
        except Exception as e:
            print(f"[{agency}] could not load page: {e}")
            continue
        print(f"[{agency}] {len(ids)} campaigns on page")
        if ids:
            found_any = True
        known = set(seen.get(agency, []))
        fresh = [c for c in ids if c not in known]
        seen[agency] = sorted(known | set(ids))
        if first_run:
            continue  # first run only records what's already there

        for cid in reversed(fresh):  # oldest of the new ones first
            d = campaign_details(cid)
            if not brand_matches(d["brand"], cfg["brand_keys"]):
                print(f"[{agency}] skip {cid} (brand {d['brand']})")
                continue
            link = f"https://contentrewards.com/c/campaigns/{cid}"
            fields = []
            if d["rate"]:
                fields.append({"name": "Rate", "value": d["rate"], "inline": True})
            if d["budget"]:
                fields.append({"name": "Budget", "value": d["budget"], "inline": True})
            if d["status"]:
                fields.append({"name": "Status", "value": d["status"], "inline": True})
            post_discord(webhook, {
                "content": f"{ping}🚨 New **{agency}** campaign just dropped!",
                "allowed_mentions": mentions,
                "embeds": [{
                    "title": (d["name"] or "New campaign")[:250],
                    "url": link,
                    "color": cfg["color"],
                    "fields": fields,
                    "footer": {"text": f"{agency} • Content Rewards"},
                }],
            })
            new_count += 1
            print(f"[{agency}] NEW: {d['name']} {link}")

    if not found_any:
        print("No campaigns found on any page - the site layout may have changed.")
        return 1

    SEEN_FILE.write_text(json.dumps(seen, indent=1, sort_keys=True) + "\n")

    if first_run:
        total = sum(len(v) for v in seen.values())
        post_discord(webhook, {
            "content": (
                f"{ping}✅ Campaign watcher is live. Tracking {total} existing "
                f"ClipFarm + Reach campaigns. You'll get pinged here when a new one drops."
            ),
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
