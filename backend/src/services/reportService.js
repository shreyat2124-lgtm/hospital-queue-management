// PDF REPORT (A8) — the daily queue report an admin downloads.
//
// Built with pdfkit, which streams the document out rather than building it
// all in memory, so a long report does not balloon the process.
// The route pipes the stream straight to the HTTP response.

const PDFDocument = require('pdfkit');

const INK = '#1a1a2e';
const MUTED = '#6b7280';
const RULE = '#d1d5db';
const ACCENT = '#5b4bdb';

function money(n) {
  return Number.isFinite(n) ? String(n) : '0';
}

// Turn a day's tokens into the numbers the report prints.
function summarise(tokens) {
  const completed = tokens.filter((t) => t.status === 'COMPLETED');
  const waiting = tokens.filter((t) => t.status === 'WAITING');
  const inProgress = tokens.filter((t) => t.status === 'IN_PROGRESS');

  const waited = tokens.filter((t) => t.calledAt && t.bookedAt);
  const avgWaitMinutes = waited.length
    ? Math.round(
        waited.reduce((sum, t) => sum + (new Date(t.calledAt) - new Date(t.bookedAt)) / 60000, 0) /
          waited.length
      )
    : 0;

  const consulted = completed.filter((t) => t.completedAt && t.calledAt);
  const avgConsultationMinutes = consulted.length
    ? Math.round(
        consulted.reduce(
          (sum, t) => sum + (new Date(t.completedAt) - new Date(t.calledAt)) / 60000,
          0
        ) / consulted.length
      )
    : 0;

  // Per department, using the department relation when it was included.
  const byDepartment = {};
  tokens.forEach((t) => {
    const name = t.Department?.name || t.Doctor?.Department?.name || 'Unknown';
    if (!byDepartment[name]) {
      byDepartment[name] = { name, total: 0, completed: 0, waiting: 0, emergencies: 0 };
    }
    byDepartment[name].total += 1;
    if (t.status === 'COMPLETED') byDepartment[name].completed += 1;
    if (t.status === 'WAITING') byDepartment[name].waiting += 1;
    if (t.priority === 'EMERGENCY') byDepartment[name].emergencies += 1;
  });

  return {
    totalTokens: tokens.length,
    completed: completed.length,
    waiting: waiting.length,
    inProgress: inProgress.length,
    avgWaitMinutes,
    avgConsultationMinutes,
    emergencies: tokens.filter((t) => t.priority === 'EMERGENCY').length,
    flaggedForManualTriage: tokens.filter((t) => t.needsManualTriage).length,
    byDepartment: Object.values(byDepartment).sort((a, b) => b.total - a.total),
  };
}

function drawHeader(doc, dateLabel) {
  doc.fillColor(ACCENT).fontSize(20).font('Helvetica-Bold').text('Cura Hospital');
  doc.moveDown(0.1);
  doc.fillColor(INK).fontSize(14).font('Helvetica').text('Daily Queue Report');
  doc.moveDown(0.2);
  doc
    .fillColor(MUTED)
    .fontSize(9)
    .text(`Queue date: ${dateLabel}`)
    .text(`Generated: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`);

  doc.moveDown(0.6);
  const y = doc.y;
  doc.strokeColor(RULE).lineWidth(1).moveTo(50, y).lineTo(545, y).stroke();
  doc.moveDown(0.8);
}

function drawStats(doc, s) {
  doc.fillColor(INK).fontSize(12).font('Helvetica-Bold').text('At a glance');
  doc.moveDown(0.4);

  const rows = [
    ['Total tokens issued', money(s.totalTokens)],
    ['Completed', money(s.completed)],
    ['Still waiting', money(s.waiting)],
    ['In consultation', money(s.inProgress)],
    ['Emergency tokens', money(s.emergencies)],
    ['Flagged for manual triage', money(s.flaggedForManualTriage)],
    ['Average wait', `${s.avgWaitMinutes} min`],
    ['Average consultation', `${s.avgConsultationMinutes} min`],
  ];

  doc.fontSize(10).font('Helvetica');
  rows.forEach(([label, value]) => {
    const y = doc.y;
    doc.fillColor(MUTED).text(label, 50, y, { width: 300 });
    doc.fillColor(INK).font('Helvetica-Bold').text(value, 350, y, { width: 195, align: 'right' });
    doc.font('Helvetica');
    doc.moveDown(0.3);
  });

  doc.moveDown(0.6);
}

function drawDepartments(doc, departments) {
  doc.fillColor(INK).fontSize(12).font('Helvetica-Bold').text('By department');
  doc.moveDown(0.4);

  const cols = [
    { key: 'name', label: 'Department', x: 50, w: 200, align: 'left' },
    { key: 'total', label: 'Total', x: 250, w: 70, align: 'right' },
    { key: 'completed', label: 'Done', x: 320, w: 70, align: 'right' },
    { key: 'waiting', label: 'Waiting', x: 390, w: 70, align: 'right' },
    { key: 'emergencies', label: 'Emergency', x: 460, w: 85, align: 'right' },
  ];

  const headerY = doc.y;
  doc.fontSize(9).font('Helvetica-Bold').fillColor(MUTED);
  cols.forEach((c) => doc.text(c.label, c.x, headerY, { width: c.w, align: c.align }));
  doc.moveDown(0.3);
  const ruleY = doc.y;
  doc.strokeColor(RULE).lineWidth(0.5).moveTo(50, ruleY).lineTo(545, ruleY).stroke();
  doc.moveDown(0.4);

  if (!departments.length) {
    doc.fontSize(10).font('Helvetica-Oblique').fillColor(MUTED).text('No tokens on this date.', 50);
    return;
  }

  doc.fontSize(10).font('Helvetica').fillColor(INK);
  departments.forEach((d) => {
    const y = doc.y;
    cols.forEach((c) => doc.text(String(d[c.key]), c.x, y, { width: c.w, align: c.align }));
    doc.moveDown(0.35);
  });
}

function drawFooter(doc) {
  doc.moveDown(1.2);
  const y = doc.y;
  doc.strokeColor(RULE).lineWidth(0.5).moveTo(50, y).lineTo(545, y).stroke();
  doc.moveDown(0.4);
  doc
    .fontSize(8)
    .fillColor(MUTED)
    .font('Helvetica')
    .text('Generated by the Cura Hospital Queue Management System.', 50, doc.y, { width: 495 });
}

/**
 * Build the PDF and write it into `stream` (an HTTP response or a file stream).
 * Returns a promise that resolves when the document has finished writing.
 */
function buildDailyReport(tokens, dateLabel, stream) {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const done = new Promise((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('error', reject);
    doc.on('error', reject);
  });

  doc.pipe(stream);

  const s = summarise(tokens);
  drawHeader(doc, dateLabel);
  drawStats(doc, s);
  drawDepartments(doc, s.byDepartment);
  drawFooter(doc);

  doc.end();
  return done;
}

module.exports = { buildDailyReport, summarise };
