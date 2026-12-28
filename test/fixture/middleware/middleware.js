'use strict';
// autoloaded ahead of the routes, the same way an app registers shared middleware
module.exports = function(app) {
	app.emit('express.middleware', function globalHeader(req, res, next) {
		res.set('x-test-global', 'yes');
		return next();
	});

	app.emit('express.middleware', '/scoped', function scopedHeader(req, res, next) {
		res.set('x-test-scoped', 'yes');
		return next();
	});

	app.emit('express.middleware.' + app.config.express.namespace.server, function namespacedHeader(req, res, next) {
		res.set('x-test-namespaced', 'yes');
		return next();
	});

	app[app.config.express.namespace.server].get('/scoped/hello', function(req, res) {
		return res.send('hello');
	});
};
