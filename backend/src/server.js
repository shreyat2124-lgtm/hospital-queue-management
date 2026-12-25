// ============================================
// SERVER.JS — Yeh file poore backend ka entry point hai
// Jab "npm run dev" chalate ho, yeh file sabse pehle run hoti hai
// Yeh Express server ko start karti hai aur saari routes ko register karti hai
// ============================================

const express = require('express');       // Express framework — HTTP server banane ke liye
const http = require('http');             // Node.js ka built-in HTTP module — Socket.io ke liye zaroori hai
const { Server } = require('socket.io'); // Socket.io — real-time updates ke liye (jaise WhatsApp messages instantly aate hain)
const cors = require('cors');             // CORS — frontend (port 5173) ko backend (port 3000) se baat karne deta hai
require('dotenv').config();               // .env file se secrets load karta hai (DB password, JWT secret)

// ============================================
// ROUTE FILES IMPORT — har route file ek alag kaam karti hai
// ============================================
const authRoutes = require('./routes/auth');             // Login, Register, Get current user
const departmentRoutes = require('./routes/department'); // Departments create/list karna
const doctorRoutes = require('./routes/doctors');         // Doctors list/availability toggle
const tokenRoutes = require('./routes/tokens');           // Token book karna (patient ka appointment)
const queueRoutes = require('./routes/queues');           // Queue manage karna (doctor calls next patient)
const patientRoutes = require('./routes/patients');       // Patient apne tokens dekh sakta hai
const analyticsRoutes = require('./routes/analytics');     // Analytics aur trends dekhne ke liye
const reportRoutes = require('./routes/reports');          // PDF reports (A8)
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler'); // Central error handling
const { serve: serveInngest } = require('inngest/express'); // Background jobs (A9)
const { inngest } = require('./inngest/client');
const { functions: inngestFunctions } = require('./inngest/functions');

// ============================================
// SERVER SETUP
// ============================================
const app = express(); // Express app banao — yeh hai tumhara server object
const frontendOrigin = process.env.FRONTEND_URL || 'http://localhost:5173';

// Socket.io ke liye Express app ko HTTP server mein wrap karna padta hai
// Kyunki Socket.io raw HTTP server pe kaam karta hai, Express pe nahi
const server = http.createServer(app);

// Socket.io server banao — real-time communication ke liye
// CORS ko env ke basis par allow karo taaki local dev aur deployed frontend dono kaam kar sakein
const io = new Server(server, {
  cors: { origin: frontendOrigin, methods: ['GET', 'POST'] }
});

// io ko Express app mein store karo taaki routes mein access kar sakein
// app.set('key', value) — Express ka built-in storage hai
// Routes mein req.app.get('io') se access karenge
app.set('io', io);
// Background jobs run outside a request, so they have no `req` to read `io`
// from. This is the one handle they use to push Socket.io events.
global.__curaIo = io;

// Jab koi client (browser) Socket.io se connect karta hai
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id); // socket.id = unique ID har connection ke liye
  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

// ============================================
// MIDDLEWARES — Ye har request pe automatically chalte hain
// Jaise building ke gate pe security guards — har visitor ko check karte hain
// ============================================
app.use(cors({
  origin: frontendOrigin,
  credentials: true
}));
app.use(express.json());  // "JSON body ko parse karke req.body mein daalo"
                          // Bina iske req.body undefined hoga!

// ============================================
// ROUTES REGISTER — Har route file ko ek URL prefix pe mount karo
// Jaise building mein floors: Floor 1 = auth, Floor 2 = departments...
// ============================================
app.use('/api/auth', authRoutes);             // /api/auth/register, /api/auth/login
app.use('/api/departments', departmentRoutes); // /api/departments (GET/POST)
app.use('/api/doctors', doctorRoutes);         // /api/doctors (GET), /api/doctors/availability (PATCH)
app.use('/api/tokens', tokenRoutes);           // /api/tokens/book, /api/tokens/emergency
app.use('/api/queues', queueRoutes);           // /api/queues/call-next, /api/queues/complete, etc.
app.use('/api/patients', patientRoutes);       // /api/patients/my-tokens, /api/patients/profile
app.use('/api/analytics', analyticsRoutes);     // /api/analytics/daily, /api/analytics/trends
app.use('/api/reports', reportRoutes);          // /api/reports/daily.pdf

// Inngest's own endpoint. The Inngest dev server (npx inngest-cli dev) and the
// cloud both talk to the app through this one URL.
app.use('/api/inngest', serveInngest({ client: inngest, functions: inngestFunctions }));

// ============================================
// HEALTH CHECK — must tell the truth, not just "the process is alive".
// The old version returned ok even when PostgreSQL was completely down, so a
// monitoring tool saw green while every booking was failing.
// Now it runs one trivial query. DB down -> 503, and Docker/Kubernetes can
// stop sending traffic here.
// ============================================
const { PrismaClient } = require('@prisma/client');
const healthPrisma = new PrismaClient();

app.get('/api/health', async (req, res) => {
  const startedAt = Date.now();
  try {
    await healthPrisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ok',
      database: 'up',
      dbLatencyMs: Date.now() - startedAt,
      uptimeSeconds: Math.round(process.uptime()),
    });
  } catch (error) {
    console.error('Health check failed:', error.message);
    res.status(503).json({
      status: 'error',
      database: 'down',
      message: 'Database is unreachable',
    });
  }
});

// ============================================
// ERROR HANDLING — these two go LAST, after every route.
// notFoundHandler catches unknown URLs, errorHandler turns anything thrown
// in a route into the shared { error: { code, message } } response.
// ============================================
app.use(notFoundHandler);
app.use(errorHandler);

// ============================================
// SERVER START — Ab server ko chalu karo!
// ============================================
const PORT = process.env.PORT || 3000; // Production mein Railway apna port deta hai, locally 3000 use karo
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});