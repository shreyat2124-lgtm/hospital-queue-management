const { z } = require('zod');

// What a client is allowed to send when creating a department.
// .trim() runs before the length checks, so "   " is rejected as empty.
const createDepartmentSchema = z.object({
  name: z
    .string({ message: 'name is required' })
    .trim()
    .min(2, 'name must be at least 2 characters')
    .max(60, 'name must be at most 60 characters'),
  description: z
    .string()
    .trim()
    .max(300, 'description must be at most 300 characters')
    .optional(),
});

// Update allows any subset, but not an empty body.
const updateDepartmentSchema = createDepartmentSchema
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

// :id arrives as a string. Coerce it and reject anything that is not a
// positive whole number, so the database never sees NaN.
const departmentIdSchema = z.object({
  id: z.coerce
    .number({ message: 'id must be a number' })
    .int('id must be a whole number')
    .positive('id must be a positive integer'),
});

// Optional ?search= filter on the list endpoint.
const listDepartmentsSchema = z.object({
  search: z.string().trim().max(60).optional(),
});

module.exports = {
  createDepartmentSchema,
  updateDepartmentSchema,
  departmentIdSchema,
  listDepartmentsSchema,
};
