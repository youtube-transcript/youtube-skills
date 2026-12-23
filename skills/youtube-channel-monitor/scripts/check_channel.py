#!/usr/bin/env python3
"""List what YouTube channels uploaded since the last check, from YouTube's public feed.

Usage: check_channel.py [--peek] [--state FILE] CHANNEL [CHANNEL ...]
CHANNEL is a @handle, a channel id (UC...) or a channel link. Needs curl; no API key.
Prints one JSON object per channel. Exit code 1 when a channel failed.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import quote, unquote

FEED = "https://www.youtube.com/feeds/videos.xml?channel_id="
CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{22}")
REMEMBER = 200
NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}


class CheckError(Exception):
    pass


def fetch(url):
    """The page as text. YouTube's feed answers 5xx now and then, so those are tried again."""
    for attempt in range(4):
        if attempt:
            time.sleep(2 * attempt)
        # The cookie answers the consent page that European addresses get instead of the channel.
        done = subprocess.run(
            ["curl", "-sSL", "--max-time", "20", "-b", "SOCS=CAI", "-w", "\n%{http_code}", url],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if done.returncode:
            error = done.stderr.strip() or "curl failed"
            continue
        body, _, status = done.stdout.rpartition("\n")
        if status == "200":
            return body
        error = f"YouTube answered HTTP {status}"
        if status == "404":
            raise CheckError("no such channel")
    raise CheckError(error)


def channel_id(value):
    """The UC... id of a @handle, an id or a channel link."""
    text = unquote(value.strip())
    path = re.sub(r"^(https?://)?((www|m)\.)?youtube\.com/", "", text)
    direct = re.fullmatch(rf"(?:channel/)?({CHANNEL_ID.pattern})(?:[/?#].*)?", path)
    if direct:
        return direct[1]
    named = re.match(r"(@[^/?#\s]+|(?:c|user)/[^/?#\s]+)", path)
    if not named:
        raise CheckError("not a @handle, channel id or channel link")
    page = fetch("https://www.youtube.com/" + quote(named[1], safe="@/"))
    found = re.search(rf"channel_id=({CHANNEL_ID.pattern})", page)
    if not found:
        raise CheckError("no channel id on the channel's page")
    return found[1]


def parse_feed(xml):
    if "<!DOCTYPE" in xml:
        raise CheckError("unexpected feed")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as error:
        raise CheckError("unreadable feed") from error
    videos = []
    for entry in root.findall("atom:entry", NS):
        video_id = entry.findtext("yt:videoId", "", NS)
        stats = entry.find("media:group/media:community/media:statistics", NS)
        videos.append(
            {
                "id": video_id,
                "title": entry.findtext("atom:title", "", NS),
                "url": f"https://www.youtube.com/watch?v={video_id}",
                "published": entry.findtext("atom:published", "", NS),
                "views": int(stats.get("views", 0)) if stats is not None else None,
            }
        )
    videos.sort(key=lambda video: video["published"], reverse=True)
    return root.findtext("atom:title", "", NS), videos


def compare(videos, seen):
    """What is new against the ids seen before (None on the first run)."""
    new = [video for video in videos if video["id"] not in (seen or [])]
    return {
        "firstRun": seen is None,
        "mayHaveMissed": bool(seen) and bool(videos) and len(new) == len(videos),
        "new": new,
    }


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def save(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    part.write_text(json.dumps(state, indent=1), encoding="utf-8")
    os.replace(part, path)


def main():
    parser = argparse.ArgumentParser(description="List new uploads of YouTube channels.")
    parser.add_argument("channels", nargs="+", metavar="CHANNEL")
    parser.add_argument("--peek", action="store_true", help="show without remembering")
    parser.add_argument(
        "--state", type=Path, default=Path.home() / ".local/state/youtube-channel-monitor.json"
    )
    args = parser.parse_args()
    state = load(args.state)
    failed = False
    for value in args.channels:
        try:
            uid = channel_id(value)
            name, videos = parse_feed(fetch(FEED + uid))
        except CheckError as error:
            failed = True
            print(json.dumps({"channel": value, "error": str(error)}, ensure_ascii=False))
            continue
        seen = state.get(uid)
        print(json.dumps({"channel": name, "channelId": uid, **compare(videos, seen)}, ensure_ascii=False))
        if not args.peek:
            ids = [video["id"] for video in videos]
            state[uid] = (ids + [old for old in seen or [] if old not in ids])[:REMEMBER]
            save(args.state, state)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
