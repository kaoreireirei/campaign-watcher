# ClipFarm + Reach Campaign Watcher

Every 10 minutes this checks the ClipFarm and Reach pages on Content Rewards
and pings you on Discord when a new campaign shows up. It runs free on GitHub,
so your PC can be off.

## Setup (about 5 minutes, easiest on PC)

### 1. Make a Discord webhook
1. In your Discord server, create a channel, for example `#new-campaigns`.
2. Channel settings (gear icon) > Integrations > Webhooks > New Webhook.
3. Click the webhook, then **Copy Webhook URL**. Don't share this link with anyone.

### 2. Get your Discord user ID (so it pings you)
1. Discord Settings > Advanced > turn on **Developer Mode**.
2. Right-click your name (or tap your profile on phone) > **Copy User ID**.

### 3. Put it on GitHub
1. Make a free account at github.com if you don't have one.
2. New repository > name it `campaign-watcher` > choose **Public** > Create.
   - Public is fine: your webhook stays hidden as a secret, and public repos get unlimited free run time.
   - If you choose Private, change `*/10` to `*/30` in `.github/workflows/watch.yml`, or you'll run out of free minutes.
3. Click **uploading an existing file** and drag in everything from this zip,
   including the `.github` folder. Commit.
   - If the `.github` folder won't upload, use Add file > Create new file, type
     `.github/workflows/watch.yml` as the name and paste in that file's contents.

### 4. Add your secrets
Repo > Settings > Secrets and variables > Actions > **New repository secret**:
- `DISCORD_WEBHOOK_URL` = the webhook link from step 1
- `DISCORD_USER_ID` = your user ID from step 2

### 5. Turn it on
Repo > **Actions** tab > enable workflows if asked > "Campaign watcher" > **Run workflow**.

On the first run you'll get one message: "Campaign watcher is live, tracking N campaigns".
After that you only get pinged for new campaigns.

## Faster pings: PC mode (optional)
GitHub checks every 5 minutes, but runs can start a few minutes late. For pings
within about a minute while your PC is on:
1. Install Python from python.org (tick "Add Python to PATH").
2. Open `config.json` and paste in your webhook link and user ID.
3. Double-click `run_on_pc.bat` and leave the window open (minimized is fine).

Never upload a filled-in `config.json` to GitHub. Upload it blank or leave it out.
Running both GitHub and PC mode is fine, but you may get some pings twice.

## Changing things
- **How often it checks:** edit the `cron` line in `.github/workflows/watch.yml`.
- **Add another agency:** add a line in `AGENCIES` at the top of `campaign_watch.py`
  with that agency's contentrewards.com page.
- **Stop it:** Actions tab > Campaign watcher > "..." > Disable workflow.

## If something breaks
If the run fails with "No campaigns found", Content Rewards probably changed
their page layout and the script needs an update. GitHub emails you when a run fails.
