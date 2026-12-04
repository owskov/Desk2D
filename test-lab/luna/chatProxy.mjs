/**
 * Mode 2C — Hardened Loopback Chat Proxy for Desk2D's Built-in `AiAssistantPanel`.
 *
 * Security & Governance Guarantees:
 *   - Binds strictly to `127.0.0.1:0`
 *   - Answers `OPTIONS` CORS preflights (`Access-Control-Allow-Headers: Content-Type, Authorization`)
 *   - Validates `Host`, `Origin`, and per-run synthetic Bearer token
 *   - Hard-locks `model: 'gpt-6-luna'` & path `/v1/chat/completions`
 *   - Injects real upstream API key server-side ONLY (0 secrets ever stored in browser or traces!)
 *   - Chat-Boundary Tool-Call Budgeting: inspects every `choices[].message.tool_calls` array
 *     and counts EVERY individual tool call against shared `LunaGovernance` BEFORE forwarding!
 *   - 0-LLM Replay Mode: serves captured, sanitized completion JSON payloads in exact order
 *     to deterministically replay the real `AiAssistantPanel` tool-execution loop 3x with 0 LLM calls!
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { SecretRedactor } from '../harness/browser.mjs';
import { LunaGovernance } from './governance.mjs';

export async function startLunaChatProxy({
  allowedOrigin,
  governance = new LunaGovernance(),
  redactor = new SecretRedactor(),
  lockedModel = 'gpt-6-luna',
  upstreamHandler = null, // async (sanitizedBody) => openAiCompletionJson
  replayCompletions = null, // array of captured completion JSON payloads for 0-LLM replay!
}) {
  const syntheticToken = `desk2d-proxy-${crypto.randomBytes(16).toString('hex')}`;
  redactor.register(syntheticToken);

  const capturedCompletions = [];
  const capturedRequests = [];
  let replayIdx = 0;

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const isAllowedOrigin = !origin || origin === allowedOrigin;

    if (isAllowedOrigin && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(isAllowedOrigin ? 204 : 403);
      res.end();
      return;
    }

    if (!isAllowedOrigin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden origin' }));
      return;
    }

    const hostHdr = String(req.headers.host || '').toLowerCase();
    if (!hostHdr.startsWith('127.0.0.1:')) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Loopback Host required' }));
      return;
    }

    if (req.headers.authorization !== `Bearer ${syntheticToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid synthetic proxy Bearer token' }));
      return;
    }

    const url = new URL(req.url || '/', `http://${hostHdr}`);
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Only POST /v1/chat/completions is permitted' }));
      return;
    }

    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }

    // Hard-lock model on server side!
    const sanitizedReq = { ...body, model: lockedModel };
    capturedRequests.push({
      model: lockedModel,
      messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
      toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      ts: Date.now(),
    });

    let completion;
    try {
      if (Array.isArray(replayCompletions)) {
        if (replayIdx >= replayCompletions.length) {
          throw new Error(`Replay exhausted (${replayIdx}/${replayCompletions.length} completions)`);
        }
        completion = JSON.parse(JSON.stringify(replayCompletions[replayIdx++]));
      } else if (typeof upstreamHandler === 'function') {
        completion = await upstreamHandler(sanitizedReq);
      } else {
        throw new Error('Chat proxy requires either upstreamHandler or replayCompletions');
      }
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: redactor.redact(err?.message || String(err)) }));
      return;
    }

    // Record token usage against shared governance
    if (completion?.usage) {
      const uCheck = governance.recordTokenUsage({
        promptTokens: completion.usage.prompt_tokens || 0,
        completionTokens: completion.usage.completion_tokens || 0,
      });
      if (!uCheck.ok) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: uCheck.reason }));
        return;
      }
    }

    // Chat-boundary tool-call budgeting: count EVERY individual tool call in choices[].message.tool_calls BEFORE forwarding!
    let toolCallCount = 0;
    for (const ch of completion?.choices || []) {
      const tcs = ch?.message?.tool_calls;
      if (Array.isArray(tcs)) toolCallCount += tcs.length;
    }
    if (toolCallCount > 0) {
      const actBudget = governance.consumeActions(toolCallCount);
      if (!actBudget.ok) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: actBudget.reason }));
        return;
      }
    }

    const sanitizedCompletion = redactor.redactObject(completion);
    capturedCompletions.push(sanitizedCompletion);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(sanitizedCompletion));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = server.address().port;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    syntheticToken,
    capturedRequests,
    capturedCompletions,
    async close() {
      await new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
