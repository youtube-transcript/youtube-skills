# youtube-skills

Agent Skills that let Claude Code, Codex, Cursor, Gemini CLI and other coding agents get YouTube transcripts and subtitles through [YouTubeTranscript.net](https://youtubetranscript.net).

Paste a YouTube link, ask for the transcript, and the agent does the rest: it uses the YouTubeTranscript.net MCP tools when they are connected and falls back to the REST API with `curl` and your API key when they are not.

Each skill is a plain `SKILL.md` ([Agent Skills format](https://agentskills.io)), so it loads in any agent that supports the format. More at <https://youtubetranscript.net/skills>.

## Skills

| Skill | What it does | API endpoints |
|---|---|---|
| [`youtube-transcript`](skills/youtube-transcript/SKILL.md) | Transcript of one YouTube video or Short, with or without timestamps, in a chosen caption language. Falls back to transcribing the audio when a video has no captions. Also video details. | `POST /v1/transcript`, `GET /v1/transcript/job/{id}`, `GET /v1/transcript/info` |
| [`youtube-subtitles`](skills/youtube-subtitles/SKILL.md) | Subtitles as a file: SRT, VTT, TXT, Markdown or JSON. | `POST /v1/transcript`, `GET /v1/transcript/job/{id}`, `GET /v1/library/transcripts/youtube/{id}/download` |
| [`youtube-playlist-transcripts`](skills/youtube-playlist-transcripts/SKILL.md) | A whole playlist, a channel or a list of videos in one batch (up to 1,000 videos, needs a bought credit pack), exported as ZIP, CSV or a single file. | `POST /v1/batch`, `GET /v1/batch/{id}`, `GET /v1/batch/{id}/export`, `POST /v1/batch/{id}/stop`, `POST /v1/batch/{id}/retry`, `GET /v1/usage` |
| [`youtube-transcript-account`](skills/youtube-transcript-account/SKILL.md) | Credits and limits, plus the library of transcripts you already fetched: list, reread for free, delete. | `GET /v1/usage`, `GET /v1/library/transcripts`, `GET` and `DELETE /v1/library/transcripts/youtube/{id}` |

## Install

### Any agent: `npx skills`

```sh
npx skills add youtube-transcript/youtube-skills
```

The [skills.sh](https://skills.sh) installer asks which agents to install into (Claude Code, Codex, Cursor, Gemini CLI, and more). Add `-g` to install for your user instead of the current project, or `--skill youtube-transcript` to install a single skill.

### Claude Code plugin marketplace

```text
/plugin marketplace add youtube-transcript/youtube-skills
/plugin install youtube-skills@youtube-transcript
```

The skills then appear as `/youtube-skills:youtube-transcript` and so on, and Claude loads them on its own when you paste a YouTube link.

### Manual

```sh
git clone https://github.com/youtube-transcript/youtube-skills.git
mkdir -p ~/.claude/skills
cp -R youtube-skills/skills/* ~/.claude/skills/
```

For a single project, copy into `.claude/skills/` inside the project instead. For other agents, copy the folders under `skills/` into that agent's skills directory.

## Set up the API key

The REST fallback needs an API key.

1. Create a key at <https://youtubetranscript.net/account/api-keys>.
2. Export it where your agent runs, for example in your shell profile:

```sh
export YTT_API_KEY="ytt_..."
```

Keep the key out of chats, commits and logs. The skills read it from the environment and never print it.

Requests spend the same credits as the website: every account gets 3 free credits a day, one credit covers up to 5 minutes of video, and credit packs add more ([pricing](https://youtubetranscript.net/pricing)). Batches need an account that has bought a pack. The skills tell your agent to say what a request will cost before spending more than 10 credits on one video.

## MCP server (optional)

If the YouTubeTranscript.net MCP server is connected to your agent, the skills call its tools first (`get_transcript`, `get_video_info`, `list_transcripts`, `download_transcript`, `create_batch`, `get_batch`, `export_batch`, `get_usage`). Without it, the same skills run `curl` against `https://api.youtubetranscript.net`. Both paths use the same account and credits.

Connect it in Claude Code with [`@youtubetranscript/mcp`](https://www.npmjs.com/package/@youtubetranscript/mcp):

```sh
claude mcp add youtubetranscript --env YTT_API_KEY=ytt_... -- npx -y @youtubetranscript/mcp
```

Other clients: see <https://youtubetranscript.net/mcp> or the [MCP server repository](https://github.com/youtube-transcript/youtubetranscript-mcp).

## Try it

- "Get the transcript of https://www.youtube.com/watch?v=jNQXAC9IVRw"
- "Download English subtitles for this video as an SRT file"
- "Transcribe the first 20 videos of this playlist and save them as text files"
- "How many credits do I have left?"

The agent can also work with the text it gets back, for example by summarizing or quoting it. That is the agent's own work; the skills only fetch the transcript.

## Development

Requirements: Node.js 18 or newer. No dependencies.

```sh
npm test
```

The check parses every `SKILL.md` frontmatter (name equals the folder name, description at most 1024 characters), validates `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, and checks every `curl` example in the skills against `scripts/api-surface.json`: paths, methods, query parameters, headers and request body fields. `api-surface.json` is a subset of <https://api.youtubetranscript.net/openapi.json>; regenerate it when the API changes.

It also checks the ClawHub metadata in each frontmatter: `YTT_API_KEY` and `YTT_BASE_URL` are declared as optional environment variables (the MCP route needs neither), and there is no `license` key, because ClawHub publishes every skill under MIT-0.

### Publishing to ClawHub

Every push to `main` that changes `skills/` runs `.github/workflows/clawhub.yml`, which publishes the new or changed skills to [ClawHub](https://clawhub.ai) with `clawhub sync` and bumps their patch version. It needs the `CLAWHUB_TOKEN` repository secret and the `CLAWHUB_OWNER` repository variable (the ClawHub organization handle). Run it by hand from the Actions tab to publish without a change.

## License

[MIT](LICENSE)
