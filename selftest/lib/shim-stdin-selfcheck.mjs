// Scoped offline regression: node selftest/lib/shim-stdin-selfcheck.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Exact prompt_for format strings expanded with a one-rule, one-file change, no floor or instructions:
// wicked-core dfd2169b0bba90678e5609b74b40e6b421e5ae9b src/rule_check.rs:2190-2316.
// The evidence tag uses digest_bytes (:844): SHA-256 of each UTF-8 part prefixed by its u64 LE length.
// Exact stdin argv shapes: that tree's src/execute_wrapped_stdin_tests.rs:33-50,129-143;
// src/validator.rs:3660-3666 selects stdin for rule judges, including opencode (core#2078).
const prompt = readFileSync(join(here, '..', 'fixtures', 'rule-judge-stdin.txt'), 'utf8');
const nonce = '70604feb5a6a4773904258ddc6f94b13';
const dir = mkdtempSync(join(tmpdir(), 'selftest-shim-stdin-'));
const log = join(dir, 'calls.ndjson');
const env = { ...process.env, WICKED_SMOKE_SHIM_LOG: log, WICKED_SMOKE_VERDICT_FAIL_ONCE: '' };
const script = (shim) => join(here, '..', 'shims', `${shim}.mjs`);
const run = (shim, argv, input) => {
  const r = spawnSync(process.execPath, [script(shim), ...argv], { input, encoding: 'utf8', env, cwd: dir, timeout: 5000 });
  assert.ifError(r.error);
  assert.equal(r.status, 0, `${shim}: ${r.stderr}`);
  return r.stdout;
};
const framed = (output, label) => {
  assert.match(output, new RegExp(`^BEGIN VERDICTS ${nonce}\nRULE SMOKE-1001: N/A — .+src/add\\.js.+\nEND VERDICTS ${nonce}\n$`), label);
};

// Keep stdin OPEN, as a caller probing a CLI or speaking ACP does. It must get an answer
// without first closing the stream. The timeout kills only this test's child.
function withOpenStdin(shim, argv, input, expected, exitCode = 0) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script(shim), ...argv], { env, cwd: dir, stdio: 'pipe' });
    let output = '';
    let matched = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${shim} waited for stdin EOF`)); }, 5000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (expected.test(output)) { matched = true; child.stdin.end(); }
    });
    child.stderr.resume();
    child.stdin.on('error', (err) => { if (err.code !== 'EPIPE') reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try { assert.equal(code, exitCode); assert.ok(matched, `${shim}: ${output}`); resolve(); } catch (err) { reject(err); }
    });
    if (input) child.stdin.write(input);
  });
}

try {
  for (const shim of ['opencode', 'claude', 'smoke-judge', 'chat-agent', 'acp-agent']) {
    const argv = shim === 'opencode' ? ['run'] : ['-p'];
    framed(run(shim, [...argv, prompt]), `${shim}: argv stays supported`);
    framed(run(shim, argv, prompt), `${shim}: stdin must reach the rule judge`);
    // A model/settings value is not the prompt, even if it is longer than a short prompt.
    framed(run(shim, [...argv, '--model', 'a-model-name-longer-than-twenty-characters'], prompt), `${shim}: skip flag values`);
    if (shim !== 'opencode') framed(run(shim, [...argv, '--tools', '', '--output-format', 'stream-json'], prompt), `${shim}: claude carrier flags`);
    assert.match(run(shim, argv, ''), /shim: no prompt/);
    await withOpenStdin(shim, ['--version'], null, /smoke/);
    // An explicit argv prompt keeps precedence and must not wait for unused stdin to close.
    await withOpenStdin(shim, [...argv, prompt], null, new RegExp(`END VERDICTS ${nonce}`));
  }
  // Beyond Linux's one-argument limit, with the frame near the END: partial reads cannot pass.
  const long = `${'evidence: λ漢字\n'.repeat(16000)}${prompt}`;
  framed(run('opencode', ['run'], long), 'long UTF-8 stdin prompt is read to EOF');
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(calls.filter((c) => c.kind === 'rules' && c.ruleIds?.includes('SMOKE-1001')).length >= 21, 'stdin calls retain rule diagnostics');

  // ACP owns its stdin when launched without headless arguments; JSON-RPC must stay interactive.
  await withOpenStdin('acp-agent', [], '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}\n', /"id":1,.*"result":/);
  const unsupported = spawnSync(process.execPath, [script('opencode'), 'acp'], { encoding: 'utf8', env, cwd: dir, timeout: 5000 });
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stderr, /ACP transport not implemented/);
  console.log('shim stdin selfcheck: PASS (argv, stdin, long UTF-8, probes, ACP)');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
