// DEPARTMENT ROUTES — full CRUD for hospital departments (Cardiology, Neurology, ...).
//
// Reading is open to any logged-in user; writing is ADMIN only.
// Input is validated by Zod before the handler runs, and every failure is
// turned into the shared error shape by the central error handler.
// Express 5 forwards rejected promises to that handler, so there is no try/catch here.

const express = require('express');
const { PrismaClient } = require('@prisma/client');
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const validate = require('../middleware/validate');
const { ApiError } = require('../lib/errors');
const {
  createDepartmentSchema,
  updateDepartmentSchema,
  departmentIdSchema,
  listDepartmentsSchema,
} = require('../schemas/department');

const router = express.Router();
const prisma = new PrismaClient();

const adminOnly = [auth, roleCheck(['ADMIN'])];

// GET /api/departments            -> 200, list
// GET /api/departments?search=car -> 200, filtered list
router.get('/', auth, validate(listDepartmentsSchema, 'query'), async (req, res) => {
  const { search } = req.validatedQuery || req.query;

  const departments = await prisma.department.findMany({
    where: search ? { name: { contains: search, mode: 'insensitive' } } : undefined,
    orderBy: { name: 'asc' },
    include: { _count: { select: { Doctors: true } } },
  });

  res.json({
    departments: departments.map(({ _count, ...dept }) => ({
      ...dept,
      doctorCount: _count.Doctors,
    })),
  });
});

// GET /api/departments/:id -> 200, or 404 if there is no such department
router.get('/:id', auth, validate(departmentIdSchema, 'params'), async (req, res) => {
  const { id } = req.validatedParams;

  const department = await prisma.department.findUnique({
    where: { id },
    include: {
      Doctors: {
        select: { id: true, specialization: true, isAvailable: true },
      },
    },
  });

  if (!department) throw ApiError.notFound(`No department with id ${id}`);

  res.json({ department });
});

// POST /api/departments -> 201 with the new department, 409 if the name is taken
router.post('/', ...adminOnly, validate(createDepartmentSchema), async (req, res) => {
  const department = await prisma.department.create({ data: req.body });
  res.status(201).json({ department });
});

// PATCH /api/departments/:id -> 200 with the updated department
// Partial update: send only the fields you want to change.
router.patch(
  '/:id',
  ...adminOnly,
  validate(departmentIdSchema, 'params'),
  validate(updateDepartmentSchema),
  async (req, res) => {
    const { id } = req.validatedParams;
    const department = await prisma.department.update({
      where: { id },
      data: req.body,
    });
    res.json({ department });
  }
);

// DELETE /api/departments/:id -> 204 with no body
// 409 if doctors or tokens still point at it, 404 if it is already gone.
router.delete('/:id', ...adminOnly, validate(departmentIdSchema, 'params'), async (req, res) => {
  const { id } = req.validatedParams;
  await prisma.department.delete({ where: { id } });
  res.status(204).send();
});

module.exports = router;
