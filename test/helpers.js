'use strict';
const net = require('node:net');
const path = require('node:path');

const Spawnpoint = require('spawnpoint');

const fixtureDir = path.join(__dirname, 'fixture');
const appConfigFile = path.join(fixtureDir, 'app.js');
// errors thrown by a test's `configure` callback, reported once setup settles
const configureErrors = new WeakMap();

const getFreePort = function() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
};

// Builds the fixture app without starting it. `configure` runs once every config source
// has been merged but before the plugin boots, so tests can adjust `app.config.express`
// (and stub logging) without needing a fixture folder per scenario.
const createApp = function(configure) {
	// spawnpoint builds `app.config` on top of the required config module itself, so without
	// a fresh copy every app in this process would share (and leak) the same config object
	delete require.cache[appConfigFile];
	const app = new Spawnpoint({ cwd: fixtureDir, configFile: '/app.js' });
	app.once('app.setup.done', () => {
		if (!configure) {
			return;
		}
		// spawnpoint has already queued the plugin boot, so throwing here would not stop the
		// server from starting. Keep the error for `setupApp`, which closes it and rejects.
		try {
			configure(app.config.express, app);
		} catch (err) {
			configureErrors.set(app, err);
		}
	});
	return app;
};

// Runs the synchronous config steps of `app.setup()` without booting any plugin, so the
// loaded config can be inspected and the plugin can be invoked directly.
const loadApp = function() {
	const app = createApp();
	app.setupJSONHandler();
	app.initConfig();
	app.initCodes();
	app.initRegistry();
	app.loadPlugins();
	app.loadConfig();
	app.loadCodes();
	return app;
};

// Closes whatever server the plugin created, without going through `app.stop`. Safe to call
// more than once and after a graceful stop, so tests can register it as a cleanup fallback.
const forceClose = function(app) {
	const server = app?.[app.config?.express?.namespace?.httpServer];
	if (!server) {
		return;
	}
	server.closeAllConnections();
	if (server.listening) {
		server.close();
	}
};

// Runs `app.setup()`. If setup fails, a `configure` callback throws, or setup never completes
// (the plugin only logs listen errors), any server it created is closed and the promise
// rejects with the original error, so the failure is reported instead of hanging the run.
const setupApp = function(app, timeout = 5000) {
	return new Promise((resolve, reject) => {
		let timer = null;
		let settled = false;
		const fail = function(err) {
			clearTimeout(timer);
			// also reached by a setup that completes after the timeout, closing its late server
			forceClose(app);
			if (!settled) {
				settled = true;
				reject(configureErrors.get(app) || err);
			}
		};
		timer = setTimeout(() => fail(new Error('app did not finish setup')), timeout);
		// on a failed setup spawnpoint emits `app.exit`, which calls `process.exit()`
		app.once('app.setup.done', () => {
			app.removeAllListeners('app.exit');
		});
		try {
			app.setup((err) => {
				if (err || settled || configureErrors.has(app)) {
					return fail(err);
				}
				clearTimeout(timer);
				settled = true;
				return resolve(app);
			});
		} catch (err) {
			fail(err);
		}
	});
};

// Starts the fixture app on a port picked by the OS when it binds, so there is no window for
// another process to take it. The plugin skips a numeric `0` as "no port", but the string
// passes that check and Node still treats it as port 0.
const startApp = function(configure) {
	const app = createApp((config, instance) => {
		config.port = '0';
		if (configure) {
			configure(config, instance);
		}
	});
	return setupApp(app);
};

// Runs spawnpoint's own graceful shutdown. `app.exit` would call `process.exit()`, so its
// listeners are swapped for one that resolves once express has deregistered. If that never
// happens the server is closed forcefully, so a regression fails the run instead of hanging it.
const stopApp = function(app, timeout = 2000) {
	// nothing to stop when the app never started, e.g. a failed `before` hook
	if (!app) {
		return Promise.resolve();
	}
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			forceClose(app);
			reject(new Error('express did not shut down gracefully'));
		}, timeout);
		app.removeAllListeners('app.exit');
		app.once('app.exit', () => {
			clearTimeout(timer);
			resolve();
		});
		app.emit('app.stop');
	});
};

const baseUrl = function(app) {
	return `http://127.0.0.1:${app.httpServer.address().port}`;
};

const request = async function(app, urlPath, options = {}) {
	const init = { method: options.method || 'GET', headers: options.headers || {} };
	if (options.body !== undefined) {
		init.headers['content-type'] = 'application/json';
		init.body = JSON.stringify(options.body);
	}
	const res = await fetch(baseUrl(app) + urlPath, init);
	const text = await res.text();
	let body = text;
	if ((res.headers.get('content-type') || '').includes('application/json')) {
		body = JSON.parse(text);
	}
	return { status: res.status, headers: res.headers, body };
};

// Replaces a spawnpoint logger with one that records its formatted arguments. The
// loggers return the app so chained calls such as `app.error(...).debug(...)` keep working.
const captureLogs = function(app, levels = ['info', 'warn', 'error', 'debug']) {
	const logs = {};
	for (const level of levels) {
		logs[level] = [];
		app[level] = function(...args) {
			logs[level].push(args);
			return app;
		};
	}
	return logs;
};

module.exports = {
	baseUrl,
	captureLogs,
	createApp,
	fixtureDir,
	forceClose,
	getFreePort,
	loadApp,
	request,
	setupApp,
	startApp,
	stopApp,
};
