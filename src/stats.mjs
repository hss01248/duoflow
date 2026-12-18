import fs from 'node:fs';
import path from 'node:path';

export const STATS_APPENDIX_MARKER = '<!-- duoflow-stats-appendix -->';

const EMPTY_USAGE_KEYS = [
  'input_tokens',
  'output_tokens',
  'thinking_tokens',
  'cache_read_tokens',
  'total_tokens',
];

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function zeroUsage() {
  return {
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
  };
}

export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return zeroUsage();
  let input = toNumber(raw.input_tokens ?? raw.input);
  const output = toNumber(raw.output_tokens ?? raw.output);
  const thinking = toNumber(raw.thinking_tokens ?? raw.thinking ?? raw.reasoning);
  const cacheRead = toNumber(
    raw.cache_read_tokens ?? raw.cache_read ?? raw.cacheRead ?? raw.cache?.read,
  );
  const explicitTotal = toNumber(raw.total ?? raw.total_tokens);

  // Legacy/minimal fixtures sometimes only carry total_tokens; attribute it to fresh input
  // so the aggregate still reflects real consumption.
  if (input === 0 && output === 0 && thinking === 0 && cacheRead === 0 && explicitTotal > 0) {
    input = explicitTotal;
  }
  const computedTotal = input + output + thinking;
  const total = explicitTotal > 0 ? explicitTotal : computedTotal;
  return {
    input_tokens: input,
    output_tokens: output,
    thinking_tokens: thinking,
    cache_read_tokens: cacheRead,
    total_tokens: total,
  };
}

export function addUsage(target, raw) {
  const u = normalizeUsage(raw);
  for (const key of EMPTY_USAGE_KEYS) {
    target[key] = (target[key] || 0) + (u[key] || 0);
  }
  return target;
}

export function shortModelName(model) {
  const raw = String(model || '').trim();
  if (!raw) return 'unknown';
  if (raw === 'local-verify') return '(本地校验)';
  const slash = raw.lastIndexOf('/');
  return slash >= 0 && slash < raw.length - 1 ? raw.slice(slash + 1) : raw;
}

export function formatDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '0s';
  const total = Math.round(n);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h${String(remMinutes).padStart(2, '0')}m`;
}

export function formatTokens(n) {
  const value = Number(n) || 0;
  if (value <= 0) return '0';
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return `${Math.round(value)}`;
}

export function formatExactNumber(n) {
  const value = Math.round(Number(n) || 0);
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return String(str ?? '').replace(/\x1b\[[0-9;]*m/g, '');
}

function charDisplayWidth(cp) {
  if (cp === 0) return 0;
  // Control characters
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // Combining marks, variation selectors, ZWJ
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200d
  ) {
    return 0;
  }
  // East Asian Wide / Fullwidth
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(str) {
  let width = 0;
  for (const ch of stripAnsi(str)) {
    width += charDisplayWidth(ch.codePointAt(0));
  }
  return width;
}

export function padDisplay(str, width, align = 'left') {
  const s = String(str ?? '');
  const w = displayWidth(s);
  if (w >= width) return s;
  const pad = ' '.repeat(width - w);
  if (align === 'right') return `${pad}${s}`;
  if (align === 'center') {
    const left = Math.floor((width - w) / 2);
    return `${' '.repeat(left)}${s}${' '.repeat(width - w - left)}`;
  }
  return `${s}${pad}`;
}

export function truncateDisplay(str, maxWidth) {
  const s = String(str ?? '');
  if (displayWidth(s) <= maxWidth) return s;
  if (maxWidth <= 1) return '…';
  let out = '';
  let width = 0;
  for (const ch of s) {
    const w = charDisplayWidth(ch.codePointAt(0));
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return `${out}…`;
}

export function renderBoxTable({ title = '', headers = [], rows = [], aligns = [] } = {}) {
  const normalizedRows = rows.map((row) =>
    Array.isArray(row)
      ? { cells: row, total: false }
      : { cells: row.cells || [], total: Boolean(row.total) },
  );
  const colCount = headers.length || Math.max(0, ...normalizedRows.map((r) => r.cells.length), 0);
  if (colCount === 0) return '';

  const widths = new Array(colCount).fill(0);
  for (let i = 0; i < colCount; i += 1) {
    widths[i] = displayWidth(headers[i] ?? '');
  }
  for (const row of normalizedRows) {
    for (let i = 0; i < colCount; i += 1) {
      widths[i] = Math.max(widths[i], displayWidth(row.cells[i] ?? ''));
    }
  }

  const innerWidth = widths.reduce((sum, w) => sum + w, 0) + 2 * colCount + (colCount - 1);
  const formatRow = (cells) =>
    `│ ${cells
      .map((cell, idx) => padDisplay(cell ?? '', widths[idx] ?? 0, aligns[idx] || 'left'))
      .join(' │ ')} │`;

  const lines = [];
  if (title) {
    const titleText = `─ ${title} `;
    const fillLen = Math.max(0, innerWidth - displayWidth(titleText));
    lines.push(`┌${titleText}${'─'.repeat(fillLen)}┐`);
  } else {
    lines.push(`┌${'─'.repeat(innerWidth)}┐`);
  }
  if (headers.length > 0) {
    lines.push(formatRow(headers));
    lines.push(`├${'─'.repeat(innerWidth)}┤`);
  }
  normalizedRows.forEach((row, idx) => {
    if (row.total && idx > 0) {
      lines.push(`├${'─'.repeat(innerWidth)}┤`);
    }
    lines.push(formatRow(row.cells));
  });
  lines.push(`└${'─'.repeat(innerWidth)}┘`);
  return lines.join('\n');
}

export function renderShareBar(share, width = 10) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0));
  let filled = Math.round(clamped * width);
  if (clamped > 0 && filled === 0) filled = 1;
  if (clamped < 1 && filled === width) filled = width - 1;
  const pct = Math.round(clamped * 100);
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)} ${String(pct).padStart(3, ' ')}%`;
}

function normalizeCallRecord(call, index) {
  const runner = call.runner || 'unknown';
  const kind = call.kind || (runner === 'verify' ? 'verify' : 'model');
  const usage = kind === 'verify' ? zeroUsage() : normalizeUsage(call.usage);
  return {
    index,
    step: call.step || call.stage || 'unknown',
    stage: call.stage || call.step || 'unknown',
    runner,
    model: call.model || (kind === 'verify' ? 'local-verify' : 'unknown'),
    kind,
    attempt: Number(call.attempt || 0),
    durationSec: Math.max(0, Number(call.durationSec || 0)),
    ok: call.ok !== false,
    usage,
    finishedAt: call.finishedAt || null,
  };
}

export function legacyStepsToCalls(state = {}) {
  const calls = [];
  for (const [step, info] of Object.entries(state.steps || {})) {
    if (!info || info.skipped || info.fallback) continue;
    if (info.runner !== 'agy' && info.runner !== 'opencode') continue;
    const model =
      info.model ||
      (info.runner === 'agy'
        ? state.config?.neoModel || 'gemini-4-neon-high'
        : state.config?.coderModel || 'opencode-go/deepseek-v4.1-flash');
    calls.push({
      step,
      stage: step,
      runner: info.runner,
      model,
      kind: 'model',
      attempt: 0,
      durationSec: Math.max(0, Number(info.durationSec || 0)),
      ok: true,
      usage: normalizeUsage(info.usage),
      finishedAt: info.finishedAt || null,
    });
  }
  return calls;
}

/**
 * Append one call record to the run-wide ledger `state.calls[]`.
 * If resuming a pre-ledger state, legacy `state.steps` entries are migrated first
 * so historical usage is never lost or double-counted.
 */
export function appendCall(state, call = {}) {
  if (!Array.isArray(state.calls)) {
    state.calls = legacyStepsToCalls(state);
  }
  const kind = call.kind || (call.runner === 'verify' ? 'verify' : 'model');
  const record = {
    step: call.step || call.stage || 'unknown',
    stage: call.stage || call.step || 'unknown',
    runner: call.runner || 'unknown',
    model: call.model || (kind === 'verify' ? 'local-verify' : 'unknown'),
    kind,
    attempt: Number(call.attempt || 0),
    durationSec: Math.max(0, Number(call.durationSec || 0)),
    ok: call.ok !== false,
    usage: kind === 'verify' ? zeroUsage() : normalizeUsage(call.usage),
    finishedAt: call.finishedAt || new Date().toISOString(),
  };
  if (call.error) record.error = String(call.error).slice(0, 300);
  state.calls.push(record);
  return record;
}

export function computeRunStats(state = {}) {
  const rawCalls = Array.isArray(state.calls) ? state.calls : legacyStepsToCalls(state);
  const calls = rawCalls.map((call, idx) => normalizeCallRecord(call, idx));
  const modelCalls = calls.filter((c) => c.kind !== 'verify');
  const verifyCalls = calls.filter((c) => c.kind === 'verify');

  const stepMap = new Map();
  for (const call of modelCalls) {
    if (!stepMap.has(call.step)) {
      stepMap.set(call.step, {
        step: call.step,
        models: [],
        modelSet: new Set(),
        stages: [],
        callCount: 0,
        durationSec: 0,
        usage: zeroUsage(),
      });
    }
    const group = stepMap.get(call.step);
    group.callCount += 1;
    group.durationSec += call.durationSec;
    addUsage(group.usage, call.usage);
    if (!group.modelSet.has(call.model)) {
      group.modelSet.add(call.model);
      group.models.push(shortModelName(call.model));
    }
    if (call.stage && !group.stages.includes(call.stage)) {
      group.stages.push(call.stage);
    }
  }
  const stepRows = [...stepMap.values()].map(({ modelSet, ...rest }) => rest);

  const modelMap = new Map();
  for (const call of modelCalls) {
    if (!modelMap.has(call.model)) {
      modelMap.set(call.model, {
        modelKey: call.model,
        model: call.model,
        shortModel: shortModelName(call.model),
        isVerify: false,
        callCount: 0,
        durationSec: 0,
        usage: zeroUsage(),
      });
    }
    const group = modelMap.get(call.model);
    group.callCount += 1;
    group.durationSec += call.durationSec;
    addUsage(group.usage, call.usage);
  }

  const totalsUsage = zeroUsage();
  let totalDurationSec = 0;
  for (const call of calls) {
    totalDurationSec += call.durationSec;
    if (call.kind !== 'verify') addUsage(totalsUsage, call.usage);
  }

  const verifyDurationSec = verifyCalls.reduce((sum, c) => sum + c.durationSec, 0);
  const verifySummary = {
    callCount: verifyCalls.length,
    durationSec: verifyDurationSec,
  };

  const modelRows = [...modelMap.values()].sort(
    (a, b) => b.durationSec - a.durationSec || a.shortModel.localeCompare(b.shortModel),
  );
  if (verifyCalls.length > 0) {
    modelRows.push({
      modelKey: '__local_verify__',
      model: 'local-verify',
      shortModel: '(本地校验)',
      isVerify: true,
      callCount: verifyCalls.length,
      durationSec: verifyDurationSec,
      usage: null,
    });
  }
  const shareBase = totalDurationSec > 0 ? totalDurationSec : 1;
  for (const row of modelRows) {
    row.share = totalDurationSec > 0 ? row.durationSec / shareBase : 0;
  }

  let wallTimeSec = 0;
  if (state.startedAt) {
    const start = new Date(state.startedAt).getTime();
    const endSource = state.finishedAt || state.updatedAt || new Date().toISOString();
    const end = new Date(endSource).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      wallTimeSec = (end - start) / 1000;
    }
  }

  return {
    calls,
    modelCalls,
    verifyCalls,
    stepRows,
    modelRows,
    verify: verifySummary,
    totals: {
      callCount: calls.length,
      modelCallCount: modelCalls.length,
      durationSec: totalDurationSec,
      usage: totalsUsage,
    },
    wallTimeSec,
    status: state.status || null,
  };
}

export function formatCallSummary(call) {
  const usage = normalizeUsage(call.usage);
  const model = shortModelName(call.model);
  return `[${call.stage || call.step}] ${formatDuration(call.durationSec)} | ${model} | in ${formatTokens(usage.input_tokens)} (cache ${formatTokens(usage.cache_read_tokens)}) · out ${formatTokens(usage.output_tokens)} (think ${formatTokens(usage.thinking_tokens)})`;
}

export function renderStatsTables(stats, { title = '' } = {}) {
  if (!stats || !stats.calls || stats.calls.length === 0) return '';
  const u = stats.totals.usage;
  const stepHeaders = ['步骤', '模型', '调用', '耗时', '输入(新)', '缓存命中', '输出', '思考'];
  const stepRows = stats.stepRows.map((row) => [
    row.step,
    row.models.join(' + ') || '-',
    String(row.callCount),
    formatDuration(row.durationSec),
    formatTokens(row.usage.input_tokens),
    formatTokens(row.usage.cache_read_tokens),
    formatTokens(row.usage.output_tokens),
    formatTokens(row.usage.thinking_tokens),
  ]);
  if (stats.verify.callCount > 0) {
    stepRows.push([
      '(本地校验)',
      '-',
      String(stats.verify.callCount),
      formatDuration(stats.verify.durationSec),
      '-',
      '-',
      '-',
      '-',
    ]);
  }
  stepRows.push({
    cells: [
      '合计',
      '-',
      String(stats.totals.callCount),
      formatDuration(stats.totals.durationSec),
      formatTokens(u.input_tokens),
      formatTokens(u.cache_read_tokens),
      formatTokens(u.output_tokens),
      formatTokens(u.thinking_tokens),
    ],
    total: true,
  });

  const stepTable = renderBoxTable({
    title: title ? `${title} · 步骤明细 (Step Breakdown)` : '步骤明细 (Step Breakdown)',
    headers: stepHeaders,
    rows: stepRows,
    aligns: ['left', 'left', 'right', 'right', 'right', 'right', 'right', 'right'],
  });

  const modelHeaders = ['模型', '调用', '耗时 & 占比', '输入(新)', '缓存命中', '输出', '思考'];
  const modelRows = stats.modelRows.map((row) => {
    const tokens = row.isVerify
      ? ['-', '-', '-', '-']
      : [
          formatTokens(row.usage.input_tokens),
          formatTokens(row.usage.cache_read_tokens),
          formatTokens(row.usage.output_tokens),
          formatTokens(row.usage.thinking_tokens),
        ];
    return [
      row.shortModel,
      String(row.callCount),
      `${formatDuration(row.durationSec)} ${renderShareBar(row.share)}`,
      ...tokens,
    ];
  });
  modelRows.push({
    cells: [
      '合计',
      String(stats.totals.callCount),
      `${formatDuration(stats.totals.durationSec)} ${renderShareBar(1)}`,
      formatTokens(u.input_tokens),
      formatTokens(u.cache_read_tokens),
      formatTokens(u.output_tokens),
      formatTokens(u.thinking_tokens),
    ],
    total: true,
  });

  const modelTable = renderBoxTable({
    title: '分模型汇总 (By Model)',
    headers: modelHeaders,
    rows: modelRows,
    aligns: ['left', 'right', 'left', 'right', 'right', 'right', 'right'],
  });

  return `${stepTable}\n\n${modelTable}`;
}

function escapeMdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function mdRow(cells) {
  return `| ${cells.map(escapeMdCell).join(' | ')} |`;
}

export function renderStatsMarkdown(stats, { includeSteps = true } = {}) {
  if (!stats || !stats.calls || stats.calls.length === 0) return '_No model calls recorded._';
  const lines = [];
  const totalUsage = stats.totals.usage;

  if (includeSteps) {
    lines.push('### 分步骤统计', '');
    lines.push(mdRow(['步骤', '模型', '调用', '耗时', '输入(新)', '缓存命中', '输出', '思考']));
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const row of stats.stepRows) {
      lines.push(
        mdRow([
          row.step,
          row.models.join(' + ') || '-',
          row.callCount,
          formatDuration(row.durationSec),
          formatExactNumber(row.usage.input_tokens),
          formatExactNumber(row.usage.cache_read_tokens),
          formatExactNumber(row.usage.output_tokens),
          formatExactNumber(row.usage.thinking_tokens),
        ]),
      );
    }
    if (stats.verify.callCount > 0) {
      lines.push(
        mdRow([
          '(本地校验)',
          '-',
          stats.verify.callCount,
          formatDuration(stats.verify.durationSec),
          '-',
          '-',
          '-',
          '-',
        ]),
      );
    }
    lines.push(
      mdRow([
        '**合计**',
        '-',
        stats.totals.callCount,
        formatDuration(stats.totals.durationSec),
        formatExactNumber(totalUsage.input_tokens),
        formatExactNumber(totalUsage.cache_read_tokens),
        formatExactNumber(totalUsage.output_tokens),
        formatExactNumber(totalUsage.thinking_tokens),
      ]),
    );
    lines.push('');
  }

  lines.push('### 分模型统计', '');
  lines.push(mdRow(['模型', '调用', '耗时', '占比', '输入(新)', '缓存命中', '输出', '思考']));
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of stats.modelRows) {
    const pct = `${Math.round((row.share || 0) * 100)}%`;
    const tokens = row.isVerify
      ? ['-', '-', '-', '-']
      : [
          formatExactNumber(row.usage.input_tokens),
          formatExactNumber(row.usage.cache_read_tokens),
          formatExactNumber(row.usage.output_tokens),
          formatExactNumber(row.usage.thinking_tokens),
        ];
    lines.push(
      mdRow([
        row.shortModel,
        row.callCount,
        formatDuration(row.durationSec),
        pct,
        ...tokens,
      ]),
    );
  }
  lines.push(
    mdRow([
      '**合计**',
      stats.totals.callCount,
      formatDuration(stats.totals.durationSec),
      stats.totals.durationSec > 0 ? '100%' : '0%',
      formatExactNumber(totalUsage.input_tokens),
      formatExactNumber(totalUsage.cache_read_tokens),
      formatExactNumber(totalUsage.output_tokens),
      formatExactNumber(totalUsage.thinking_tokens),
    ]),
  );
  lines.push('');
  lines.push(
    `- **端到端耗时（Wall Time）**：${formatDuration(stats.wallTimeSec)} ｜ **模型+校验调用合计耗时**：${formatDuration(stats.totals.durationSec)} ｜ **本地校验耗时**：${formatDuration(stats.verify.durationSec)}`,
  );
  lines.push(
    `- **模型调用次数**：${stats.totals.modelCallCount} ｜ **本地校验次数**：${stats.verify.callCount} ｜ **Token 合计（新输入）**：${formatExactNumber(totalUsage.input_tokens)} ｜ **缓存命中**：${formatExactNumber(totalUsage.cache_read_tokens)} ｜ **输出**：${formatExactNumber(totalUsage.output_tokens)}（含思考 ${formatExactNumber(totalUsage.thinking_tokens)}）`,
  );
  return lines.join('\n');
}

export function renderStatsAppendix(stats) {
  return [
    '---',
    '',
    '## 附录：执行耗时与 Token 统计（分模型）',
    '',
    STATS_APPENDIX_MARKER,
    '',
    renderStatsMarkdown(stats),
    '',
  ].join('\n');
}

export function collectArchiveStats(cwd) {
  const archiveRoot = path.join(cwd, '.ai', 'archive');
  const runs = [];
  let dirs = [];
  if (fs.existsSync(archiveRoot)) {
    try {
      dirs = fs
        .readdirSync(archiveRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch {
      dirs = [];
    }
  }

  for (const name of dirs) {
    const statePath = path.join(archiveRoot, name, 'state.json');
    if (!fs.existsSync(statePath)) continue;
    try {
      const raw = fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, '');
      const state = JSON.parse(raw);
      const stats = computeRunStats(state);
      runs.push({
        name,
        status: state.status || 'unknown',
        startedAt: state.startedAt || null,
        finishedAt: state.finishedAt || null,
        stats,
      });
    } catch {
      // Skip malformed archive entries
    }
  }

  const modelMap = new Map();
  let totalCallCount = 0;
  let totalDurationSec = 0;
  let verifyCallCount = 0;
  let verifyDurationSec = 0;
  const totalUsage = zeroUsage();

  for (const run of runs) {
    for (const row of run.stats.modelRows) {
      const key = row.isVerify ? '__local_verify__' : row.modelKey;
      if (!modelMap.has(key)) {
        modelMap.set(key, {
          modelKey: key,
          shortModel: row.shortModel,
          isVerify: Boolean(row.isVerify),
          callCount: 0,
          durationSec: 0,
          usage: zeroUsage(),
        });
      }
      const agg = modelMap.get(key);
      agg.callCount += row.callCount;
      agg.durationSec += row.durationSec;
      if (!row.isVerify) addUsage(agg.usage, row.usage);
    }
    totalCallCount += run.stats.totals.callCount;
    totalDurationSec += run.stats.totals.durationSec;
    addUsage(totalUsage, run.stats.totals.usage);
    verifyCallCount += run.stats.verify.callCount;
    verifyDurationSec += run.stats.verify.durationSec;
  }

  const modelRows = [...modelMap.values()].sort(
    (a, b) => b.durationSec - a.durationSec || a.shortModel.localeCompare(b.shortModel),
  );
  const shareBase = totalDurationSec > 0 ? totalDurationSec : 1;
  for (const row of modelRows) {
    row.share = totalDurationSec > 0 ? row.durationSec / shareBase : 0;
    if (row.isVerify) row.usage = null;
  }

  return {
    runs,
    modelRows,
    verify: { callCount: verifyCallCount, durationSec: verifyDurationSec },
    totals: {
      runCount: runs.length,
      callCount: totalCallCount,
      durationSec: totalDurationSec,
      usage: totalUsage,
    },
  };
}

export function renderHistoricalStats(hist) {
  if (!hist || !hist.runs || hist.runs.length === 0) {
    return 'No archived DuoFlow runs found under .ai/archive/.';
  }
  const u = hist.totals.usage;
  const modelHeaders = ['模型', '调用', '总耗时 & 占比', '输入(新)', '缓存命中', '输出', '思考'];
  const modelRows = hist.modelRows.map((row) => {
    const tokens = row.isVerify
      ? ['-', '-', '-', '-']
      : [
          formatTokens(row.usage.input_tokens),
          formatTokens(row.usage.cache_read_tokens),
          formatTokens(row.usage.output_tokens),
          formatTokens(row.usage.thinking_tokens),
        ];
    return [
      row.shortModel,
      String(row.callCount),
      `${formatDuration(row.durationSec)} ${renderShareBar(row.share)}`,
      ...tokens,
    ];
  });
  modelRows.push({
    cells: [
      '合计',
      String(hist.totals.callCount),
      `${formatDuration(hist.totals.durationSec)} ${renderShareBar(1)}`,
      formatTokens(u.input_tokens),
      formatTokens(u.cache_read_tokens),
      formatTokens(u.output_tokens),
      formatTokens(u.thinking_tokens),
    ],
    total: true,
  });
  const runLabel = hist.runs.length === 1 ? '1 Archived Run' : `${hist.runs.length} Archived Runs`;
  const modelTable = renderBoxTable({
    title: `分模型汇总 (${runLabel})`,
    headers: modelHeaders,
    rows: modelRows,
    aligns: ['left', 'right', 'left', 'right', 'right', 'right', 'right'],
  });

  const runHeaders = ['任务', '状态', '端到端', '调用耗时', '调用', '输入(新)', '缓存命中', '输出', '思考'];
  const runRows = hist.runs.map((run) => {
    const ru = run.stats.totals.usage;
    return [
      truncateDisplay(run.name, 36),
      run.status,
      formatDuration(run.stats.wallTimeSec),
      formatDuration(run.stats.totals.durationSec),
      String(run.stats.totals.callCount),
      formatTokens(ru.input_tokens),
      formatTokens(ru.cache_read_tokens),
      formatTokens(ru.output_tokens),
      formatTokens(ru.thinking_tokens),
    ];
  });
  const runTable = renderBoxTable({
    title: '历次任务 (Runs)',
    headers: runHeaders,
    rows: runRows,
    aligns: ['left', 'left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'],
  });

  return `${modelTable}\n\n${runTable}`;
}
