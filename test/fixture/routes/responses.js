'use strict';
class MappedError extends Error {
	constructor(message) {
		super(message);
		this.name = 'MappedError';
	}
}

module.exports = function(app) {
	app.registerError('test.not_found', MappedError);

	app.server.get('/success', function(req, res) {
		return res.success('express.status_200');
	});

	app.server.get('/success/data', function(req, res) {
		return res.status(201).success('express.status_201', { id: 7 });
	});

	app.server.get('/fail/string', function(req, res) {
		return res.status(403).fail('express.status_403', { reason: 'nope' });
	});

	app.server.get('/fail/error-code', function(req, res) {
		return res.fail(app.errorCode('test.not_found', { id: 7 }));
	});

	app.server.get('/fail/error-code-status', function(req, res) {
		return res.status(503).fail(app.errorCode('express.status_503'));
	});

	app.server.get('/fail/response-object', function(req, res) {
		return res.status(409).fail({ code: 'custom.conflict', message: 'Already exists.', success: false, extra: true });
	});

	app.server.get('/fail/code-property', function(req, res) {
		const err = new Error('Upstream said no');
		err.code = 'express.status_502';
		return res.status(502).fail(err);
	});

	app.server.get('/fail/mapped', function(req, res) {
		return res.status(404).fail(new MappedError('Driver level message'));
	});

	app.server.get('/fail/unknown', function(req, res) {
		return res.fail(new Error('Something internal'));
	});

	app.server.get('/throw', function() {
		throw new Error('Database password is hunter2');
	});

	app.server.get('/next/fail-code', function(req, res, next) {
		res.status(404);
		return next(app.failCode('test.not_found'));
	});

	app.server.get('/next/error-code', function(req, res, next) {
		return next(app.errorCode('test.not_found'));
	});

	app.server.get('/next/headers-sent', function(req, res, next) {
		res.status(200);
		res.write('partial');
		next(new Error('Failed mid-stream'));
		return res.end();
	});

	app.server.get('/request-info', function(req, res) {
		return res.json({ id: req.id, namespace: req.spawnpoint_namespace });
	});

	app.server.get('/large', function(req, res) {
		return res.json({ items: Array.from({ length: 500 }, (_, i) => 'item-' + i) });
	});

	app.server.get('/tiny', function(req, res) {
		return res.send('ok');
	});

	app.server.post('/echo', function(req, res) {
		return res.json({ body: req.body });
	});

	app.server.get('/nonces', function(req, res) {
		return res.json({ nonces: res.locals._nonces || null });
	});

	// held open until the test calls `app.releaseSlow()`, to exercise in-flight shutdown
	app.server.get('/slow', function(req, res) {
		app.releaseSlow = function() {
			res.json({ released: true });
		};
		app.emit('test.slow_started');
	});
};
