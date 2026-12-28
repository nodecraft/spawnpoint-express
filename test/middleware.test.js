'use strict';
const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');

const {
	baseUrl,
	captureLogs,
	request,
	startApp,
	stopApp,
} = require('./helpers.js');

describe('express.middleware events', () => {
	let app = null;
	before(async () => {
		app = await startApp();
	});
	after(() => stopApp(app));

	it('mounts middleware for every request', async () => {
		const res = await request(app, '/success');
		assert.equal(res.headers.get('x-test-global'), 'yes');
	});

	it('mounts middleware on a path', async () => {
		const scoped = await request(app, '/scoped/hello');
		assert.equal(scoped.body, 'hello');
		assert.equal(scoped.headers.get('x-test-scoped'), 'yes');

		const other = await request(app, '/success');
		assert.equal(other.headers.get('x-test-scoped'), null);
	});

	it('mounts middleware through the namespaced event', async () => {
		const res = await request(app, '/success');
		assert.equal(res.headers.get('x-test-namespaced'), 'yes');
	});
});

describe('body parsers', () => {
	it('enables every configured body-parser method', async (ctx) => {
		let logs = null;
		const app = await startApp((config, instance) => {
			config.bodyParser.urlencoded = { extended: false };
			logs = captureLogs(instance, ['info']);
		});
		ctx.after(() => stopApp(app));

		assert.deepEqual(logs.info.filter(args => args[0] === 'Enabling body parser: %s.'), [
			['Enabling body parser: %s.', 'json'],
			['Enabling body parser: %s.', 'urlencoded'],
		]);

		const json = await request(app, '/echo', { method: 'POST', body: { name: 'json' } });
		assert.deepEqual(json.body, { body: { name: 'json' } });

		const form = await fetch(baseUrl(app) + '/echo', {
			method: 'POST',
			body: new URLSearchParams({ name: 'form' }),
		});
		assert.deepEqual(await form.json(), { body: { name: 'form' } });
	});

	it('leaves the body unparsed when no parsers are configured', async (ctx) => {
		const app = await startApp((config) => {
			config.bodyParser = false;
		});
		ctx.after(() => stopApp(app));

		const res = await request(app, '/echo', { method: 'POST', body: { name: 'json' } });
		assert.equal(res.status, 200);
		assert.deepEqual(res.body, {});
	});
});

describe('helmet', () => {
	it('is disabled by default', async (ctx) => {
		const app = await startApp();
		ctx.after(() => stopApp(app));

		const res = await request(app, '/success');
		assert.equal(res.headers.get('content-security-policy'), null);
		assert.equal(res.headers.get('x-content-type-options'), null);
	});

	it('applies the helmet defaults when set to true', async (ctx) => {
		const app = await startApp((config) => {
			config.helmet = true;
		});
		ctx.after(() => stopApp(app));

		const res = await request(app, '/success');
		assert.equal(res.status, 200);
		assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
		assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
	});

	it('enables, configures and skips individual helmet modules', async (ctx) => {
		let logs = null;
		const app = await startApp((config, instance) => {
			config.helmet = {
				noSniff: true,
				frameguard: { action: 'deny' },
				hsts: false,
				notAHelmetModule: true,
			};
			logs = captureLogs(instance, ['error']);
		});
		ctx.after(() => stopApp(app));

		assert.deepEqual(logs.error, [['Invalid helmet module [%s]', 'notAHelmetModule']]);

		const res = await request(app, '/success');
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(res.headers.get('x-frame-options'), 'DENY');
		assert.equal(res.headers.get('strict-transport-security'), null);
		assert.equal(res.headers.get('content-security-policy'), null);
	});

	it('generates per-request script nonces for the content security policy', async (ctx) => {
		const app = await startApp((config) => {
			config.helmet = {
				contentSecurityPolicy: {
					generateNonces: 2,
					directives: {
						scriptSrc: ['\'self\''],
					},
				},
			};
		});
		ctx.after(() => stopApp(app));

		assert.equal(app.config.express.helmet.contentSecurityPolicy.generateNonces, undefined);

		const first = await request(app, '/nonces');
		const second = await request(app, '/nonces');
		assert.equal(first.body.nonces.length, 2);
		assert.notDeepEqual(first.body.nonces, second.body.nonces);

		const scriptSrc = first.headers.get('content-security-policy')
			.split(';')
			.find(directive => directive.startsWith('script-src'));
		assert.equal(scriptSrc, `script-src 'self' 'nonce-${first.body.nonces[0]}' 'nonce-${first.body.nonces[1]}'`);
	});
});

describe('compression', () => {
	const gzipHeaders = { 'accept-encoding': 'gzip' };

	it('is disabled by default', async (ctx) => {
		const app = await startApp();
		ctx.after(() => stopApp(app));

		const res = await request(app, '/large', { headers: gzipHeaders });
		assert.equal(res.headers.get('content-encoding'), null);
	});

	it('compresses responses above the default threshold when set to true', async (ctx) => {
		const app = await startApp((config) => {
			config.compression = true;
		});
		ctx.after(() => stopApp(app));

		const large = await request(app, '/large', { headers: gzipHeaders });
		assert.equal(large.headers.get('content-encoding'), 'gzip');
		assert.equal(large.body.items.length, 500);

		const tiny = await request(app, '/tiny', { headers: gzipHeaders });
		assert.equal(tiny.headers.get('content-encoding'), null);
	});

	it('passes compression options through', async (ctx) => {
		const app = await startApp((config) => {
			config.compression = { threshold: 0 };
		});
		ctx.after(() => stopApp(app));

		const tiny = await request(app, '/tiny', { headers: gzipHeaders });
		assert.equal(tiny.headers.get('content-encoding'), 'gzip');
		assert.equal(tiny.body, 'ok');
	});
});

describe('static folders', () => {
	for (const folder of ['public', './public/', '/public']) {
		it(`resolves "${folder}" against the app working directory`, async (ctx) => {
			const app = await startApp((config) => {
				config.static = { [folder]: {} };
			});
			ctx.after(() => stopApp(app));

			const res = await request(app, '/example.txt');
			assert.equal(res.status, 200);
			assert.equal(res.body.trim(), 'static fixture');
		});
	}

	it('passes serve-static options through', async (ctx) => {
		const app = await startApp((config) => {
			config.static = { './public': { maxAge: '1d', immutable: true } };
		});
		ctx.after(() => stopApp(app));

		const res = await request(app, '/example.txt');
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('cache-control'), 'public, max-age=86400, immutable');
	});

	it('falls through to the app for files that do not exist', async (ctx) => {
		const app = await startApp();
		ctx.after(() => stopApp(app));

		const res = await request(app, '/missing.txt');
		assert.equal(res.status, 404);
		assert.equal(res.body.code, 'express.status_404');
	});
});

describe('request tracking', () => {
	it('tags each request and emits open and finish events', async (ctx) => {
		const app = await startApp();
		ctx.after(() => stopApp(app));

		const opened = [];
		const finished = [];
		app.on('express.request_open', (req) => {
			opened.push(req.id);
		});
		app.on('express.request_finish', (req) => {
			finished.push(req.id);
		});

		const first = await request(app, '/request-info');
		const second = await request(app, '/request-info');
		assert.equal(first.body.namespace, 'server');
		assert.match(first.body.id, /^.+-\/request-info$/);
		assert.notEqual(first.body.id, second.body.id);

		assert.deepEqual(opened, [first.body.id, second.body.id]);
		// the plugin emits request_finish on both `finish` and `close`, so only presence is checked
		assert.ok(finished.includes(first.body.id));
		assert.ok(finished.includes(second.body.id));
	});
});

describe('request logging', () => {
	const startLoggingApp = async function(ctx, logRequests, debug) {
		let logs = null;
		const app = await startApp((config, instance) => {
			config.logRequests = logRequests;
			instance.config.debug = debug;
			logs = captureLogs(instance);
		});
		ctx.after(() => stopApp(app));
		await request(app, '/success?from=test');
		return logs;
	};
	const requestLines = logs => logs.info.filter(args => String(args[0]).startsWith('> '));

	it('logs each request in debug mode', async (ctx) => {
		const logs = await startLoggingApp(ctx, true, true);
		assert.deepEqual(requestLines(logs), [['> GET: /success?from=test']]);
	});

	it('stays quiet outside of debug mode', async (ctx) => {
		const logs = await startLoggingApp(ctx, true, false);
		assert.deepEqual(requestLines(logs), []);
	});

	it('stays quiet when logRequests is disabled', async (ctx) => {
		const logs = await startLoggingApp(ctx, false, true);
		assert.deepEqual(requestLines(logs), []);
	});
});
