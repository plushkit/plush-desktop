const fs = require('node:fs');
const path = require('node:path');

/**
 * Resolution order for every setting: environment variable, then
 * plush.config.json (in the app directory or the working directory), then the
 * defaults here.
 */
const DEFAULTS = {
  engine: {
    url: null,
    command: ['python3', '-m', 'plush_engine'],
    args: [],
    cwd: null,
    readyTimeoutMs: 60000,
    healthPath: '/api/object_info',
    pollIntervalMs: 400,
  },
  studio: {
    dir: null,
    port: 0,
  },
  window: {
    width: 1440,
    height: 900,
    background: '#0b0c10',
  },
};

function readConfigFile(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.PLUSH_CONFIG,
    path.join(process.cwd(), 'plush.config.json'),
    path.join(__dirname, '..', 'plush.config.json'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return { file: candidate, data: JSON.parse(fs.readFileSync(candidate, 'utf8')) };
      }
    } catch (error) {
      throw new Error(`Cannot read ${candidate}: ${error.message}`);
    }
  }
  return { file: null, data: {} };
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return null;
}

/** Finds the built studio: config, env, bundled copy, then the sibling repo. */
function resolveStudioDir(configured) {
  const appDir = path.join(__dirname, '..');
  return firstExisting([
    configured,
    process.env.PLUSH_STUDIO_DIR,
    path.join(appDir, 'studio-dist'),
    path.resolve(appDir, '..', 'plush-studio', 'dist'),
  ]);
}

function loadConfig(options = {}) {
  const { file, data } = readConfigFile(options.configPath);
  const config = {
    engine: { ...DEFAULTS.engine, ...(data.engine ?? {}) },
    studio: { ...DEFAULTS.studio, ...(data.studio ?? {}) },
    window: { ...DEFAULTS.window, ...(data.window ?? {}) },
    source: file,
  };

  if (process.env.PLUSH_ENGINE_URL) config.engine.url = process.env.PLUSH_ENGINE_URL;
  if (process.env.PLUSH_ENGINE_CMD) {
    config.engine.command = process.env.PLUSH_ENGINE_CMD.split(' ').filter(Boolean);
  }
  if (process.env.PLUSH_ENGINE_CWD) config.engine.cwd = process.env.PLUSH_ENGINE_CWD;
  if (process.env.PLUSH_ENGINE_TIMEOUT_MS) config.engine.readyTimeoutMs = Number(process.env.PLUSH_ENGINE_TIMEOUT_MS);
  if (process.env.PLUSH_STUDIO_PORT) config.studio.port = Number(process.env.PLUSH_STUDIO_PORT);

  config.studio.dir = resolveStudioDir(config.studio.dir);
  return config;
}

module.exports = { loadConfig, DEFAULTS, resolveStudioDir };
