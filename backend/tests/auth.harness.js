// Harness for A4: checks the hardened auth routes without a database.
// Real bcrypt, real JWT, real Zod schemas, real rate limiter.
//
// node tests/auth.harness.js

const Module = require('module');
const path = require('path');

const BACKEND = path.join(__dirname, '..');
process.env.JWT_SECRET = 'harness-secret';

// ---- in-memory Prisma -----------------------------------------------------
let users = [];
let patients = [];
let nextUserId = 1;

class FakePrismaClient {
  constructor() {
    this.user = {
      findUnique: async ({ where }) => users.find((u) => u.email === where.email) || null,
      create: async ({ data }) => {
        const row = { id: nextUserId++, ...data };
        users.push(row);
        return row;
      },
    };
    this.patient = {
      create: async ({ data }) => {
        const row = { id: patients.length + 1, ...data };
        patients.push(row);
        return row;
      },
    };
    this.$transaction = async (fn) => fn(this);
    this.$queryRaw = async () => [{ '?column?': 1 }];
  }
}

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@prisma/client') return { PrismaClient: FakePrismaClient };
  return origLoad.call(this, request, ...rest);
};

// ---- app ------------------------------------------------------------------
const express = require('express');
const jwt = require('jsonwebtoken');
const authRoutes = require(path.join(BACKEND, 'src/routes/auth'));
const { errorHandler, notFoundHandler } = require(path.join(BACKEND, 'src/middleware/errorHandler'));

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

// ---- checks ---------------------------------------------------------------
let pass = 0;
let fail = 0;
function check(label, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `   got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
}

async function run(base) {
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const good = { name: 'Shreya', email: 'Shreya@Example.com ', password: 'hospital123' };

  console.log('\n--- register validation ---');
  const weak = await call('POST', '/api/auth/register', { ...good, password: 'short1' });
  check('password under 8 chars is 400', weak.status, 400);

  const noDigit = await call('POST', '/api/auth/register', { ...good, password: 'alphabetsonly' });
  check('password with no digit is 400', noDigit.status, 400);
  check('400 explains why', noDigit.body.error.details[0].message, 'password must contain a number');

  const badEmail = await call('POST', '/api/auth/register', { ...good, email: 'not-an-email' });
  check('invalid email is 400', badEmail.status, 400);

  console.log('\n--- privilege escalation is blocked ---');
  const sneaky = await call('POST', '/api/auth/register', { ...good, role: 'ADMIN' });
  check('registering as ADMIN is rejected', sneaky.status, 400);
  check('no ADMIN user was created', users.some((u) => u.role === 'ADMIN'), false);

  console.log('\n--- register happy path ---');
  const created = await call('POST', '/api/auth/register', good);
  check('register is 201', created.status, 201);
  check('role is forced to PATIENT', created.body.user.role, 'PATIENT');
  check('email was trimmed and lowercased', users[0].email, 'shreya@example.com');
  check('password is hashed, not stored raw', users[0].passwordHash.startsWith('$2'), true);
  check('password hash is never returned', 'passwordHash' in created.body.user, false);
  check('patient profile created in the same transaction', patients.length, 1);

  const dup = await call('POST', '/api/auth/register', good);
  check('duplicate email is 409', dup.status, 409);

  console.log('\n--- login ---');
  const wrongPass = await call('POST', '/api/auth/login', {
    email: 'shreya@example.com',
    password: 'wrongpass1',
  });
  check('wrong password is 401', wrongPass.status, 401);

  const unknown = await call('POST', '/api/auth/login', {
    email: 'nobody@example.com',
    password: 'whatever1',
  });
  check('unknown email is also 401', unknown.status, 401);
  check(
    'same message for both, so emails cannot be enumerated',
    unknown.body.error.message === wrongPass.body.error.message,
    true
  );

  const ok = await call('POST', '/api/auth/login', {
    email: 'SHREYA@example.com',
    password: 'hospital123',
  });
  check('correct login is 200', ok.status, 200);
  check('login is case-insensitive on email', !!ok.body.token, true);

  const decoded = jwt.verify(ok.body.token, process.env.JWT_SECRET);
  check('token carries the role', decoded.role, 'PATIENT');
  check('token carries the user id', decoded.id, 1);
  check('token has an expiry', typeof decoded.exp, 'number');

  console.log('\n--- /me ---');
  check('/me without a token is 401', (await call('GET', '/api/auth/me')).status, 401);
  const me = await call('GET', '/api/auth/me', null, { Authorization: `Bearer ${ok.body.token}` });
  check('/me with a token is 200', me.status, 200);
  check('/me returns the right user', me.body.user.name, 'Shreya');

  const tampered = ok.body.token.slice(0, -4) + 'aaaa';
  check(
    '/me with a tampered token is 401',
    (await call('GET', '/api/auth/me', null, { Authorization: `Bearer ${tampered}` })).status,
    401
  );

  console.log('\n--- login rate limit (10 failures per 15 min) ---');
  let limited = 0;
  for (let i = 0; i < 13; i += 1) {
    const r = await call('POST', '/api/auth/login', {
      email: 'shreya@example.com',
      password: 'badguess1',
    });
    if (r.status === 429) limited += 1;
  }
  check('brute force gets throttled', limited > 0, true);
  console.log(`      ${limited} of 13 guesses were blocked with 429`);

  console.log('\n--- no secrets in the repo ---');
  const fs = require('fs');
  const testCall = fs.readFileSync(path.join(BACKEND, 'test_call.js'), 'utf8');
  check('test_call.js reads the secret from env', testCall.includes('process.env.JWT_SECRET'), true);
  check('test_call.js has no hardcoded secret', /hospital_queue_super_secret/.test(testCall), false);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

const server = app.listen(0, () => run(`http://127.0.0.1:${server.address().port}`));
