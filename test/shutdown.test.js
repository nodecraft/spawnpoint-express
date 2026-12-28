'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const {
	captureLogs,
	forceClose,
	request,
	startApp,
	stopApp,
} = require('./helpers.js');

describe('graceful shutdown', () => {
	it('closes the server and deregisters express once spawnpoint stops', async (ctx) => {
		const app = await startApp();
		// fallback if an assertion fails before the stop below; a no-op once it has run
		ctx.after(() => forceClose(app));
		const deregistered = [];
		app.on('app.deregister', (item) => {
			deregistered.push(item);
		});

		// leaves an idle keep-alive connection open, which must not hold the server up
		const res = await request(app, '/success');
		assert.equal(res.status, 200);
		const connections = await new Promise((resolve, reject) => {
			app.httpServer.getConnections((err, count) => (err ? reject(err) : resolve(count)));
		});
		assert.ok(connections > 0, 'an idle connection is open before stopping');

		await stopApp(app);
		assert.equal(app.httpServer.listening, false);
		assert.deepEqual(deregistered, ['express']);
		assert.equal(app.register.includes('express'), false);
		assert.equal(app.status.running, false);
	});

	it('waits for in-flight requests to finish before closing their connections', async (ctx) => {
		let logs = null;
		const app = await startApp((config, instance) => {
			logs = captureLogs(instance, ['info']);
		});
		// the held request would otherwise keep the process alive if an assertion fails early
		ctx.after(() => forceClose(app));
		const slowStarted = new Promise((resolve) => {
			app.once('test.slow_started', resolve);
		});
		const pending = request(app, '/slow');
		// both are awaited below; marking them handled keeps an early assertion failure from also
		// surfacing as an unhandled rejection
		pending.catch(() => {});
		await slowStarted;

		let stopped = false;
		const stopping = stopApp(app).then(() => {
			stopped = true;
		});
		stopping.catch(() => {});
		assert.equal(app.httpServer.listening, false, 'stops accepting new connections straight away');
		assert.ok(logs.info.some(args => args[0] === 'Waiting on %s request(s) to complete' && args[1] === 1));

		await new Promise((resolve) => {
			setImmediate(resolve);
		});
		assert.equal(stopped, false, 'stays registered while the request is open');
		assert.ok(app.register.includes('express'));

		app.releaseSlow();
		const res = await pending;
		assert.equal(res.status, 200);
		assert.deepEqual(res.body, { released: true });

		await stopping;
		assert.equal(app.register.includes('express'), false);
	});
});
