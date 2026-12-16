# plush-desktop

The desktop shell for Plush: an Electron window that starts the engine, serves
the built studio from localhost with `/api` and `/ws` proxied to it, and opens
the canvas.

```bash
npm install
npm start                      # engine from plush.config.json, then the window
PLUSH_ENGINE_URL=http://127.0.0.1:8188 npm start    # attach to a running engine
```

## Why it exists

Two processes and a port is fine on a laptop you configured yourself, and wrong
for everyone else. This starts the engine, waits until it answers, serves the
studio from a local port, and proxies the API and the websocket to the engine.
Proxying instead of loading the engine's origin means the app works with any
engine, including one that sends no CORS headers, and the studio's relative API
paths just work.

## What it needs

- [plush-studio](https://github.com/plushkit/plush-studio) built once:
  `npm install && npm run build` there.
- An engine to point at: `plush-server` (or anything speaking its contract).

`npm install` pulls Electron; the app itself has no other dependency.

## Run it

```bash
# 1. the studio build
cd ../plush-studio && npm install && npm run build && cd -

# 2. the app
npm install
npm start
```

`plush.config.json` in this repo points the engine at the studio's mock server,
so the window comes up with a canvas and a demo registry without Python. That is
a harness, not the real engine. To run the real thing, either start
`plush-server` yourself and attach:

```bash
python -m plush_server --port 8188 &
PLUSH_ENGINE_URL=http://127.0.0.1:8188 npm start
```

or let the app start it for you:

```bash
PLUSH_ENGINE_CMD="python3 -m plush_server --port 8188" npm start
```

`npm run start:no-sandbox` passes `--no-sandbox`, which some Linux setups need.
`npm run screenshot` renders the window, writes `desktop-shot.png` and quits.

## Configuration

Every setting resolves in this order: environment variable, then
`plush.config.json` (in the app directory or the working directory, or the file
named by `PLUSH_CONFIG`), then the defaults in `electron/config.cjs`.

| key | env | default | meaning |
| --- | --- | --- | --- |
| `engine.url` | `PLUSH_ENGINE_URL` | none | attach to an engine already running |
| `engine.command` | `PLUSH_ENGINE_CMD` | `python3 -m plush_engine` | command to spawn when there is no `url` |
| `engine.args` | | `[]` | extra arguments for that command |
| `engine.cwd` | `PLUSH_ENGINE_CWD` | the working directory | where to spawn it |
| `engine.readyTimeoutMs` | `PLUSH_ENGINE_TIMEOUT_MS` | `60000` | how long to wait for it to answer |
| `engine.healthPath` | | `/api/object_info` | the path polled until it answers |
| `engine.port` | | `8188` | the port the spawned engine is expected on |
| `studio.dir` | `PLUSH_STUDIO_DIR` | discovered | the built studio |
| `studio.port` | `PLUSH_STUDIO_PORT` | `0` (any free port) | where the studio is served |
| `window.width` / `.height` | | `1440x900` | window size |
| `window.background` | | `#0b0c10` | background colour before the page paints |

The engine command default in `config.cjs` is `python3 -m plush_engine`, a name
no repo in this suite ships; `plush.config.json` overrides it, and so should you
(`PLUSH_ENGINE_CMD="python3 -m plush_server"`).

The studio directory is discovered in this order: `studio.dir`, then
`PLUSH_STUDIO_DIR`, then a bundled `studio-dist/`, then `../plush-studio/dist`.
If none of them holds an `index.html`, the app says so and quits.

## How it fits together

```
electron/main.cjs     the window, the menu, the boot order
electron/config.cjs   settings resolution and studio discovery
electron/engine.cjs   spawn the engine, poll it until it answers, stop it on quit
electron/proxy.cjs    serve the studio on localhost, proxy /api and /ws to the engine
electron/preload.cjs  exposes window.plushDesktop = {platform, versions}
```

`startEngine` returns `{url, child, stop()}`; `stop()` sends `SIGTERM` and then
`SIGKILL` after four seconds. The Engine menu has an item to open the engine in the browser and one to show
the engine output: the last forty lines it printed, which is where a failed
start explains itself.

The renderer runs with `contextIsolation: true`, `nodeIntegration: false` and
`sandbox: true`, and every `window.open` is sent to the system browser.

## Tests

```bash
npm test        # node --test test/*.test.mjs
```

The suite covers the studio server proxying `/api`, the websocket upgrade proxy,
engine spawn and readiness, the failure path when nothing comes up, and config
resolution. As of this commit the websocket case does not finish under Node 22
and the run stops there; the other cases pass, and the proxy itself is verified
against a live `plush-server` (`/ws` returns the `connected` and `queue_snapshot`
frames through it).

## The rest of the suite

| repo | what it is |
| --- | --- |
| [plush-studio](https://github.com/plushkit/plush-studio) | the canvas this serves |
| [plush-core](https://github.com/plushkit/plush-core) | the engine |
| [plush-server](https://github.com/plushkit/plush-server) | the engine's HTTP and websocket surface |
| [plush-cli](https://github.com/plushkit/plush-cli) | `plush serve`, `plush run` |
| [plush-sdk-python](https://github.com/plushkit/plush-sdk-python) | Python client |
| [plush-sdk-ts](https://github.com/plushkit/plush-sdk-ts) | TypeScript client |
| [plush-mcp](https://github.com/plushkit/plush-mcp) | MCP server for AI assistants |
| [plush-manager](https://github.com/plushkit/plush-manager) | node pack manager |
| [plush-templates](https://github.com/plushkit/plush-templates) | ten ready-made graphs |
| [plush-docs](https://github.com/plushkit/plush-docs) | documentation site |

## License

MIT. See [LICENSE](LICENSE).
