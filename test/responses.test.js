'use strict';
const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');

const {
	captureLogs,
	request,
	startApp,
	stopApp,
} = require('./helpers.js');

let app = null;
let logs = null;

before(async () => {
	app = await startApp((config, instance) => {
		logs = captureLogs(instance, ['error', 'warn', 'debug']);
	});
});

after(() => stopApp(app));

describe('res.success', () => {
	it('responds with the code message', async () => {
		const res = await request(app, '/success');
		assert.equal(res.status, 200);
		assert.deepEqual(res.body, {
			code: 'express.status_200',
			message: 'Request successful.',
			success: true,
		});
	});

	it('attaches data and keeps the status set by the route', async () => {
		const res = await request(app, '/success/data');
		assert.equal(res.status, 201);
		assert.deepEqual(res.body, {
			code: 'express.status_201',
			message: 'Request successfully received and resource was created.',
			success: true,
			data: { id: 7 },
		});
	});
});

describe('res.fail', () => {
	it('looks up string codes and attaches data', async () => {
		const res = await request(app, '/fail/string');
		assert.equal(res.status, 403);
		assert.deepEqual(res.body, {
			code: 'express.status_403',
			message: 'This request is forbidden.',
			success: false,
			error: false,
			data: { reason: 'nope' },
		});
	});

	it('marks spawnpoint error codes as errors and defaults them to a 500', async () => {
		const res = await request(app, '/fail/error-code');
		assert.equal(res.status, 500);
		assert.deepEqual(res.body, {
			code: 'test.not_found',
			message: 'Thing not found.',
			data: { id: 7 },
			success: false,
			error: true,
		});
	});

	it('keeps an error status the route already set for error codes', async () => {
		const res = await request(app, '/fail/error-code-status');
		assert.equal(res.status, 503);
		assert.equal(res.body.code, 'express.status_503');
		assert.equal(res.body.error, true);
	});

	it('passes through objects that are already shaped like a response', async () => {
		const res = await request(app, '/fail/response-object');
		assert.equal(res.status, 409);
		assert.deepEqual(res.body, {
			code: 'custom.conflict',
			message: 'Already exists.',
			success: false,
			extra: true,
		});
	});

	it('uses the code of errors that carry one', async () => {
		const res = await request(app, '/fail/code-property');
		assert.equal(res.status, 502);
		assert.deepEqual(res.body, {
			code: 'express.status_502',
			message: 'Server is too busy to handle your request.',
			success: false,
			error: false,
		});
	});

	it('maps errors registered with spawnpoint to their code', async () => {
		const res = await request(app, '/fail/mapped');
		assert.equal(res.status, 404);
		assert.equal(res.body.code, 'test.not_found');
		assert.equal(res.body.success, false);
	});

	it('hides unknown errors behind the generic error code', async () => {
		const res = await request(app, '/fail/unknown');
		assert.equal(res.body.code, 'express.generic_error');
		assert.equal(res.body.message, 'Internal server error.');
		assert.equal(res.body.success, false);
		assert.doesNotMatch(JSON.stringify(res.body), /Something internal/);
	});
});

describe('error handling', () => {
	it('responds to unknown routes with a JSON 404', async () => {
		const res = await request(app, '/does/not/exist');
		assert.equal(res.status, 404);
		assert.deepEqual(res.body, {
			code: 'express.status_404',
			message: 'File not found.',
			success: false,
			error: false,
		});
		assert.ok(logs.debug.some(args => args[0] === '404 request: %s' && args[1] === '/does/not/exist'));
	});

	it('responds to fail codes passed to next() with the route status', async () => {
		const res = await request(app, '/next/fail-code');
		assert.equal(res.status, 404);
		assert.equal(res.body.code, 'test.not_found');
		assert.equal(res.body.error, false);
	});

	it('responds to error codes passed to next() with a 500', async () => {
		const res = await request(app, '/next/error-code');
		assert.equal(res.status, 500);
		assert.equal(res.body.code, 'test.not_found');
		assert.equal(res.body.error, true);
	});

	it('logs thrown errors and does not leak their message', async () => {
		logs.error.length = 0;
		const res = await request(app, '/throw');
		assert.equal(res.body.code, 'express.generic_error');
		assert.doesNotMatch(JSON.stringify(res.body), /hunter2/);
		assert.deepEqual(logs.error, [['Express Application Error']]);
		assert.match(logs.debug.at(-1)[0], /Database password is hunter2/);
	});

	it('logs the error and leaves the response alone once headers are sent', async () => {
		logs.warn.length = 0;
		const res = await request(app, '/next/headers-sent');
		assert.equal(res.status, 200);
		assert.equal(res.body, 'partial');
		assert.deepEqual(logs.warn, [['Headers already sent, no error status sent']]);
	});
});

describe('error handling disabled', () => {
	it('leaves unknown routes to the express default handler', async (ctx) => {
		const plainApp = await startApp((config) => {
			config.handleError = false;
		});
		ctx.after(() => stopApp(plainApp));

		const res = await request(plainApp, '/does/not/exist');
		assert.equal(res.status, 404);
		assert.match(res.headers.get('content-type'), /text\/html/);
	});
});
