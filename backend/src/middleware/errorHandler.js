const { ApiError } = require('../lib/errors');

// Prisma reports failures as codes. Translate the ones a client can cause
// into the right HTTP status, so we never answer a bad request with a 500.
const PRISMA_ERRORS = {
  P2002: () => ApiError.conflict('A record with that unique value already exists'),
  P2003: () => ApiError.conflict('Record is still referenced by other records'),
  P2025: () => ApiError.notFound('Record not found'),
};

// 404 for any route that does not exist. Mounted after all routes.
function notFoundHandler(req, res, next) {
  next(ApiError.notFound(`No route for ${req.method} ${req.originalUrl}`));
}

// The last middleware. Express 5 forwards rejected promises from async
// handlers here on its own, so routes need no try/catch.
function errorHandler(err, req, res, next) {
  let error = err;

  if (!(error instanceof ApiError) && error && PRISMA_ERRORS[error.code]) {
    error = PRISMA_ERRORS[error.code]();
  }

  if (!(error instanceof ApiError)) {
    // Unexpected: log the real thing for us, return a generic message to the client.
    console.error('Unhandled error:', err);
    error = new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }

  const body = { error: { code: error.code, message: error.message } };
  if (error.details) body.error.details = error.details;

  res.status(error.status).json(body);
}

module.exports = { errorHandler, notFoundHandler };
