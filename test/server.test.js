'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const {
	captureLogs,
	createApp,
	fixtureDir,
	getFreePort,
	setupApp,
	startApp,
	stopApp,
} = require('./helpers.js');

const isWindows = process.platform === 'win32';

const readBody = function(res) {
	return new Promise((resolve, reject) => {
		let body = '';
		res.setEncoding('utf8');
		res.on('data', (chunk) => {
			body += chunk;
		});
		res.on('end', () => resolve(body));
		res.on('error', reject);
	});
};

// unique per test so parallel runs never share a socket, and short because macOS caps socket
// paths at 104 bytes. Windows only supports named pipes.
const socketPath = function() {
	const name = `spx-${crypto.randomBytes(6).toString('hex')}`;
	if (isWindows) {
		return path.join('\\\\?\\pipe', name);
	}
	return path.join(os.tmpdir(), name + '.sock');
};

const socketRequest = function(file, urlPath) {
	return new Promise((resolve, reject) => {
		http.get({ socketPath: file, path: urlPath, agent: false }, (res) => {
			readBody(res).then(body => resolve({ status: res.statusCode, body }), reject);
		}).on('error', reject);
	});
};

const startOnSocket = async function(file, configure) {
	const app = createApp((config, instance) => {
		config.file = file;
		if (configure) {
			configure(config, instance);
		}
	});
	return setupApp(app);
};

describe('listening on a port', () => {
	it('binds to the configured port and host', async (ctx) => {
		const port = await getFreePort();
		let logs = null;
		const app = await startApp((config, instance) => {
			config.port = port;
			logs = captureLogs(instance, ['info']);
		});
		ctx.after(() => stopApp(app));

		const address = app.httpServer.address();
		assert.equal(address.address, '127.0.0.1');
		assert.equal(address.port, port);
		assert.deepEqual(
			logs.info.find(args => args[0] === 'Server online at %s:%s'),
			['Server online at %s:%s', '127.0.0.1', address.port],
		);
	});

	it('binds to every interface when only a port is set', async (ctx) => {
		let logs = null;
		const app = await startApp((config, instance) => {
			delete config.host;
			logs = captureLogs(instance, ['info']);
		});
		ctx.after(() => stopApp(app));

		const address = app.httpServer.address();
		assert.ok(['::', '0.0.0.0'].includes(address.address), address.address);
		assert.ok(logs.info.some(args => args[0] === 'Server online at %s:%s' && args[2] === address.port));

		const res = await fetch(`http://127.0.0.1:${address.port}/scoped/hello`);
		assert.equal(res.status, 200);
		assert.equal(await res.text(), 'hello');
	});

	it('logs server errors instead of crashing', async (ctx) => {
		let logs = null;
		const app = await startApp((config, instance) => {
			logs = captureLogs(instance, ['error', 'debug']);
		});
		ctx.after(() => stopApp(app));

		const err = new Error('EMFILE: too many open files');
		app.httpServer.emit('error', err);
		assert.deepEqual(logs.error.at(-1), ['HTTP server error']);
		assert.deepEqual(logs.debug.at(-1), [err]);
	});
});

describe('listening on a socket file', () => {
	it('serves requests over the socket', async (ctx) => {
		const file = socketPath();
		let logs = null;
		const app = await startOnSocket(file, (config, instance) => {
			logs = captureLogs(instance, ['info']);
		});
		ctx.after(() => stopApp(app));

		assert.deepEqual(logs.info.find(args => args[0] === 'Server online via %s'), ['Server online via %s', file]);
		assert.ok(app.register.includes('express'));

		const res = await socketRequest(file, '/scoped/hello');
		assert.equal(res.status, 200);
		assert.equal(res.body, 'hello');
	});

	it('replaces a stale socket file left behind by a previous run', { skip: isWindows && 'named pipes leave no file behind' }, async (ctx) => {
		const file = socketPath();
		fs.writeFileSync(file, '');
		const app = await startOnSocket(file);
		ctx.after(() => stopApp(app));

		const res = await socketRequest(file, '/scoped/hello');
		assert.equal(res.status, 200);
	});

	it('creates the socket so any local user can connect, then restores the umask', { skip: isWindows && 'named pipes have no file mode' }, async (ctx) => {
		const file = socketPath();
		const previousMask = process.umask(0o022);
		ctx.after(() => process.umask(previousMask));

		const app = await startOnSocket(file);
		ctx.after(() => stopApp(app));

		assert.equal(fs.statSync(file).mode & 0o777, 0o777);
		assert.equal(process.umask(0o022), 0o022);
	});
});

describe('https', () => {
	const certs = { key: '/certs/key.pem', cert: '/certs/cert.pem' };
	const ca = fs.readFileSync(path.join(fixtureDir, 'certs', 'cert.pem'));

	const httpsRequest = function(app, urlPath) {
		return new Promise((resolve, reject) => {
			const { port } = app.httpServer.address();
			https.get({ host: '127.0.0.1', port, path: urlPath, ca, agent: false }, (res) => {
				const protocol = res.socket.getProtocol();
				readBody(res).then(body => resolve({ status: res.statusCode, protocol, body }), reject);
			}).on('error', reject);
		});
	};

	const startHttpsApp = function(configure) {
		return startApp((config, instance) => {
			config.https = true;
			config.certs = certs;
			if (configure) {
				configure(config, instance);
			}
		});
	};

	it('serves over https with the configured certificates', async (ctx) => {
		const app = await startHttpsApp();
		ctx.after(() => stopApp(app));

		assert.ok(app.httpServer instanceof https.Server);
		const res = await httpsRequest(app, '/scoped/hello');
		assert.equal(res.status, 200);
		assert.equal(res.body, 'hello');
	});

	it('passes httpsOptions through to the TLS server', async (ctx) => {
		const app = await startHttpsApp((config) => {
			config.httpsOptions = { maxVersion: 'TLSv1.2' };
		});
		ctx.after(() => stopApp(app));

		const res = await httpsRequest(app, '/scoped/hello');
		assert.equal(res.status, 200);
		assert.equal(res.protocol, 'TLSv1.2');
	});

	it('warns when setCerts is not given a certificate and key', async (ctx) => {
		let logs = null;
		const app = await startHttpsApp((config, instance) => {
			logs = captureLogs(instance, ['warn']);
		});
		ctx.after(() => stopApp(app));

		app.httpServer.setCerts({});
		assert.deepEqual(logs.warn, [
			['Failed to live set SSL certificate'],
			['Failed to live set SSL Key'],
		]);
	});
});
