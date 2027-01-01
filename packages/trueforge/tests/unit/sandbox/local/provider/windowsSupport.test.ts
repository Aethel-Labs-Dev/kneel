import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from 'winston';
import {
  buildWindowsShellInvocation,
  initSrt,
  isSrtInitialized,
  resetSrt,
  runSupervisorSession,
  srtHostBinaryNames,
  venvBinDir,
  venvPipExecutableName,
  venvPythonExecutableName,
  type SessionResult,
} from '../../../../../src/sandbox/local/core/hostRun';
import {
  LocalSandboxProvider,
  localSandboxUploadCommand,
} from '../../../../../src/sandbox/local/provider/LocalSandboxProvider';

jest.mock('../../../../../src/sandbox/local/core/hostRun', () => ({
  ...jest.requireActual('../../../../../src/sandbox/local/core/hostRun'),
  runSupervisorSession: jest.fn(),
}));

function okSession(stdoutText = ''): SessionResult {
  return {
    stdoutText,
    stderrText: '',
    exitCode: 0,
    protocolError: undefined,
    timedOut: false,
    childPid: undefined,
  };
}

afterEach(async () => {
  jest.clearAllMocks();
  await resetSrt();
});

describe('Native Windows local sandbox helpers', () => {
  it('configures Windows binaries, venv Scripts paths, and PowerShell/cmd invocations', async () => {
    expect(srtHostBinaryNames('win32')).toEqual([]);
    expect(venvBinDir('win32')).toBe('Scripts');
    expect(venvPythonExecutableName('win32')).toBe('python.exe');
    expect(venvPipExecutableName('win32')).toBe('pip.exe');

    expect(buildWindowsShellInvocation({ shell: 'powershell.exe', command: 'echo ok' })).toEqual({
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'echo ok'],
    });
    expect(buildWindowsShellInvocation({ shell: 'C:\\Windows\\System32\\cmd.exe', command: 'dir' })).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', 'dir'],
    });

    const uploadCmd = localSandboxUploadCommand('mcp-client/mcp_client.py', 'win32', 'C:\\Python312\\python.exe');
    expect(uploadCmd).toContain('C:\\Python312\\python.exe');
    expect(uploadCmd).toContain('sys.stdin.buffer.read()');

    await initSrt({ platform: 'win32' });
    expect(isSrtInitialized()).toBe(true);
    await resetSrt();
    expect(isSrtInitialized()).toBe(false);
  });

  it('runs exec, uploadFile, and downloadFile using win32 Scripts venv layout', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'tfy-win-sandbox-'));
    const codeModeParent = join(tmpdir(), 'cm');
    await mkdir(codeModeParent, { recursive: true, mode: 0o700 });
    const sandboxRoot = join(parent, 'sb1');
    await mkdir(join(sandboxRoot, '.venv', 'Scripts'), { recursive: true });
    await writeFile(join(sandboxRoot, '.venv', 'Scripts', 'python.exe'), '');
    await writeFile(join(sandboxRoot, '.venv', 'Scripts', 'pip.exe'), '');

    const provider = new LocalSandboxProvider({
      sandboxRootPathParent: parent,
      codeModeSocketParentPath: codeModeParent,
      support: {
        supported: true,
        platform: 'win32',
        shell: 'powershell.exe',
        python: 'python.exe',
      },
      logger: createLogger({ silent: true }),
    });

    try {
      expect(provider.getAdditionalInstructions()).toContain('Platform: win32');
      expect(provider.getAdditionalInstructions()).toContain('Native Windows mode');

      jest
        .mocked(runSupervisorSession)
        .mockResolvedValueOnce(okSession()) // pydantic check
        .mockResolvedValueOnce(okSession('hello-windows\n'));

      const execRes = await provider.exec({ sandboxId: sandboxRoot, command: 'Write-Output hello-windows' });
      expect(execRes).toEqual({
        success: true,
        response: { exitCode: 0, result: 'hello-windows\n' },
      });

      const calls = jest.mocked(runSupervisorSession).mock.calls;
      expect(calls[0]?.[0].command).toContain(join('.venv', 'Scripts', 'python.exe'));
      expect(calls[1]?.[0].platform).toBe('win32');

      jest.mocked(runSupervisorSession).mockResolvedValueOnce(okSession()).mockResolvedValueOnce(okSession());
      await provider.uploadFile({
        sandboxId: sandboxRoot,
        remotePath: 'uploads/test.txt',
        content: Buffer.from('abc', 'utf8'),
      });
      const uploadCall = jest.mocked(runSupervisorSession).mock.calls[3]?.[0];
      expect(uploadCall?.command).toContain('sys.stdin.buffer.read()');
      expect(uploadCall?.stdin?.toString('utf8')).toBe('abc');

      jest
        .mocked(runSupervisorSession)
        .mockResolvedValueOnce(okSession())
        .mockResolvedValueOnce(okSession('{"size":3,"isDir":false}'))
        .mockResolvedValueOnce(okSession(Buffer.from('abc', 'utf8').toString('base64')));
      const downloaded = await provider.downloadFile({ sandboxId: sandboxRoot, path: 'uploads/test.txt' });
      expect(downloaded.toString('utf8')).toBe('abc');
    } finally {
      await provider.dispose();
      await rm(parent, { recursive: true, force: true });
    }
  });
});
