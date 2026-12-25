// Manual test: log in as a seeded doctor and call /api/queues/call-next.
// The JWT secret comes from backend/.env (never hardcode it).
require('dotenv').config();
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const SECRET = process.env.JWT_SECRET;
const API = process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`;

if (!SECRET) {
  console.error('JWT_SECRET is missing. Add it to backend/.env');
  process.exit(1);
}

async function run() {
  const doc = await prisma.user.findFirst({ where: { email: 'dr.shah@hospital.com' } });
  if (!doc) throw new Error('Seed user not found. Run: node seed.js');

  const token = jwt.sign({ id: doc.id, role: doc.role }, SECRET, { expiresIn: '1h' });
  const res = await fetch(`${API}/api/queues/call-next`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  console.log(res.status, await res.json());
}

run()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
