const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { loadConfig } = require('./config.cjs');
const { startEngine, freePort, recentOutput } = require('./engine.cjs');
const { createStudioServer } = require('./proxy.cjs');

/**
 * Plush desktop: start the engine, serve the studio from localhost with /api and
 * /ws proxied to the engine, then open the window.
 *
 *   npm start                       engine from plush.config.json
 *   PLUSH_ENGINE_URL=... npm start  attach to an engine that is already running
 *   npm start -- --screenshot=x.png render, capture the window, quit
 */

const argv = process.argv.slice(2);
const screenshotArg = argv.find((item) => item.startsWith('--screenshot'));

if (process.env.PLUSH_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox');
}

let mainWindow = null;
let engine = null;
let studio = null;
let quitting = false;

function log(line) {
  process.stdout.write(`[plush] ${line}\n`);
}

function createWindow(config) {
  const window = new BrowserWindow({
    width: config.window.width,
    height: config.window.height,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: config.window.background,
    show: false,
    title: 'Plush Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  return window;
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    {
      label: 'Engine',
      submenu: [
        {
          label: 'Open engine in the browser',
          click: () => {
            if (engine) shell.openExternal(engine.url);
          },
        },
        {
          label: 'Show engine output',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: 'Engine output',
              message: 'The last lines the engine printed',
              detail: recentOutput() || 'Nothing yet.',
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function boot() {
  const config = loadConfig();
  log(`config: ${config.source ?? 'defaults'}`);

  if (!config.studio.dir) {
    dialog.showErrorBox(
      'Studio build not found',
      'Build the studio first (npm run build in plush-studio), or set studio.dir in plush.config.json to its dist folder.',
    );
    app.quit();
    return;
  }
  log(`studio: ${config.studio.dir}`);

  try {
    engine = await startEngine(config, { log });
    log(`engine ready at ${engine.url}`);
  } catch (error) {
    dialog.showErrorBox('Plush could not start', error.message);
    app.quit();
    return;
  }

  const port = config.studio.port || (await freePort());
  studio = await createStudioServer({ studioDir: config.studio.dir, engineUrl: engine.url, port });
  log(`studio served at ${studio.url}`);

  mainWindow = createWindow(config);
  buildMenu();
  await mainWindow.loadURL(studio.url);

  if (screenshotArg) {
    const target = screenshotArg.includes('=') ? screenshotArg.split('=').slice(1).join('=') : path.join(process.cwd(), 'desktop-shot.png');
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(target, image.toPNG());
    log(`wrote ${target}`);
    app.quit();
  }
}

app.whenReady().then(boot);

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', async (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  try {
    await studio?.close();
  } catch {
    /* ignore */
  }
  engine?.stop();
  app.exit(0);
});

process.on('uncaughtException', (error) => {
  log(`uncaught: ${error.stack ?? error.message}`);
});
