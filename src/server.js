// src/server.js
// This is our Express server - the heart of our MCPA Training Bot!

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const questionService = require('./services/questionService');
const quizRoutes = require('./routes/quiz');
const chatRoutes = require('./routes/chat');
const modelRoutes = require('./routes/models');
const specRoutes = require('./routes/specs');
const examRoutes = require('./routes/exam');
const modelConfig = require('./services/modelConfig');

// Create Express application
const app = express();
const PORT = process.env.PORT || 3000;

// Load OpenAPI spec
const openapiPath = __dirname + '/../docs/openapi.yaml';
const openapiSpec = yaml.load(fs.readFileSync(openapiPath, 'utf8'));

// Middleware
app.use(cors()); // Enable CORS for frontend
app.use(express.json()); // Parse JSON bodies
app.use(express.static('public')); // Serve static files from public/

// Swagger UI
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openapiSpec, {
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'MCPA Training Bot API Docs'
}));

// Load questions on startup
console.log('🚀 Starting MCPA Training Bot...\n');
const stats = questionService.loadQuestions();
console.log(`📊 Database: ${stats.totalQuestions} questions, ${stats.totalTags} tags\n`);

// Log model configuration
const modelInfo = modelConfig.getConfigSummary();
console.log(`🤖 Active AI provider: ${modelInfo.activeProvider} (${modelInfo.activeModel})`);
for (const p of modelInfo.providers) {
  console.log(`   ${p.name}: ${p.keyDefined ? '✅ key defined' : '❌ no key'} → ${p.model}`);
}
console.log('');

// Routes
app.use('/api', quizRoutes); // Mount quiz routes
app.use('/api/chat', chatRoutes); // Mount chat routes
app.use('/api/models', modelRoutes); // Mount model configuration routes
app.use('/api/specs', specRoutes); // Mount specification content routes
app.use('/api/labs', require('./routes/labs')); // Mount the protocol lab runner (wire view backend)
app.use('/api', examRoutes); // Mount practice exam routes

// "/" is public/index.html, served by express.static above.

// Start server
// Loopback only: the labs spawn servers and hold OAuth tokens, so the app must not be reachable
// from the network. HOST=0.0.0.0 can override it deliberately.
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
  console.log(`📚 API available at http://localhost:${PORT}/api`);
  console.log(`💡 Press Ctrl+C to stop\n`);
});
