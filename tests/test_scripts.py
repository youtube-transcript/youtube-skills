"""Tests of the Python scripts inside the skills. No network. Run with `npm test`."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SKILLS = Path(__file__).resolve().parent.parent / "skills"


def load(rel):
    spec = importlib.util.spec_from_file_location(Path(rel).stem, SKILLS / rel)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


monitor = load("youtube-channel-monitor/scripts/check_channel.py")
subs = load("youtube-subtitle-translator/scripts/subs.py")

UID = "UCAuUUnT6oDeKwE6v1NGQxug"
FEED = """<?xml version="1.0"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>TED</title>
 <entry><yt:videoId>old00000001</yt:videoId><title>Old</title><published>2026-12-01T00:00:00+00:00</published></entry>
 <entry><yt:videoId>new00000001</yt:videoId><title>A &amp; B</title><published>2026-12-20T00:00:00+00:00</published>
  <media:group><media:community><media:statistics views="12"/></media:community></media:group></entry>
</feed>"""


class ChannelMonitor(unittest.TestCase):
    def test_reads_the_feed_newest_first(self):
        name, videos = monitor.parse_feed(FEED)
        self.assertEqual(name, "TED")
        self.assertEqual([v["title"] for v in videos], ["A & B", "Old"])
        self.assertEqual([v["views"] for v in videos], [12, None])

    def test_lists_only_what_is_new(self):
        _, videos = monitor.parse_feed(FEED)
        first = monitor.compare(videos, None)
        self.assertTrue(first["firstRun"])
        self.assertEqual(len(first["new"]), 2)
        later = monitor.compare(videos, ["old00000001"])
        self.assertEqual([v["id"] for v in later["new"]], ["new00000001"])
        self.assertFalse(later["mayHaveMissed"])
        self.assertTrue(monitor.compare(videos, ["gone0000001"])["mayHaveMissed"])

    def test_knows_ids_without_a_request(self):
        for value in (UID, f"https://www.youtube.com/channel/{UID}/videos", f"youtube.com/channel/{UID}?x=1"):
            self.assertEqual(monitor.channel_id(value), UID)
        for value in ("https://example.com/@TED", "TED", "-o"):
            with self.assertRaises(monitor.CheckError):
                monitor.channel_id(value)

    def test_refuses_a_document_type(self):
        with self.assertRaises(monitor.CheckError):
            monitor.parse_feed("<!DOCTYPE x><feed/>")


SRT = "\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\nHello\r\nthere\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\n\r\n3\r\n00:00:03,000 --> 00:00:04,000\r\n1984\r\n"
VTT = "WEBVTT\n\nNOTE a --> b is not a cue\n\nintro\n00:01.000 --> 00:02.000 align:start\nHello\n"


class Subtitles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def split(self, text, suffix, size=60):
        source = self.dir / f"in.{suffix}"
        source.write_bytes(text.encode())
        subs.split(source, self.dir / "work", size)
        return source, sorted((self.dir / "work").glob("*.json"))

    def answer(self, part, change=lambda items: items):
        items = [{"id": i["id"], "text": f"<{i['text']}>"} for i in json.loads(part.read_text())]
        part.with_suffix(".out.json").write_text(json.dumps(change(items)))

    def test_srt_keeps_numbers_times_and_empty_cues(self):
        source, parts = self.split(SRT, "srt", size=1)
        self.assertEqual(len(parts), 2)
        for part in parts:
            self.answer(part)
        subs.merge(source, self.dir / "work", self.dir / "out.srt")
        self.assertEqual(
            (self.dir / "out.srt").read_text(),
            "1\n00:00:01,000 --> 00:00:02,000\n<Hello\nthere>\n\n2\n00:00:02,000 --> 00:00:03,000\n\n"
            "3\n00:00:03,000 --> 00:00:04,000\n<1984>\n",
        )

    def test_vtt_keeps_header_notes_names_and_settings(self):
        source, parts = self.split(VTT, "vtt")
        self.answer(parts[0])
        subs.merge(source, self.dir / "work", self.dir / "out.vtt")
        self.assertEqual((self.dir / "out.vtt").read_text(), VTT.replace("Hello", "<Hello>"))

    def test_refuses_missing_doubled_and_empty_cues(self):
        source, parts = self.split(SRT, "srt")
        wrong = {
            "cues not translated": lambda items: items[:1],
            "appears twice": lambda items: items + items[:1],
            "is empty": lambda items: [{**items[0], "text": " "}, items[1]],
            "unknown id": lambda items: items + [{"id": 9, "text": "x"}],
        }
        for message, change in wrong.items():
            self.answer(parts[0], change)
            with self.assertRaises(SystemExit) as stopped:
                subs.merge(source, self.dir / "work", self.dir / "out.srt")
            self.assertIn(message, str(stopped.exception))
        self.assertFalse((self.dir / "out.srt").exists())


if __name__ == "__main__":
    unittest.main()
