'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { after, before, describe, it } = require('node:test');

const helmet = require('helmet');
const joi = require('joi');

const defaultCodes = require('../codes/server.json');
const plugin = require('../spawnpoint-express.js');
const {
	createApp,
	loadApp,
	request,
	setupApp,
	startApp,
	stopApp,
} = require('./helpers.js');

describe('plugin registration', () => {
	it('registers as a spawnpoint plugin that boots with a callback', () => {
		assert.equal(plugin.name, 'Express');
		assert.equal(plugin.namespace, 'express');
		assert.equal(plugin.callback, true);
		assert.equal(plugin.dir, path.join(__dirname, '..'));
		assert.equal(typeof plugin.exports, 'function');
	});

	it('is loaded by spawnpoint under the express namespace', () => {
		const app = loadApp();
		assert.ok(app.plugins.express);
		assert.equal(app.plugins.express.name, 'Express');
		assert.deepEqual(app.config.plugins.map(item => item.namespace), ['express']);
	});
});

describe('plugin config', () => {
	it('merges the app config over the plugin defaults', () => {
		const config = loadApp().config.express;

		// from test/fixture/config/express.json
		assert.equal(config.host, '127.0.0.1');
		assert.equal(config.logRequests, false);
		assert.deepEqual(config.static, { './public': {} });
		assert.deepEqual(config.bodyParser, { json: {} });

		// from the plugin's config/express.json
		assert.equal(config.port, undefined);
		assert.equal(config.handleError, true);
		assert.equal(config.https, false);
		assert.equal(config.waitForReady, true);
		assert.deepEqual(config.namespace, { server: 'server', httpServer: 'httpServer' });
		assert.deepEqual(config.validation, {
			dataTypes: ['body', 'query', 'params'],
			options: {
				allowUnknown: true,
				stripUnknown: true,
				abortEarly: false,
			},
		});
		assert.deepEqual(config.hoist, { joi: true, helmet: false });
	});

	it('registers every plugin response code next to the app codes', () => {
		const app = loadApp();
		for (const [code, message] of Object.entries(defaultCodes)) {
			assert.equal(app.codes[code], message, code);
		}
		assert.equal(app.codes['test.not_found'], 'Thing not found.');
	});

	it('throws when there is no port, host, or file to listen on', () => {
		const app = loadApp();
		assert.throws(() => app.plugins.express.exports(app, () => {}), {
			message: 'No port, host, or file set to listen',
		});
	});
});

describe('express app', () => {
	let app = null;
	before(async () => {
		app = await startApp();
	});
	after(() => stopApp(app));

	it('hoists the express app and its http server onto the spawnpoint app', () => {
		assert.equal(typeof app.server, 'function');
		assert.equal(typeof app.server.use, 'function');
		assert.ok(app.httpServer instanceof http.Server);
		assert.ok(app.httpServer.listening);
		assert.ok(app.httpServer.listeners('request').includes(app.server));
	});

	it('registers express with the spawnpoint lifecycle', () => {
		assert.ok(app.register.includes('express'));
		assert.equal(app.status.running, true);
	});

	it('does not advertise express in the x-powered-by header', async () => {
		assert.equal(app.server.enabled('x-powered-by'), false);
		const res = await request(app, '/success');
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('x-powered-by'), null);
	});
});

describe('library hoisting', () => {
	it('hoists joi but not helmet by default', async (ctx) => {
		const app = await startApp();
		ctx.after(() => stopApp(app));
		assert.equal(app.joi, joi);
		assert.equal(app.helmet, undefined);
	});

	it('hoists helmet when enabled', async (ctx) => {
		const app = await startApp((config) => {
			config.hoist.helmet = true;
		});
		ctx.after(() => stopApp(app));
		assert.equal(app.helmet, helmet);
	});

	it('keeps a library the app already provides', async (ctx) => {
		const ownHelmet = { own: true };
		const app = await startApp((config, instance) => {
			config.hoist.helmet = true;
			instance.helmet = ownHelmet;
		});
		ctx.after(() => stopApp(app));
		assert.equal(app.helmet, ownHelmet);
	});
});

describe('custom namespaces', () => {
	it('hoists the express app and http server under the configured names', async (ctx) => {
		const app = createApp((config) => {
			config.port = '0';
			config.namespace = { server: 'api', httpServer: 'apiServer' };
		});
		// the shared route fixtures are written against `app.server`
		app.once('app.setup.loadErrorMap', () => {
			app.config.autoload = app.config.autoload.filter(job => job.name === 'middleware');
		});
		await setupApp(app);
		ctx.after(() => stopApp(app));

		assert.equal(app.server, undefined);
		assert.equal(app.httpServer, undefined);
		assert.equal(typeof app.api.use, 'function');
		assert.ok(app.apiServer instanceof http.Server);

		const res = await fetch(`http://127.0.0.1:${app.apiServer.address().port}/scoped/hello`);
		assert.equal(res.status, 200);
		assert.equal(await res.text(), 'hello');
		// registered through `express.middleware.api`
		assert.equal(res.headers.get('x-test-namespaced'), 'yes');
	});
});
