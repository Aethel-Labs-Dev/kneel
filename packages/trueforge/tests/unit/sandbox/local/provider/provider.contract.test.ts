import { accessSync, constants as fsConstants } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createLogger } from 'winston';
import { runSandboxProviderContractSuite } from '../../../../../../trueforge-core/tests/core/sandbox/provider/sandboxProviderContractSuite';
import { srtHostBinaryNames } from '../../../../../src/sandbox/local/core/hostRun';
import { LocalSandboxProvider } from '../../../../../src/sandbox/local/provider/LocalSandboxProvider';

function findMissingHostBinary(): string | undefined {
  if (process.platform !== 'darwin' && process.platform !== 'linux' && process.platform !== 'win32') {
    return process.platform;
  }
  const required = srtHostBinaryNames(process.platform);
  if (required.length === 0) {
    return undefined;
  }
  const pathDirs = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean);
  for (const name of required) {
    const found = pathDirs.some(dir => {
      try {
        accessSync(join(dir, name), fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!found) {
      return name;
    }
  }
  return undefined;
}

const missingBinary = findMissingHostBinary();
const describeContract = missingBinary === undefined ? describe : describe.skip;

describeContract('LocalSandboxProvider (SandboxProvider contract)', () => {
  runSandboxProviderContractSuite(async () => {
    const support = await LocalSandboxProvider.isSupported();
    if (!support.supported) {
      throw new Error(`Local sandbox not supported: ${support.reason}`);
    }
    const sandboxRootPathParent = await mkdtemp(join(tmpdir(), 'tfy-local-sandbox-contract-'));
    // Short path: macOS tmpdir ~48 bytes; keep parent ≤65 for Code Mode UDS.
    const codeModeSocketParentPath = join(tmpdir(), 'cm');
    await mkdir(codeModeSocketParentPath, { recursive: true, mode: 0o700 });
    const provider = new LocalSandboxProvider({
      sandboxRootPathParent,
      codeModeSocketParentPath,
      support,
      logger: createLogger({ silent: true }),
    });
    return {
      provider,
      dispose: async () => {
        await provider.dispose();
        await rm(sandboxRootPathParent, { recursive: true, force: true });
      },
    };
  });
});
