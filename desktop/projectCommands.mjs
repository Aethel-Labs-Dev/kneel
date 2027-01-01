import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const windows = process.platform === 'win32';

// Never inherit a caller's override of which repository or index Git should modify.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));

export async function git(cwd, ...args) {
  const { stdout } = await exec('git', [
    '--no-pager', '-c', 'core.hooksPath=' + (windows ? 'NUL' : '/dev/null'),
    '-c', 'core.fsmonitor=false', ...args,
  ], {
    cwd, windowsHide: true, timeout: args[0] === 'clone' ? 300_000 : 30_000,
    env: { ...gitEnv, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout.trimEnd();
}

export function validateCommand(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 8192 ||
      /[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(command)) {
    throw new Error('Provide a command of up to 8192 characters without hidden control characters.');
  }
}

// A command runs with host privileges, only after a native confirmation of the exact string.
export function startCommand(root, command) {
  validateCommand(command);
  const child = spawn(windows ? process.env.ComSpec || 'cmd.exe' : '/bin/sh',
    windows ? ['/d', '/s', '/c', '"' + command + '"'] : ['-c', command], {
      cwd: root, windowsHide: true, windowsVerbatimArguments: windows, detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        !/(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|DATABASE_URL|^ELECTRON_)/i.test(name))),
    });
  let stopped = false;
  let output = '';
  let clipped = false;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      output += chunk;
      if (output.length > 256 * 1024) {
        clipped = true;
        output = output.slice(-256 * 1024);
      }
    });
  }
  function stop() {
    if (!child.pid || stopped) return;
    stopped = true;
    if (windows) {
      execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, error => {
        if (error) child.kill();
      });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  }
  const result = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve({
      exitCode: stopped ? 130 : code ?? 1,
      output: (clipped ? '[Earlier output clipped]\n' : '') + output + (stopped ? '\n[Stopped]' : ''),
    }));
  });
  return { stop, result };
}
