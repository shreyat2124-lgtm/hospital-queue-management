const rateLimit = require('express-rate-limit');

// Login is the one endpoint worth guessing against, so it gets the tight
// limit: a wrong password costs an attempt, a correct one does not.
// Without this, nothing stops a script trying thousands of passwords a minute.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10, // per IP, per window
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7', // RateLimit-* response headers
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many login attempts. Try again in 15 minutes.',
    },
  },
});

// Registration is slower to abuse but still worth capping, so one IP cannot
// fill the users table.
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many accounts created from this address. Try again later.',
    },
  },
});

module.exports = { loginLimiter, registerLimiter };
