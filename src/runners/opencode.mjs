import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createTypedError, killProcessTree } from '../retry.mjs';

/**
 * Resolve the native opencode.exe binary directly on Windows so we bypass
 * npm's opencode.ps1 / opencode.cmd shims (which can hang on piped stdin
 * and mangle Windows quoting).
 */
export function resolveOpencodeBin() {
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) {
    return process.env.OPENCODE_BIN;
  }

  if (process.platform === 'win32') {
    const candidates = [];
    const appData = process.env.APPDATA;
    if (appData) {
      candidates.push(path.join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));
    }
    try {
      const found = execFileSync('where.exe', ['opencode.exe'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      candidates.push(...found);
    } catch {
      // ignore
    }
    try {
      const ps1Found = execFileSync('where.exe', ['opencode.ps1'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const ps1 of ps1Found) {
        candidates.push(path.join(path.dirname(ps1), 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));
      }
    } catch {
      // ignore
    }

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'opencode.exe';
  }

  return 'opencode';
}

export function parseOpencodeNdjson(stdout) {
  let sessionId = null;
  const textParts = [];
  let totalInput = 0;
  let totalOutput = 0;
  let totalReasoning = 0;
  let totalCacheRead = 0;
  let toolCount = 0;
  const errors = [];

  for (const rawLine of (stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (evt.sessionID && !sessionId) {
      sessionId = evt.sessionID;
    }
    if (evt.type === 'text' && evt.part && typeof evt.part.text === 'string') {
      textParts.push(evt.part.text);
    } else if (evt.type === 'tool_use' || (evt.part && evt.part.type === 'tool')) {
      toolCount += 1;
    } else if (evt.type === 'step_finish' && evt.part && evt.part.tokens) {
      const t = evt.part.tokens;
      totalInput += Number(t.input || 0);
      totalOutput += Number(t.output || 0);
      totalReasoning += Number(t.reasoning || 0);
      totalCacheRead += Number(t.cache?.read || 0);
    } else if (evt.type === 'error') {
      errors.push(evt.error?.message || evt.message || JSON.stringify(evt));
    }
  }

  return {
    sessionId,
    text: textParts.join('').trim(),
    toolCount,
    errors,
    usage: {
      input_tokens: totalInput,
      output_tokens: totalOutput,
      thinking_tokens: totalReasoning,
      cache_read_tokens: totalCacheRead,
      total_tokens: totalInput + totalOutput + totalReasoning,
    },
  };
}

export async function runOpencode({
  cwd,
  prompt,
  model = 'opencode-go/deepseek-v4.1-flash',
  sessionId = null,
  standalone = true,
  title = null,
  timeoutMs = 45 * 60 * 1000,
  idleTimeoutMs = 5 * 60 * 1000,
  onSessionId = null,
  logger = null,
}) {
  const bin = resolveOpencodeBin();
  const args = ['run'];

  if (standalone) args.push('--standalone');
  args.push('--model', model, '--auto', '--archived', '--format', 'json');

  if (sessionId) {
    args.push('--session', sessionId);
  }
  if (title) {
    args.push('--title', title);
  }
  args.push(prompt);

  const startedAt = Date.now();
  if (logger) {
    logger.info(
      `Running opencode (${model})${sessionId ? ` [session:${sessionId.slice(0, 12)}...]` : ' [fresh session]'}...`,
    );
  }

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let hardTimedOut = false;
    let idleTimedOut = false;
    let detectedSessionId = sessionId || null;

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
    };

    child.stdout.on('data', (chunk) => {
      resetIdleTimer();
      const s = chunk.toString('utf8');
      stdout += s;
      lineBuf += s;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (logger) logger.raw(`[opencode:out] ${trimmed}\n`);
        try {
          const evt = JSON.parse(trimmed);
          if (evt.sessionID && evt.sessionID !== detectedSessionId) {
            detectedSessionId = evt.sessionID;
            if (onSessionId) {
              try {
                onSessionId(detectedSessionId);
              } catch {
                // ignore callback errors
              }
            }
          }
          if (logger && evt.type === 'tool_use' && evt.part?.tool) {
            logger.info(`  [DeepSeek tool] ${evt.part.tool}`);
          }
        } catch {
          // ignore non-json line
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      resetIdleTimer();
      const s = chunk.toString('utf8');
      stderr += s;
      if (logger) logger.raw(`[opencode:err] ${s}`);
    });

    child.on('error', (err) => {
      clearTimers();
      reject(err);
    });

    child.on('close', (code) => {
      clearTimers();
      const durationSec = (Date.now() - startedAt) / 1000;
      const parsed = parseOpencodeNdjson(stdout);
      const finalSessionId = parsed.sessionId || detectedSessionId;

      if (idleTimedOut) {
        reject(
          createTypedError(
            `opencode stalled with no output for ${Math.round(idleTimeoutMs / 1000)}s`,
            { kind: 'timeout_idle', retryable: true, sessionId: finalSessionId },
          ),
        );
        return;
      }
      if (hardTimedOut) {
        reject(
          createTypedError(
            `opencode reached max step timeout after ${Math.round(timeoutMs / 1000)}s`,
            { kind: 'timeout_hard', retryable: true, sessionId: finalSessionId },
          ),
        );
        return;
      }
      if (code !== 0) {
        reject(
          createTypedError(
            `opencode exited with code ${code}: ${(parsed.errors.join('; ') || stderr || stdout).trim().slice(0, 800)}`,
            { sessionId: finalSessionId },
          ),
        );
        return;
      }
      if (parsed.errors.length > 0 && !parsed.text) {
        reject(
          createTypedError(`opencode error event: ${parsed.errors.join('; ')}`, {
            sessionId: finalSessionId,
          }),
        );
        return;
      }
      resolve({
        ...parsed,
        sessionId: finalSessionId,
        durationSec,
      });
    });
  });
}
