// AUTH ROUTES — register, login, and "who am I".
//
// register and login are public; /me needs a valid token.
// Input is checked by Zod before the handler runs, both are rate limited,
// and failures go through the shared error handler.

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { ApiError } = require('../lib/errors');
const { loginLimiter, registerLimiter } = require('../middleware/rateLimit');
const { registerSchema, loginSchema } = require('../schemas/auth');

const router = express.Router();
const prisma = new PrismaClient();

const BCRYPT_ROUNDS = 10;
const TOKEN_TTL = '24h';

function signToken(user) {
  if (!process.env.JWT_SECRET) {
    // Fail loudly rather than signing with undefined, which would make every
    // token verifiable by anyone.
    throw new Error('JWT_SECRET is not set. Copy .env.example to .env and fill it in.');
  }
  return jwt.sign({ id: user.id, name: user.name, role: user.role }, process.env.JWT_SECRET, {
    expiresIn: TOKEN_TTL,
  });
}

// POST /api/auth/register -> 201
// Creates a PATIENT account and its patient profile. Role is forced to
// PATIENT by the schema; admins and doctors are created via POST /api/doctors.
router.post('/register', registerLimiter, validate(registerSchema), async (req, res) => {
  const { name, email, password } = req.body;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw ApiError.conflict('That email is already registered');

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  // One transaction: a user without their patient profile would break booking.
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { name, email, passwordHash, role: 'PATIENT' },
    });
    await tx.patient.create({ data: { userId: created.id } });
    return created;
  });

  res.status(201).json({
    message: 'Registration successful',
    user: { id: user.id, name: user.name, role: user.role },
  });
});

// POST /api/auth/login -> 200 with a token
// The same 401 for an unknown email and a wrong password, so the response
// never reveals which emails exist.
router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { email, password } = req.body;

  const user = await prisma.user.findUnique({ where: { email } });
  const passwordOk = user ? await bcrypt.compare(password, user.passwordHash) : false;

  if (!user || !passwordOk) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  res.json({
    token: signToken(user),
    user: { id: user.id, name: user.name, role: user.role },
  });
});

// GET /api/auth/me -> 200, the user inside the current token
router.get('/me', auth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
