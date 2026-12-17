import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createTypedError, killProcessTree } from '../retry.mjs';

export function resolveAgyBin() {
  if (process.env.AGY_BIN && fs.existsSync(process.env.AGY_BIN)) {
    return process.env.AGY_BIN;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    const direct = localAppData ? path.join(localAppData, 'agy', 'bin', 'agy.exe') : null;
    if (direct && fs.existsSync(direct)) return direct;
    try {
      const found = execFileSync('where.exe', ['agy.exe'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((p) => p && fs.existsSync(p));
      if (found) return found;
    } catch {
      // ignore
    }
    return 'agy.exe';
  }
  return 'agy';
}

export function parseAgyJsonOutput(stdout) {
  const trimmed = (stdout || '').trim();
  if (!trimmed) {
    throw createTypedError('agy returned empty stdout', { kind: 'parse_error', retryable: true });
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fallback: locate the last valid JSON object line or block in case warnings were printed before it
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (candidate.startsWith('{') && candidate.endsWith('}')) {
        try {
          return JSON.parse(candidate);
        } catch {
          // continue
        }
      }
    }
    throw createTypedError(`Failed to parse agy JSON output: ${trimmed.slice(0, 400)}`, {
      kind: 'parse_error',
      retryable: true,
    });
  }
}

export async function runAgyPrint({
  cwd,
  prompt,
  model = 'gemini-4-neon-high',
  mode = null,
  schemaName = null,
  schemaObj = null,
  conversationId = null,
  timeoutMs = 45 * 60 * 1000,
  idleTimeoutMs = 15 * 60 * 1000,
  logger = null,
}) {
  const bin = resolveAgyBin();
  const args = [
    '-p',
    prompt,
    '--model',
    model,
    '--dangerously-skip-permissions',
    '--output-format',
    'json',
    '--disable-slash-commands',
  ];

  if (mode) {
    args.push('--mode', mode);
  }
  if (conversationId) {
    args.push('--conversation', conversationId);
  }

  if (schemaObj) {
    const schemaDir = path.join(cwd, '.ai', 'schemas');
    fs.mkdirSync(schemaDir, { recursive: true });
    const schemaPath = path.join(schemaDir, `${schemaName || 'schema'}.json`);
    // Write UTF-8 without BOM; agy strictly rejects UTF-8 BOM in schema files.
    fs.writeFileSync(schemaPath, JSON.stringify(schemaObj), 'utf8');
    args.push('--json-schema', schemaPath);
  }

  const startedAt = Date.now();
  if (logger) {
    logger.info(`Running agy (${model})${schemaName ? ` [schema:${schemaName}]` : ''}...`);
  }

  // agy --output-format json buffers output until the turn finishes, so allow a generous idle floor
  const effectiveIdleMs = idleTimeoutMs > 0 ? Math.max(idleTimeoutMs, 15 * 60 * 1000) : 0;
  const { code, stdout, stderr, hardTimedOut, idleTimedOut } = await spawnCollect(bin, args, {
    cwd,
    timeoutMs,
    idleTimeoutMs: effectiveIdleMs,
    logger,
    tag: 'agy',
  });

  const durationSec = (Date.now() - startedAt) / 1000;
  if (idleTimedOut) {
    throw createTypedError(`agy stalled with no output for ${Math.round(effectiveIdleMs / 1000)}s`, {
      kind: 'timeout_idle',
      retryable: true,
    });
  }
  if (hardTimedOut) {
    throw createTypedError(`agy timed out after ${Math.round(timeoutMs / 1000)}s`, {
      kind: 'timeout_hard',
      retryable: true,
    });
  }
  if (code !== 0) {
    throw new Error(`agy exited with code ${code}: ${(stderr || stdout).trim().slice(0, 800)}`);
  }

  const parsed = parseAgyJsonOutput(stdout);
  if (parsed.status && parsed.status !== 'SUCCESS') {
    throw new Error(`agy status=${parsed.status}: ${parsed.error || parsed.response || ''}`);
  }

  let structuredOutput = parsed.structured_output ?? null;
  if (!structuredOutput && schemaObj && typeof parsed.response === 'string') {
    try {
      structuredOutput = JSON.parse(parsed.response.trim());
    } catch {
      // leave null
    }
  }

  return {
    text: (parsed.response || '').trim(),
    structuredOutput,
    conversationId: parsed.conversation_id || null,
    usage: parsed.usage || null,
    durationSec: parsed.duration_seconds || durationSec,
    raw: parsed,
  };
}

export async function runAgyInteractive({ cwd, initialPrompt, model = 'gemini-4-neon-high' }) {
  const bin = resolveAgyBin();
  const args = ['--model', model];
  if (initialPrompt) {
    args.push('-i', initialPrompt);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 0 }));
  });
}

function spawnCollect(bin, args, { cwd, timeoutMs, idleTimeoutMs = 0, logger, tag }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let hardTimedOut = false;
    let idleTimedOut = false;
    const startedAt = Date.now();

    const heartbeatTimer = logger
      ? setInterval(() => {
          const elapsed = Math.round((Date.now() - startedAt) / 1000);
          logger.info(`  [Neo thinking... ${elapsed}s]`);
        }, 30_000)
      : null;

    let idleTimer = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          idleTimedOut = true;
          killProcessTree(child);
        }, idleTimeoutMs);
      }
    };

    const hardTimer =
      timeoutMs > 0
        ? setTimeout(() => {
            hardTimedOut = true;
            killProcessTree(child);
          }, timeoutMs)
        : null;

    resetIdleTimer();

    const clearTimers = () => {
      if (hardTimer) clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    };

    child.stdout.on('data', (chunk) => {
      resetIdleTimer();
      const s = chunk.toString('utf8');
      stdout += s;
      if (logger) logger.raw(`[${tag}:out] ${s}`);
    });

    child.stderr.on('data', (chunk) => {
      resetIdleTimer();
      const s = chunk.toString('utf8');
      stderr += s;
      if (logger) logger.raw(`[${tag}:err] ${s}`);
    });

    child.on('error', (err) => {
      clearTimers();
      reject(err);
    });

    child.on('close', (code) => {
      clearTimers();
      resolve({ code: code ?? 1, stdout, stderr, hardTimedOut, idleTimedOut });
    });
  });
}
