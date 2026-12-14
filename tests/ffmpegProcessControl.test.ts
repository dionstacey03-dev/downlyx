import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isChildProcessRunning } from '../server/worker/ffmpegProcessor.ts';

describe('FFmpeg child-process termination', () => {
  it('keeps escalating when a signal was sent but the child has not exited', () => {
    const signaledChild = { exitCode: null, signalCode: null, killed: true };
    assert.equal(isChildProcessRunning(signaledChild), true);
  });

  it('stops escalation after the child exits', () => {
    const exitedChild = { exitCode: 0, signalCode: null, killed: true };
    const signaledAndExitedChild = { exitCode: null, signalCode: 'SIGTERM' as const, killed: true };
    assert.equal(isChildProcessRunning(exitedChild), false);
    assert.equal(isChildProcessRunning(signaledAndExitedChild), false);
  });
  it('does not force process exit before the final worker event can flush', () => {
    const workerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'server/worker/workerProcess.ts'),
      'utf8'
    );
    assert.doesNotMatch(workerSource, /process\\.exit\\(/);
    assert.match(workerSource, /MAX_WORKER_INPUT_BYTES = 16 \\* 1024/);
  });

});
