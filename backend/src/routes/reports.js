// REPORT ROUTES (A8) — downloadable PDF reports.
//
// GET /api/reports/daily.pdf        -> today's queue report
// GET /api/reports/daily.pdf?date=2026-12-25  -> that day's report
//
// ADMIN only. The PDF is streamed straight to the response, so a large
// report never sits fully in memory.

const express = require('express');
const { PrismaClient } = require('@prisma/client');
const { z } = require('zod');
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const validate = require('../middleware/validate');
const { buildDailyReport } = require('../services/reportService');

const router = express.Router();
const prisma = new PrismaClient();

const reportQuerySchema = z.object({
  // Accept YYYY-MM-DD only, so a typo cannot become an Invalid Date.
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be in YYYY-MM-DD format')
    .optional(),
});

router.get(
  '/daily.pdf',
  auth,
  roleCheck(['ADMIN']),
  validate(reportQuerySchema, 'query'),
  async (req, res) => {
    const { date } = req.validatedQuery || req.query;

    const target = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    target.setHours(0, 0, 0, 0);
    const nextDay = new Date(target);
    nextDay.setDate(nextDay.getDate() + 1);

    const tokens = await prisma.token.findMany({
      where: { queueDate: { gte: target, lt: nextDay } },
      include: { Department: { select: { name: true } } },
      orderBy: { bookedAt: 'asc' },
    });

    const dateLabel = target.toISOString().slice(0, 10);

    // Headers before the stream starts. `attachment` makes the browser
    // download it rather than try to render it in a tab.
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="cura-daily-${dateLabel}.pdf"`);

    await buildDailyReport(tokens, dateLabel, res);
  }
);

module.exports = router;
