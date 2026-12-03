# Deckless Hold'em

No-Limit Texas Hold'em for a real table, with no cards and no chips. Everyone's phone holds their two hole cards, one screen in the middle shows the board and the stacks, and a small Node server shuffles, deals and runs the betting. A built-in chip counter turns a photo of real chips into a total, so a pile on the table can become a player's stack.

![The table screen on the flop: four players around the felt, the board in the middle](docs/table.png)

<p>
  <img src="docs/phone.png" width="260" alt="A player's phone: the flop, their two cards held up to peek, and Fold, Check and Bet buttons">
  &nbsp;
  <img src="docs/chips.png" width="260" alt="The chip counter: a $519 total with one stack per chip colour, and photo buttons">
</p>

## Features

- **Host a table** on any laptop, tablet or phone. Players join from their phones with a four-letter code, or a `/#CODE` link.
- **Your cards on your phone**: dealt face down, hold to peek, with a plain-English read of your hand.
- **Real no-limit rules**: minimum raises follow the last full raise, short all-ins don't reopen betting, uncalled bets come back, side pots, split pots with the odd chip left of the button, heads-up blinds, rebuys and optional rising blind levels with a pausable clock.
- **Host controls**: sit a player out, remove them, act for a phone that dropped (without seeing its cards), lock the table, and live standings with each player's net.
- **Pass-and-play**: one device passed around, runs entirely in the browser.
- **Chip counter**: set your chip colours and values, take photos, and Claude counts each colour. Low-confidence colours are flagged, unknown colours are reported, and every row can be fixed by hand. Without an API key the counter still works by hand.
- **Counted stacks at the table**: from the table menu, count a player's pile and use the total as their stack, or as their rebuy once they're out.
- **Reconnects**: refresh a phone or the table screen and carry on.
- Mobile first, light and dark themes, a four-colour deck option, no build step, and self-hosted fonts so it runs on a home network without internet.

## Architecture

```
  phones (player view)                      table screen (host view)
        |  join / act / show / rebuy              |  host / deal / act-for / admin
        |  WebSocket /ws                          |  WebSocket /ws
        v                                         v
 +---------------------------------- Node server ----------------------------------+
 |  server/lobby.js     one live table per code; who may send what; who sees what  |
 |    shared/table.js   table commands: deal, act, rebuy, set stack, blind clock... |
 |      shared/engine.js  NLHE rules, side pots, hand evaluator (no I/O, no DOM)    |
 |  server/chipcount.js POST /api/count-chips  ->  Anthropic Messages API (vision)  |
 +---------------------------------------------------------------------------------+
```

**The server is the dealer.** It shuffles with `crypto.randomInt` (Fisher-Yates) and keeps the deck. After every change it sends each connection its own view:

| Connection | Receives |
| --- | --- |
| A phone | The public table (board, stacks, bets, whose turn, legal bet sizes) plus `me.cards`, its own two cards only |
| The table screen | The game without the deck and without any phone player's cards. Players seated on that device itself keep their cards, since they use that screen |
| Everyone, after showdown | Cards of hands that were shown. Mucked hands never leave the server |

The tests check this on every message each socket receives (see [Tests](#tests)). Phones get a random 128-bit reconnect token for their seat, and the host gets one for the table, so a refresh picks up the same seat and cards while nobody else can claim them by typing the same name.

**Same rules everywhere.** `shared/engine.js` and `shared/table.js` are plain scripts that load both in Node and in the browser. The server runs them for online tables, and pass-and-play runs the same code locally.

**Hand evaluator.** Every 5-card subset of the 7 cards (21 of them) is scored as category plus tie-breaking ranks packed into one number, so comparing hands is comparing numbers. It handles the wheel (A-2-3-4-5), kickers, board-plays ties, and names the hand ("Full house, kings over fives").

**Betting and side pots.** Each seat tracks what it has put in this street and in the hand. The engine keeps the size of the last full raise, and remembers the bet level each player last acted at, so an all-in for less than a full raise doesn't reopen betting for players who already acted. At showdown any uncalled excess is returned, then pots are layered at each distinct all-in level among players still in. Folded chips stay in the pots they reached. Each pot goes to the best eligible hand, with odd chips going to the first winner left of the button.

**Chip counting.** The browser shrinks the photo to at most 1600 px and sends it, with the chip colours, to `POST /api/count-chips`. The server sends one image block plus a prompt that names every colour to the Messages API, reads only the text blocks of the reply, and pulls out the JSON forgivingly (code fences, chatter, trailing commas, colour synonyms like navy for blue). A per-address limit of 12 photos a minute protects the key.

### Project layout

```
server/
  index.js        entry point: reads .env, starts HTTP + WebSocket server
  app.js          Express app, /ws, /api/config, /api/count-chips, heartbeat
  lobby.js        live tables: roles, commands, per-connection views
  chipcount.js    Anthropic Messages API call and reply parsing
shared/           loaded by both the server and the browser
  engine.js       No-Limit Hold'em rules, side pots, evaluator
  table.js        table commands, setup validation, blind clock
  chiplogic.js    chip-count prompt and parser
public/           the client: vanilla JS, no build step
  index.html  styles.css  fonts.css  app.js  chips.js
test/             node:test suites
scripts/screenshots.mjs   browser smoke test that writes docs/*.png
```

## Run locally

Requires Node 20 or newer.

```bash
npm install && npm start
```

Open http://localhost:3000 on the computer that will be the table. Phones on the same Wi-Fi open `http://<that computer's local IP>:3000`, tap **Join a table** and type the code.

To turn on photo chip counting, copy `.env.example` to `.env` and add your Anthropic API key, then restart.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on (the Docker image uses `8080`). |
| `ANTHROPIC_API_KEY` | none | Turns on photo chip counting. Without it the counter says photo counting is off and manual counting still works. |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Claude model for counting. `claude-sonnet-5-5` is faster and cheaper. |
| `TRUST_PROXY` | none | Set to `1` behind one reverse proxy (Render, Fly.io) so the chip-count rate limit sees real client addresses. |

Real environment variables take precedence over `.env`. `.env` is git-ignored; never commit a key.

## Deploy

The included `Dockerfile` builds a small production image that listens on `8080`:

```bash
docker build -t deckless . && docker run -p 3000:8080 -e ANTHROPIC_API_KEY=sk-ant-... deckless
```

**Fly.io**, from the repo folder, in one line:

```bash
fly launch --now --ha=false --internal-port 8080 --env TRUST_PROXY=1 --secret ANTHROPIC_API_KEY=sk-ant-...
```

`--ha=false` keeps it to one machine, which matters because live tables are held in memory (see below).

**Render**: New, then Web Service, connect the repo, choose the Docker runtime, and add `ANTHROPIC_API_KEY` and `TRUST_PROXY=1` as environment variables. Render provides `PORT`, and the server listens on it.

Both platforms serve over HTTPS, and the client switches to `wss://` on its own. Health checks can use `GET /healthz`.

## Tests

```bash
npm test
```

Runs 42 `node:test` tests with no network and no API key:

- **Engine** (`test/engine.test.js`): every hand category and its name, kickers and ties, blinds and button movement (including heads-up), minimum raises, short all-ins that do and don't reopen betting, three-way side pots with an uncalled bet returned, split pots and the odd chip, a full four-player hand, counted stacks and rebuys, and 2,000 random hands checking that chips are conserved and someone can always act.
- **Server and rooms** (`test/server.test.js`): a real server on a random port with real WebSocket clients. Two phones play a hand to showdown, and every message each phone and the host received is checked: a phone only ever gets its own cards, others' cards only appear after the hand ends and only if shown, mucked cards reach no one, and the host never gets the deck. Also covers reconnecting by token, name squatting, cards for seats on the host device, host-only commands, locking, removing, ending, bad messages, the static client and the chip-count endpoint with a stubbed API.
- **Chip counting** (`test/chipcount.test.js`, `test/chiplogic.test.js`): image validation, the request sent to the Messages API, reading replies that contain thinking blocks, code fences, chatter or refusals, mapping API errors, and the forgiving JSON parser.
- **Table commands** (`test/table.test.js`): setup validation, commands by seat id, and the blind clock.

A browser smoke test drives the whole app in headless Chromium (a host, four phones, a full hand, a counted stack, the chip counter's photo flow with a stand-in for the API, and a pass-and-play hand), fails on any console error, and regenerates the screenshots in `docs/`:

```bash
npx playwright install chromium   # once
npm run screenshots               # or CHROME_PATH=/path/to/chrome npm run screenshots
```

## Limits

- Live tables are held in memory. Restarting the server ends them, and the app runs as a single instance.
- There are no accounts. Seats and tables are claimed with tokens kept in the browser's local storage.
- Photo counts are a starting point: Claude can miss chips in tall or partly hidden stacks, so check the flagged rows.
- It's for friendly games. There is no real-money handling.

## Credits

Card faces are drawn with CSS and Unicode suit symbols; there is no third-party artwork. Fonts are Big Shoulders Display and Instrument Sans (SIL Open Font License 1.1), served from the Fontsource packages. Deckless started as two prototypes built with Claude, a card table and a chip counter, combined here into one app.

## License

[MIT](LICENSE) © 2026 Andrew Johnson
