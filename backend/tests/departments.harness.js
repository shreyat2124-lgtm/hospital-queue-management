// Harness for A1: runs the real department router + real auth/roleCheck/validate
// middleware against an in-memory stand-in for Prisma, so every status code,
// validation message and error shape can be checked without a database.
const Module = require('module');
const path = require('path');

const BACKEND = path.join(__dirname, '..');
process.env.JWT_SECRET = 'harness-secret';

// ---- in-memory data -------------------------------------------------------
let rows = [
  { id: 1, name: 'Cardiology', description: 'Heart', createdAt: new Date('2026-01-01') },
  { id: 2, name: 'Neurology', description: 'Brain', createdAt: new Date('2026-01-01') },
];
const doctorsByDept = { 1: [{ id: 10, specialization: 'Cardiologist', isAvailable: true }], 2: [] };
let nextId = 3;

const prismaError = (code) => Object.assign(new Error('Prisma error ' + code), { code });

class FakePrismaClient {
  constructor() {
    this.department = {
      findMany: async ({ where, orderBy, include } = {}) => {
        let out = rows.slice();
        const needle = where?.name?.contains;
        if (needle) out = out.filter((r) => r.name.toLowerCase().includes(needle.toLowerCase()));
        if (orderBy?.name === 'asc') out.sort((a, b) => a.name.localeCompare(b.name));
        return out.map((r) =>
          include?._count ? { ...r, _count: { Doctors: (doctorsByDept[r.id] || []).length } } : r
        );
      },
      findUnique: async ({ where, include }) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) return null;
        return include?.Doctors ? { ...row, Doctors: doctorsByDept[row.id] || [] } : row;
      },
      create: async ({ data }) => {
        if (rows.some((r) => r.name === data.name)) throw prismaError('P2002');
        const row = { id: nextId++, description: null, createdAt: new Date(), ...data };
        rows.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw prismaError('P2025');
        if (data.name && rows.some((r) => r.name === data.name && r.id !== where.id))
          throw prismaError('P2002');
        Object.assign(row, data);
        return row;
      },
      delete: async ({ where }) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw prismaError('P2025');
        if ((doctorsByDept[row.id] || []).length) throw prismaError('P2003');
        rows = rows.filter((r) => r.id !== where.id);
        return row;
      },
    };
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
const departmentRoutes = require(path.join(BACKEND, 'src/routes/department'));
const { errorHandler, notFoundHandler } = require(path.join(BACKEND, 'src/middleware/errorHandler'));

const app = express();
app.use(express.json());
app.use('/api/departments', departmentRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const tokenFor = (role) => jwt.sign({ id: 1, role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const ADMIN = tokenFor('ADMIN');
const PATIENT = tokenFor('PATIENT');

// ---- checks ---------------------------------------------------------------
let pass = 0;
let fail = 0;

function check(label, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `   got ${got}, expected ${want}`}`);
}

async function run(base) {
  const call = async (method, url, { token, body } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  console.log('\n--- auth and roles ---');
  check('GET list without a token is 401', (await call('GET', '/api/departments')).status, 401);
  check(
    'POST as PATIENT is 403',
    (await call('POST', '/api/departments', { token: PATIENT, body: { name: 'Ortho' } })).status,
    403
  );

  console.log('\n--- read ---');
  const list = await call('GET', '/api/departments', { token: PATIENT });
  check('GET list is 200', list.status, 200);
  check('list has 2 departments', list.body.departments.length, 2);
  check('list carries doctorCount', list.body.departments[0].doctorCount, 1);

  const search = await call('GET', '/api/departments?search=neuro', { token: PATIENT });
  check('?search= filters', search.body.departments.length, 1);

  check('GET one is 200', (await call('GET', '/api/departments/1', { token: PATIENT })).status, 200);
  const missing = await call('GET', '/api/departments/999', { token: PATIENT });
  check('GET unknown id is 404', missing.status, 404);
  check('404 carries NOT_FOUND code', missing.body.error.code, 'NOT_FOUND');

  const badId = await call('GET', '/api/departments/abc', { token: PATIENT });
  check('non-numeric id is 400', badId.status, 400);
  check('400 names the field', badId.body.error.details[0].field, 'id');

  console.log('\n--- create ---');
  const created = await call('POST', '/api/departments', {
    token: ADMIN,
    body: { name: '  Orthopedics  ', description: 'Bones' },
  });
  check('POST is 201', created.status, 201);
  check('name was trimmed', created.body.department.name, 'Orthopedics');

  const dup = await call('POST', '/api/departments', { token: ADMIN, body: { name: 'Cardiology' } });
  check('duplicate name is 409', dup.status, 409);
  check('409 carries CONFLICT code', dup.body.error.code, 'CONFLICT');

  const short = await call('POST', '/api/departments', { token: ADMIN, body: { name: 'A' } });
  check('name under 2 chars is 400', short.status, 400);
  check('400 explains why', short.body.error.details[0].message, 'name must be at least 2 characters');

  const empty = await call('POST', '/api/departments', { token: ADMIN, body: {} });
  check('missing name is 400', empty.status, 400);

  console.log('\n--- update ---');
  const patched = await call('PATCH', '/api/departments/2', {
    token: ADMIN,
    body: { description: 'Brain and nerves' },
  });
  check('PATCH is 200', patched.status, 200);
  check('PATCH changed the field', patched.body.department.description, 'Brain and nerves');
  check('PATCH left name alone', patched.body.department.name, 'Neurology');

  const emptyPatch = await call('PATCH', '/api/departments/2', { token: ADMIN, body: {} });
  check('empty PATCH body is 400', emptyPatch.status, 400);
  check(
    'PATCH of unknown id is 404',
    (await call('PATCH', '/api/departments/999', { token: ADMIN, body: { name: 'Ghost' } })).status,
    404
  );

  console.log('\n--- delete ---');
  check(
    'DELETE with doctors attached is 409',
    (await call('DELETE', '/api/departments/1', { token: ADMIN })).status,
    409
  );
  const del = await call('DELETE', '/api/departments/2', { token: ADMIN });
  check('DELETE is 204', del.status, 204);
  check('204 has no body', del.body, null);
  check(
    'DELETE again is 404',
    (await call('DELETE', '/api/departments/2', { token: ADMIN })).status,
    404
  );

  console.log('\n--- unknown route ---');
  const nope = await call('GET', '/api/departments/1/nope', { token: ADMIN });
  check('unknown route is 404', nope.status, 404);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

const server = app.listen(0, () => run(`http://127.0.0.1:${server.address().port}`));
