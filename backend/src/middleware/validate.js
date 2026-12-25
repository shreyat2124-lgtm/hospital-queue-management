const { ApiError } = require('../lib/errors');

// Checks one part of the request against a Zod schema before the route runs.
// On success it replaces that part with the parsed value, so routes get
// trimmed strings and real numbers instead of raw text.
const validate = (schema, source = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[source]);

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || source,
      message: issue.message,
    }));
    return next(ApiError.badRequest('Request validation failed', details));
  }

  // req.params is read-only in Express 5, so hand parsed params on separately.
  if (source === 'params') {
    req.validatedParams = result.data;
  } else {
    req[source] = result.data;
  }
  next();
};

module.exports = validate;
