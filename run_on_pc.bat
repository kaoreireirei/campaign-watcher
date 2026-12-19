@echo off
title Campaign Watcher (checks every 60s)
cd /d "%~dp0"
python campaign_watch.py --loop 60
pause
