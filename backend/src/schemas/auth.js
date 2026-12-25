const { z } = require('zod');

// Public registration is PATIENT only.
//
// Before this, role came straight from the request body, so anyone could POST
// { "role": "ADMIN" } to /api/auth/register and create themselves an admin
// account. Doctors and admins are created by an existing admin through
// POST /api/doctors, which is behind roleCheck(['ADMIN']).
const registerSchema = z.object({
  name: z
    .string({ message: 'name is required' })
    .trim()
    .min(2, 'name must be at least 2 characters')
    .max(80, 'name must be at most 80 characters'),
  email: z
    .string({ message: 'email is required' })
    .trim()
    .toLowerCase()
    .email('email must be a valid address'),
  password: z
    .string({ message: 'password is required' })
    .min(8, 'password must be at least 8 characters')
    .max(72, 'password must be at most 72 characters') // bcrypt ignores bytes past 72
    .regex(/[A-Za-z]/, 'password must contain a letter')
    .regex(/[0-9]/, 'password must contain a number'),
  role: z.literal('PATIENT').optional().default('PATIENT'),
});

const loginSchema = z.object({
  email: z
    .string({ message: 'email is required' })
    .trim()
    .toLowerCase()
    .email('email must be a valid address'),
  password: z.string({ message: 'password is required' }).min(1, 'password is required'),
});

module.exports = { registerSchema, loginSchema };
