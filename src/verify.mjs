import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

/**
 * Extract the body text under a level-2 markdown heading (`## ...`) until the next `## ` heading or EOF.
 */
export function extractMarkdownSection(markdown, headingPattern) {
  if (!markdown) return '';
  const lines = markdown.split(/\r?\n/);
  let capturing = false;
  const body = [];
  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      if (capturing) break;
      if (headingPattern.test(h2[1])) {
        capturing = true;
        continue;
      }
    } else if (capturing) {
      body.push(line);
    }
  }
  return body.join('\n');
}

/**
 * Extract shell commands from the `## Verify Commands` section of `.ai/plan.md`.
 * Supports fenced code blocks (```sh / ```bash / ```powershell / ```) or bullet items (`- \`cmd\``).
 */
export function extractVerifyCommandsFromPlan(planText) {
  const section = extractMarkdownSection(planText, /^verify\s+commands$/i);
  if (!section) return [];
  const commands = [];

  const fenceRegex = /```[^\r\n]*\r?\n([\s\S]*?)```/g;
  let fenceMatch;
  while ((fenceMatch = fenceRegex.exec(section)) !== null) {
    for (const rawLine of fenceMatch[1].split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      if (/^(none|n\/a|skip|无)$/i.test(line)) return [];
      commands.push(line);
    }
  }

  if (commands.length === 0) {
    for (const rawLine of section.split(/\r?\n/)) {
      const line = rawLine.trim();
      const bullet = line.match(/^[-*]\s+`([^`]+)`/);
      if (bullet && bullet[1].trim()) {
        const cmd = bullet[1].trim();
        if (/^(none|n\/a|skip|无)$/i.test(cmd)) return [];
        commands.push(cmd);
      }
    }
  }

  return commands;
}

export function detectProjectVerifyCommands(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, ''));
      const scripts = pkg.scripts || {};
      const runner = fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(cwd, 'yarn.lock'))
          ? 'yarn'
          : 'npm run';
      const picked = [];
      for (const name of ['typecheck', 'check', 'build', 'test']) {
        if (scripts[name] && !/no test specified/i.test(String(scripts[name]))) {
          picked.push(runner === 'npm run' ? `npm run ${name}` : `${runner} ${name}`);
          if (picked.length >= 2) break;
        }
      }
      if (picked.length > 0) return picked;
    } catch {
      // ignore malformed package.json
    }
  }

  if (fs.existsSync(path.join(cwd, 'gradlew.bat')) || fs.existsSync(path.join(cwd, 'gradlew'))) {
    const gradlew = process.platform === 'win32' && fs.existsSync(path.join(cwd, 'gradlew.bat')) ? '.\\gradlew.bat' : './gradlew';
    return [`${gradlew} test`];
  }

  if (fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
    return ['cargo check'];
  }

  if (fs.existsSync(path.join(cwd, 'go.mod'))) {
    return ['go test ./...'];
  }

  if (fs.existsSync(path.join(cwd, 'pyproject.toml')) || fs.existsSync(path.join(cwd, 'pytest.ini'))) {
    return ['pytest'];
  }

  return [];
}

export function resolveVerifyCommands({ cwd, config, planText = '' }) {
  if (config.noVerify) {
    return { source: 'disabled', commands: [] };
  }
  if (Array.isArray(config.verify) && config.verify.length > 0) {
    return { source: 'config/cli', commands: config.verify };
  }
  const fromPlan = extractVerifyCommandsFromPlan(planText);
  if (fromPlan.length > 0) {
    return { source: 'plan.md', commands: fromPlan };
  }
  const detected = detectProjectVerifyCommands(cwd);
  if (detected.length > 0) {
    return { source: 'auto-detect', commands: detected };
  }
  return { source: 'none', commands: [] };
}

export async function runSingleCommand(cwd, command, { timeoutMs = 5 * 60 * 1000, logger = null } = {}) {
  const isWin = process.platform === 'win32';
  const shellBin = isWin ? 'powershell.exe' : '/bin/sh';
  const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-lc', command];

  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(shellBin, shellArgs, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let output = '';
    let timedOut = false;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              child.kill('SIGTERM');
            } catch {
              // ignore
            }
          }, timeoutMs)
        : null;

    const append = (chunk) => {
      const s = chunk.toString('utf8');
      output += s;
      if (logger) logger.raw(s);
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({
        ok: false,
        command,
        exitCode: 1,
        timedOut: false,
        durationSec: (Date.now() - startedAt) / 1000,
        output: `${output}\n${err.message}`.trim(),
      });
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const exitCode = timedOut ? 124 : (code ?? 1);
      resolve({
        ok: !timedOut && exitCode === 0,
        command,
        exitCode,
        timedOut,
        durationSec: (Date.now() - startedAt) / 1000,
        output: output.trim(),
      });
    });
  });
}

export async function runVerifySuite(cwd, commands, { timeoutMs = 5 * 60 * 1000, logger = null } = {}) {
  if (!commands || commands.length === 0) {
    return { ok: true, skipped: true, results: [] };
  }

  const results = [];
  for (const command of commands) {
    if (logger) logger.info(`Verify: ${command}`);
    const res = await runSingleCommand(cwd, command, { timeoutMs, logger });
    results.push(res);
    if (!res.ok) {
      const errLogPath = path.join(cwd, '.ai', 'verify-error.log');
      fs.mkdirSync(path.dirname(errLogPath), { recursive: true });
      const truncated = res.output.length > 24_000 ? res.output.slice(-24_000) : res.output;
      fs.writeFileSync(
        errLogPath,
        `# Failed Command\n${command}\n\n# Exit Code\n${res.exitCode}${res.timedOut ? ' (TIMED OUT)' : ''}\n\n# Output\n${truncated}\n`,
        'utf8',
      );
      return {
        ok: false,
        skipped: false,
        failedCommand: command,
        exitCode: res.exitCode,
        errorLogPath: errLogPath,
        results,
      };
    }
  }

  return { ok: true, skipped: false, results };
}
