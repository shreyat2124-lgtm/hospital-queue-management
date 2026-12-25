// Inngest client. One per app; the functions in functions.js register against it.
const { Inngest } = require('inngest');

const inngest = new Inngest({
  id: 'cura-hospital-queue',
  // In dev the Inngest dev server picks this up automatically.
  // In production set INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY.
  eventKey: process.env.INNGEST_EVENT_KEY,
});

module.exports = { inngest };
