'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  beginAcquisitionJournal,
  appendJournalRecord,
  inspectJournal
} = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');
const {
  openWindowsAcquisitionJournalRecoverySession
} = require('../../packages/runtime-config/windows-acquisition-journal-recovery.cjs');

const SOURCE_HELPER = path.resolve(__dirname, '../../packages/runtime-config/windows-host-bootstrap.ps1');

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

function replaceOnce(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) throw new Error('Journaled Host clone patch anchor mismatch (' + label + '): ' + count);
  return source.replace(before, () => after);
}

function replaceAllExact(source, before, after, expectedCount, label) {
  const count = source.split(before).length - 1;
  if (count !== expectedCount) {
    throw new Error('Journaled Host clone patch anchor mismatch (' + label + '): expected ' + expectedCount + ', found ' + count);
  }
  return source.split(before).join(after);
}

function replaceBlock(source, start, end, replacement, label) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to <= from) throw new Error('Journaled Host clone block not found: ' + label);
  return source.slice(0, from) + replacement + '\n\n' + source.slice(to);
}

function joinLines(items) {
  return items.join('\n');
}

function createJournaledHelper(destination) {
  let source = fs.readFileSync(SOURCE_HELPER, 'utf8').replace(/\r\n/g, '\n');

  source = replaceOnce(source,
    'NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool requireChildWrite)',
    'NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool requireChildWrite, string eaValue = null)',
    'OpenDirectory signature');
  source = replaceOnce(source,
    'existingAccess, createAccess, FILE_ATTRIBUTE_DIRECTORY, options);',
    'existingAccess, createAccess, FILE_ATTRIBUTE_DIRECTORY, options, eaValue);',
    'OpenDirectory EA forwarding');
  source = replaceOnce(source,
    'NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool readWrite)',
    'NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool readWrite, string eaValue = null)',
    'OpenFile signature');
  source = replaceOnce(source,
    'existingAccess, createAccess, FILE_ATTRIBUTE_NORMAL, options);',
    'existingAccess, createAccess, FILE_ATTRIBUTE_NORMAL, options, eaValue);',
    'OpenFile EA forwarding');
  source = replaceOnce(source,
    'NtLeaseEntry parent, string name, string inputPath, bool directory, bool createIfMissing,\n        uint existingAccess, uint createAccess, uint fileAttributes, uint createOptions)',
    'NtLeaseEntry parent, string name, string inputPath, bool directory, bool createIfMissing,\n        uint existingAccess, uint createAccess, uint fileAttributes, uint createOptions, string eaValue)',
    'OpenRelative signature');
  source = replaceOnce(source,
    'parent.Handle, name, createAccess, fileAttributes, FILE_CREATE, createOptions, out createdHandle);',
    'parent.Handle, name, createAccess, fileAttributes, FILE_CREATE, createOptions, eaValue, out createdHandle);',
    'FILE_CREATE EA forwarding');
  source = replaceOnce(source,
    'parent.Handle, name, existingAccess, fileAttributes, FILE_OPEN, createOptions, out openedHandle);',
    'parent.Handle, name, existingAccess, fileAttributes, FILE_OPEN, createOptions, null, out openedHandle);',
    'FILE_OPEN no-EA forwarding');
  source = replaceOnce(source,
    'uint disposition, uint createOptions, out SafeFileHandle result)',
    'uint disposition, uint createOptions, string eaValue, out SafeFileHandle result)',
    'CreateRelative signature');
  source = replaceOnce(source,
    '            FILE_OPEN,\n            options,\n            out deleteHandle);',
    '            FILE_OPEN,\n            options,\n            null,\n            out deleteHandle);',
    'rollback FILE_OPEN has no creation EA');

  source = replaceOnce(source,
    '        IntPtr nameBuffer = Marshal.StringToHGlobalUni(name);\n        IntPtr unicodeBuffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NtLeaseUnicodeString)));',
    '        IntPtr nameBuffer = Marshal.StringToHGlobalUni(name);\n        IntPtr unicodeBuffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NtLeaseUnicodeString)));\n        IntPtr eaBuffer = IntPtr.Zero;\n        int eaLength = 0;',
    'EA native buffer declarations');
  const eaSetup = joinLines([
    '            if (disposition == FILE_CREATE && !String.IsNullOrEmpty(eaValue))',
    '            {',
    '                if (eaValue.Length != 65 || eaValue[32] != \':\')',
    '                    throw new NtLeaseException("INVALID_OBJECT_EA_VALUE", name, 0);',
    '                byte[] eaNameBytes = Encoding.ASCII.GetBytes("OBLIVION_ACQ_OBJECT");',
    '                byte[] eaValueBytes = Encoding.ASCII.GetBytes(eaValue);',
    '                byte[] eaBytes = new byte[8 + eaNameBytes.Length + 1 + eaValueBytes.Length];',
    '                eaBytes[5] = (byte)eaNameBytes.Length;',
    '                BitConverter.GetBytes((ushort)eaValueBytes.Length).CopyTo(eaBytes, 6);',
    '                eaNameBytes.CopyTo(eaBytes, 8);',
    '                eaBytes[8 + eaNameBytes.Length] = 0;',
    '                eaValueBytes.CopyTo(eaBytes, 9 + eaNameBytes.Length);',
    '                eaBuffer = Marshal.AllocHGlobal(eaBytes.Length);',
    '                eaLength = eaBytes.Length;',
    '                Marshal.Copy(eaBytes, 0, eaBuffer, eaBytes.Length);',
    '            }',
    '',
    '            NtLeaseIoStatusBlock ioStatus;'
  ]);
  source = replaceOnce(source,
    '            NtLeaseIoStatusBlock ioStatus;\n            IntPtr rawHandle;\n            int status = NtCreateFile(',
    eaSetup + '\n            IntPtr rawHandle;\n            int status = NtCreateFile(',
    'EA setup');
  source = replaceOnce(source,
    '                createOptions,\n                IntPtr.Zero,\n                0);',
    '                createOptions,\n                eaBuffer,\n                (uint)eaLength);',
    'NtCreateFile EA arguments');
  source = replaceOnce(source,
    '            Marshal.FreeHGlobal(unicodeBuffer);\n            Marshal.FreeHGlobal(nameBuffer);',
    '            if (eaBuffer != IntPtr.Zero) Marshal.FreeHGlobal(eaBuffer);\n            Marshal.FreeHGlobal(unicodeBuffer);\n            Marshal.FreeHGlobal(nameBuffer);',
    'EA buffer cleanup');

  source = replaceOnce(source,
    'Add-Type -TypeDefinition $nativeSource -Language CSharp',
    'Add-Type -TypeDefinition $nativeSource -Language CSharp\n$script:JournalEnabled = $false\n$script:JournalTxId = $null\n$script:JournalFaultTarget = $null',
    'journal state');

  const protocolFunctions = joinLines([
    'function Invoke-HostFault([string]$Point) {',
    '    $configured = [Environment]::GetEnvironmentVariable(\'OBLIVION_HOST_JOURNALED_FAULT\')',
    '    $target = [string]$script:JournalFaultTarget',
    '    if ([string]::Equals($configured, $Point, [System.StringComparison]::Ordinal) -or',
    '        (-not [string]::IsNullOrWhiteSpace($target) -and [string]::Equals($configured, ($Point + \':\' + $target), [System.StringComparison]::Ordinal))) { exit 73 }',
    '}',
    '',
    'function Send-JournalMessage($Value) {',
    '    Write-JsonLine $Value',
    '    $line = [Console]::In.ReadLine()',
    '    if ($null -eq $line) { Stop-Bootstrap \'JOURNAL_PARENT_PIPE_CLOSED\' \'Journal owner pipe closed during a durable acquisition step.\' }',
    '    $response = ConvertFrom-Json -InputObject $line -ErrorAction Stop',
    '    if ($response.ok -ne $true) {',
    '        $code = if ($response.code -is [string]) { $response.code } else { \'JOURNAL_OWNER_REJECTED_REQUEST\' }',
    '        Stop-Bootstrap $code \'The journal owner rejected an acquisition step.\'',
    '    }',
    '    return $response',
    '}'
  ]);
  source = replaceOnce(source,
    'function Write-JsonLine($Value) {',
    protocolFunctions + '\n\nfunction Write-JsonLine($Value) {',
    'journal protocol functions');

  const openTargetReplacement = joinLines([
    'function Open-TargetPath([string]$Path, [string]$AnchorPath, $AnchorEntry, [string]$ExpectedType, [string]$AllowedRootIdentity) {',
    '    if (-not (Test-StrictChild $AnchorPath $Path)) { Stop-Bootstrap \'PATH_OUTSIDE_TRUSTED_ALLOWED_ROOT\' $Path }',
    '    $suffix = (Normalize-ComparePath $Path).Substring((Normalize-ComparePath $AnchorPath).Length).TrimStart([char]\'\\\')',
    '    $parts = @($suffix.Split([char]\'\\\', [System.StringSplitOptions]::RemoveEmptyEntries))',
    '    if ($parts.Count -lt 1) { Stop-Bootstrap \'DEDICATED_PATH_REQUIRED\' $Path }',
    '    $parent = $AnchorEntry',
    '    $currentInput = $AnchorPath',
    '    for ($i = 0; $i -lt $parts.Count; $i++) {',
    '        $currentInput = Join-InputPath $currentInput $parts[$i]',
    '        $script:JournalFaultTarget = $currentInput',
    '        $isFinal = ($i -eq ($parts.Count - 1))',
    '        $objectType = if ($isFinal -and $ExpectedType -eq \'file\') { \'file\' } else { \'directory\' }',
    '        $intentAck = Send-JournalMessage ([pscustomobject]@{',
    '            type = \'create-intent-request\'',
    '            allowedRootIdentity = $AllowedRootIdentity',
    '            parentIdentity = $parent.FileIdentity',
    '            parentPath = $parent.InputPath',
    '            leafName = $parts[$i]',
    '            objectType = $objectType',
    '        })',
    '        if ($intentAck.command -cne \'create-intent-ack\' -or $intentAck.operationId -notmatch \'^[a-f0-9]{32}$\' -or',
    '            $intentAck.eaNonce -notmatch \'^[a-f0-9]{32}$\' -or $intentAck.txId -cne $script:JournalTxId) {',
    '            Stop-Bootstrap \'JOURNAL_CREATE_INTENT_ACK_INVALID\' $currentInput',
    '        }',
    '        Invoke-HostFault \'after-intent\'',
    '        $eaValue = $script:JournalTxId + \':\' + [string]$intentAck.eaNonce',
    '        if ($objectType -eq \'file\') {',
    '            $parent = [OblivionNtRuntimeLease]::OpenFile($parent, $parts[$i], $currentInput, $true, $true, $eaValue)',
    '        } else {',
    '            $parent = [OblivionNtRuntimeLease]::OpenDirectory($parent, $parts[$i], $currentInput, $true, $true, $eaValue)',
    '        }',
    '        if ($parent.Created) {',
    '            Invoke-HostFault \'after-create-before-outcome\'',
    '            $eventType = \'create-created\'',
    '        } else { $eventType = \'create-collision\' }',
    '        $outcomeAck = Send-JournalMessage ([pscustomobject]@{',
    '            type = $eventType',
    '            operationId = [string]$intentAck.operationId',
    '            objectIdentity = $parent.FileIdentity',
    '        })',
    '        if ($outcomeAck.command -cne \'create-outcome-ack\' -or $outcomeAck.operationId -cne [string]$intentAck.operationId) {',
    '            Stop-Bootstrap \'JOURNAL_CREATE_OUTCOME_ACK_INVALID\' $currentInput',
    '        }',
    '        Invoke-HostFault \'after-outcome\'',
    '    }',
    '    if (-not (Test-StrictChild $AnchorEntry.FinalPath $parent.FinalPath)) {',
    '        Stop-Bootstrap \'CANONICAL_TARGET_OUTSIDE_ANCHOR\' ($parent.FinalPath + \' is outside \' + $AnchorEntry.FinalPath)',
    '    }',
    '    if ($ExpectedType -eq \'directory\' -and -not $parent.IsDirectory) { Stop-Bootstrap \'EXPECTED_DIRECTORY\' $Path }',
    '    if ($ExpectedType -eq \'file\' -and $parent.IsDirectory) { Stop-Bootstrap \'EXPECTED_FILE\' $Path }',
    '    return $parent',
    '}'
  ]);
  source = replaceBlock(source, 'function Open-TargetPath(', 'function Assert-NoProtectedIdentity', openTargetReplacement, 'journal Open-TargetPath');

  const journalHandshake = joinLines([
    '    $journalReady = [pscustomobject]@{',
    '        type = \'journal-ready\'',
    '        journalRootPath = $dataAnchor.inputPath',
    '        journalRootIdentity = $dataAnchor.fileIdentity',
    '        allowedRoots = @($anchors | ForEach-Object { [pscustomobject]@{ path = $_.inputPath; identity = $_.fileIdentity } })',
    '    }',
    '    Write-JsonLine $journalReady',
    '    $journalAckLine = [Console]::In.ReadLine()',
    '    if ([string]::IsNullOrWhiteSpace($journalAckLine)) { Stop-Bootstrap \'JOURNAL_PARENT_PIPE_CLOSED\' \'The journal owner closed before durable BEGIN acknowledgement.\' }',
    '    $journalAck = ConvertFrom-Json -InputObject $journalAckLine -ErrorAction Stop',
    '    if ($journalAck.command -cne \'journal-begin-ack\' -or $journalAck.txId -notmatch \'^[a-f0-9]{32}$\') {',
    '        Stop-Bootstrap \'JOURNAL_BEGIN_ACK_INVALID\' \'The journal owner did not acknowledge a durable BEGIN.\'',
    '    }',
    '    $script:JournalTxId = [string]$journalAck.txId',
    '    $script:JournalEnabled = $true',
    '    Invoke-HostFault \'after-begin\'',
    ''
  ]);
  source = replaceOnce(source,
    '    $dataRoot = Open-TargetPath $Request.paths.dataRoot $dataAnchor.inputPath $dataAnchor.entry \'directory\'',
    journalHandshake + '    $dataRoot = Open-TargetPath $Request.paths.dataRoot $dataAnchor.inputPath $dataAnchor.entry \'directory\' $($dataAnchor.fileIdentity)',
    'BEGIN before first create');
  source = replaceAllExact(source,
    '    $databaseFile = Open-TargetPath $Request.paths.databaseFile $dataRoot.InputPath $dataRoot \'file\'',
    '    $databaseFile = Open-TargetPath $Request.paths.databaseFile $dataRoot.InputPath $dataRoot \'file\' $($dataAnchor.fileIdentity)',
    1, 'database target hook');
  source = replaceAllExact(source,
    '    $tokenFile = Open-TargetPath $Request.paths.tokenFile $dataRoot.InputPath $dataRoot \'file\'',
    '    $tokenFile = Open-TargetPath $Request.paths.tokenFile $dataRoot.InputPath $dataRoot \'file\' $($dataAnchor.fileIdentity)',
    1, 'token target hook');
  source = replaceAllExact(source,
    '        $entry = Open-TargetPath $workspacePath $anchor.inputPath $anchor.entry \'directory\'',
    '        $entry = Open-TargetPath $workspacePath $anchor.inputPath $anchor.entry \'directory\' $($anchor.fileIdentity)',
    1, 'workspace target hook');

  const commitBlock = joinLines([
    '    $commitData = [pscustomobject]@{',
    '        committedAtUtc = [DateTime]::UtcNow.ToString(\'o\')',
    '        instanceId = $Request.instanceId',
    '        dataRootIdentity = $dataRoot.FileIdentity',
    '        databaseFileIdentity = $databaseFile.FileIdentity',
    '        tokenFileIdentity = $tokenFile.FileIdentity',
    '        workspaceRootIdentities = @($workspaces.ToArray() | ForEach-Object { $_.fileIdentity })',
    '    }',
    '    Invoke-HostFault \'before-commit\'',
    '    $commitAck = Send-JournalMessage ([pscustomobject]@{ type = \'host-commit-request\'; commit = $commitData })',
    '    if ($commitAck.command -cne \'host-commit-ack\' -or $commitAck.committed -ne $true) {',
    '        Stop-Bootstrap \'JOURNAL_COMMIT_ACK_INVALID\' \'The journal owner did not confirm a durable COMMIT.\'',
    '    }',
    '    Invoke-HostFault \'after-commit-before-report\'',
    ''
  ]);
  source = replaceAllExact(source,
    '    return [pscustomobject]@{\n        ok = $true\n        schemaVersion = 1',
    commitBlock + '    return [pscustomobject]@{\n        ok = $true\n        schemaVersion = 1',
    1, 'durable commit before success report');

  source = replaceAllExact(source,
    '    try { $cleanupErrors = @([OblivionNtRuntimeLease]::RollbackCreated()) } catch { $cleanupErrors = @($_.Exception.Message) }',
    '    if ($script:JournalEnabled) {\n        try { [OblivionNtRuntimeLease]::ReleaseAll() } catch { $cleanupErrors = @($_.Exception.Message) }\n        if ($cleanupErrors.Count -eq 0) { $cleanupErrors = @(\'IDENTITY_BOUND_JOURNAL_RECOVERY_REQUIRED\') }\n    } else {\n        try { $cleanupErrors = @([OblivionNtRuntimeLease]::RollbackCreated()) } catch { $cleanupErrors = @($_.Exception.Message) }\n    }',
    1, 'journal mode disables name-based local rollback');

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, source, 'utf8');
  return destination;
}

function createLineQueue(child) {
  const lines = [];
  const waiters = [];
  let buffered = '';
  let closed = false;
  let exit = null;
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffered += chunk;
    while (true) {
      const index = buffered.indexOf('\n');
      if (index < 0) break;
      const line = buffered.slice(0, index).replace(/\r$/, '');
      buffered = buffered.slice(index + 1);
      const waiter = waiters.shift();
      if (waiter) { clearTimeout(waiter.timer); waiter.resolve(line); }
      else lines.push(line);
    }
  });
  child.stderr.on('data', chunk => {
    if (stderr.length < 32768) stderr += chunk.slice(0, 32768 - stderr.length);
  });
  child.once('close', (code, signal) => {
    closed = true;
    exit = { code, signal };
    if (buffered.trim()) lines.push(buffered.trim());
    while (waiters.length) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Host helper closed before response. exit=' + code + ' signal=' + signal + ' stderr=' + stderr));
    }
  });
  child.once('error', error => {
    closed = true;
    while (waiters.length) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  });
  return {
    get closed() { return closed; },
    get exit() { return exit; },
    get stderr() { return stderr; },
    next(timeoutMs = 30000) {
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.reject(new Error('Host helper is closed. ' + stderr));
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error('Timed out waiting for Host helper response. ' + stderr));
        }, timeoutMs);
        waiters.push(waiter);
      });
    }
  };
}

function sendLine(child, value) {
  return new Promise((resolve, reject) => {
    child.stdin.write(JSON.stringify(value) + '\n', 'utf8', error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function recoverTransaction(txId, allowedRoots, options = {}) {
  const recovery = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots });
  let journal;
  let preparation;
  let receipt = null;
  try {
    if (recovery.blockers.length) return { blockers: recovery.blockers, preparation: null, receipt: null, completion: null };
    journal = recovery.journals.find(item => item.txId === txId);
    if (!journal) return { blockers: [{ code: 'RECOVERY_JOURNAL_NOT_FOUND', txId }], preparation: null, receipt: null, completion: null };
    preparation = await recovery.observe(txId);
    if (preparation.plan.state === 'pending') {
      if (preparation.plan.blocked || preparation.plan.canApplyWithoutAmbiguity !== true) {
        return { blockers: [], preparation, receipt: null, completion: null };
      }
      receipt = await recovery.apply(txId);
    }
  } finally {
    await recovery.close();
  }

  if (journal.state.recoveryComplete) {
    return { blockers: [], preparation, receipt, completion: journal.state.recoveryComplete, alreadyComplete: true };
  }

  if (options.faultPoint === 'after-apply-before-complete') {
    throw new Error('INJECTED_RECOVERY_CRASH_AFTER_APPLY_BEFORE_COMPLETE');
  }

  const operationResults = [];
  if (preparation.plan.state === 'committed') {
    for (const operation of journal.state.operations) {
      if (operation.outcome === 'pending' || !operation.objectIdentity) {
        throw new Error('Committed journal has an incomplete creation result.');
      }
      operationResults.push({
        operationId: operation.operationId,
        status: 'preserved-committed',
        objectIdentity: operation.objectIdentity
      });
    }
  } else {
    const observationById = new Map(preparation.observations.map(item => [item.operationId, item]));
    const entryById = new Map(preparation.plan.entries.map(item => [item.operationId, item]));
    const deletedById = new Map((receipt && receipt.deleted || []).map(item => [item.operationId, item]));
    for (const operation of journal.state.operations) {
      const entry = entryById.get(operation.operationId);
      const observation = observationById.get(operation.operationId);
      if (!entry || !observation) throw new Error('Recovery completion evidence is incomplete for ' + operation.operationId);
      if (entry.action === 'already-absent') {
        operationResults.push({
          operationId: operation.operationId,
          status: 'already-absent',
          objectIdentity: operation.outcome === 'pending' ? null : operation.objectIdentity
        });
      } else if (entry.action === 'preserve-existing') {
        operationResults.push({
          operationId: operation.operationId,
          status: 'preserved-existing',
          objectIdentity: operation.objectIdentity
        });
      } else if (entry.action === 'delete-owned') {
        const deleted = deletedById.get(operation.operationId);
        const objectIdentity = deleted && deleted.objectIdentity || observation.objectIdentity;
        if (!objectIdentity) throw new Error('Deleted acquisition object identity receipt missing for ' + operation.operationId);
        operationResults.push({
          operationId: operation.operationId,
          status: 'deleted',
          objectIdentity
        });
      } else {
        throw new Error('Recovery completion cannot be recorded for action ' + entry.action);
      }
    }
  }

  const terminalData = {
    completedAtUtc: new Date().toISOString(),
    outcome: preparation.plan.state === 'committed' ? 'committed-preserved' : 'rolled-back',
    operationResults
  };
  const journalStore = await openWindowsAcquisitionJournalStore({
    rootPath: journal.rootPath,
    rootIdentity: journal.rootIdentity,
    txId,
    mode: 'open'
  });
  let completion;
  try {
    const currentRecords = await journalStore.read();
    const currentState = inspectJournal(currentRecords);
    if (currentState.recoveryComplete) {
      completion = currentState.recoveryComplete;
    } else {
      const nextRecords = appendJournalRecord(currentRecords, 'RECOVERY_COMPLETE', terminalData);
      await journalStore.append(nextRecords);
      completion = inspectJournal(nextRecords).recoveryComplete;
    }
  } finally {
    await journalStore.close();
  }

  if (options.faultPoint === 'after-complete-before-report') {
    throw new Error('INJECTED_RECOVERY_CRASH_AFTER_COMPLETE_BEFORE_REPORT');
  }
  return { blockers: [], preparation, receipt, completion, alreadyComplete: false };
}

async function runJournaledHost(options) {
  if (process.platform !== 'win32') throw new Error('Journaled Host probe requires Windows.');
  const txId = options.txId || randomId();
  const tempParent = process.env.OBLIVION_HUB_QA_ROOT || os.tmpdir();
  fs.mkdirSync(tempParent, { recursive: true });
  const tempRoot = options.tempRoot || fs.mkdtempSync(path.join(tempParent, 'oblivion-host-journaled-'));
  const cleanupTempRoot = options.cleanupTempRoot !== false;
  const helperPath = createJournaledHelper(path.join(tempRoot, 'windows-host-bootstrap-journaled.ps1'));
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const executable = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const temp = process.env.TEMP || path.win32.join(systemRoot, 'Temp');
  const childEnv = {
    SystemRoot: systemRoot, WINDIR: systemRoot, PATH: path.win32.join(systemRoot, 'System32'),
    TEMP: temp, TMP: process.env.TMP || temp,
    ComSpec: path.win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    OBLIVION_HOST_JOURNALED_FAULT: options.faultPoint || ''
  };
  const child = spawn(executable,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath],
    { cwd: path.dirname(helperPath), env: childEnv, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
  const queue = createLineQueue(child);
  let store = null;
  let records = null;
  let allowedRoots = null;
  let journalCommitted = false;
  let finalReport = null;
  let journalReady = null;
  let runtimeInitialization = null;

  try {
    await sendLine(child, options.request);
    const readyLine = await queue.next(options.timeoutMs || 30000);
    journalReady = JSON.parse(readyLine);
    if (!journalReady || journalReady.type !== 'journal-ready' ||
        typeof journalReady.journalRootPath !== 'string' ||
        typeof journalReady.journalRootIdentity !== 'string' ||
        !Array.isArray(journalReady.allowedRoots) || journalReady.allowedRoots.length < 1) {
      throw new Error('Journaled Host did not return valid journal-ready response: ' + readyLine);
    }
    allowedRoots = journalReady.allowedRoots.map(item => ({ rootPath: item.path, rootIdentity: item.identity }));
    const journalRoot = allowedRoots.find(item =>
      item.rootPath.toLowerCase() === journalReady.journalRootPath.toLowerCase() &&
      item.rootIdentity === journalReady.journalRootIdentity);
    if (!journalRoot) throw new Error('Journal root is not one of the helper-verified allowed roots.');

    store = await openWindowsAcquisitionJournalStore({
      rootPath: journalRoot.rootPath,
      rootIdentity: journalRoot.rootIdentity,
      txId,
      mode: 'create'
    }, { timeoutMs: options.timeoutMs || 30000 });
    records = beginAcquisitionJournal({
      txId,
      journalRootIdentity: journalRoot.rootIdentity,
      allowedRoots: allowedRoots.map(item => ({ path: item.rootPath, identity: item.rootIdentity })),
      createdAtUtc: new Date().toISOString()
    });
    await store.append(records);
    await sendLine(child, { ok: true, command: 'journal-begin-ack', txId });

    while (true) {
      const line = await queue.next(options.timeoutMs || 30000);
      let message;
      try { message = JSON.parse(line); }
      catch { throw new Error('Invalid Host helper JSON line: ' + line); }

      if (message.type === 'create-intent-request') {
        const data = {
          operationId: randomId(),
          allowedRootIdentity: message.allowedRootIdentity,
          parentIdentity: message.parentIdentity,
          parentPath: message.parentPath,
          leafName: message.leafName,
          objectType: message.objectType,
          eaNonce: randomId()
        };
        const nextRecords = appendJournalRecord(records, 'CREATE_INTENT', data);
        await store.append(nextRecords);
        records = nextRecords;
        await sendLine(child, {
          ok: true, command: 'create-intent-ack',
          operationId: data.operationId, eaNonce: data.eaNonce, txId
        });
        continue;
      }

      if (message.type === 'create-created' || message.type === 'create-collision') {
        const type = message.type === 'create-created' ? 'CREATE_CREATED' : 'CREATE_COLLISION';
        const data = { operationId: message.operationId, objectIdentity: message.objectIdentity };
        const nextRecords = appendJournalRecord(records, type, data);
        await store.append(nextRecords);
        records = nextRecords;
        await sendLine(child, { ok: true, command: 'create-outcome-ack', operationId: data.operationId });
        continue;
      }

      if (message.type === 'host-commit-request') {
        if (typeof options.beforeCommit === 'function') {
          runtimeInitialization = await options.beforeCommit({
            txId,
            request: options.request,
            commit: message.commit,
            records,
            tempRoot
          });
          if (!runtimeInitialization || runtimeInitialization.ready !== true ||
              typeof runtimeInitialization.tokenSha256 !== 'string' ||
              runtimeInitialization.tokenBytes !== 64 ||
              runtimeInitialization.sqliteIntegrity !== 'ok' ||
              runtimeInitialization.databaseReopened !== true ||
              runtimeInitialization.tokenReadbackVerified !== true) {
            throw new Error('Host runtime initializer did not return a verified RUNTIME_READY result.');
          }
          const runtimeReadyData = {
            readyAtUtc: new Date().toISOString(),
            instanceId: message.commit.instanceId,
            databaseSchemaVersion: runtimeInitialization.databaseSchemaVersion,
            dataRootIdentity: message.commit.dataRootIdentity,
            databaseFileIdentity: message.commit.databaseFileIdentity,
            tokenFileIdentity: message.commit.tokenFileIdentity,
            workspaceRootIdentities: message.commit.workspaceRootIdentities,
            tokenSha256: runtimeInitialization.tokenSha256,
            tokenLengthBytes: runtimeInitialization.tokenBytes,
            sqliteIntegrity: runtimeInitialization.sqliteIntegrity,
            sqliteJournalMode: runtimeInitialization.sqliteJournalMode,
            sqliteReopenedJournalMode: runtimeInitialization.sqliteReopenedJournalMode,
            databaseReopened: runtimeInitialization.databaseReopened,
            tokenReadbackVerified: runtimeInitialization.tokenReadbackVerified
          };
          let readyRecords;
          try {
            readyRecords = appendJournalRecord(records, 'RUNTIME_READY', runtimeReadyData);
          } catch (error) {
            const fieldTypes = Object.fromEntries(Object.entries(runtimeReadyData).map(([key, value]) => [
              key, value === undefined ? 'undefined' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
            ]));
            throw new Error((error.code || error.message || 'RUNTIME_READY_RECORD_INVALID') +
              '|fieldTypes=' + JSON.stringify(fieldTypes));
          }
          await store.append(readyRecords);
          records = readyRecords;
        }
        if (options.ownerFaultPoint === 'after-runtime-ready-before-commit' ||
            options.ownerFaultPoint === 'after-runtime-ready-record-before-commit') {
          process.exit(73);
        }
        const nextRecords = appendJournalRecord(records, 'COMMIT', message.commit);
        await store.append(nextRecords);
        records = nextRecords;
        journalCommitted = true;
        await sendLine(child, { ok: true, command: 'host-commit-ack', committed: true, lastHash: records[records.length - 1].hash });
        continue;
      }

      if (message.ok === true || message.ok === false) {
        finalReport = message;
        break;
      }
      throw new Error('Unexpected journaled Host protocol message: ' + line);
    }

    if (finalReport.ok !== true) {
      await store.close();
      store = null;
      const recoveryResult = await recoverTransaction(txId, allowedRoots);
      return { txId, crashed: false, report: finalReport, journalCommitted, records, runtime: runtimeInitialization, recovery: recoveryResult, tempRoot };
    }
    if (!journalCommitted || !records || records[records.length - 1].type !== 'COMMIT') {
      throw new Error('Host reported success without a durable COMMIT.');
    }

    await store.close();
    store = null;
    await sendLine(child, { command: 'release' });
    const releaseLine = await queue.next(options.timeoutMs || 30000);
    if (JSON.parse(releaseLine).released !== true) throw new Error('Host did not acknowledge release.');
    child.stdin.end();
    if (!queue.closed) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for Host helper close.')), options.timeoutMs || 30000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
      });
    }
    return { txId, crashed: false, report: finalReport, journalCommitted: true, records, runtime: runtimeInitialization, recovery: null, tempRoot };
  } catch (error) {
    if (store) {
      try { await store.close(); }
      catch { await store.abort().catch(() => undefined); }
      store = null;
    }
    if (!queue.closed) {
      try { child.kill(); } catch {}
      await new Promise(resolve => {
        if (queue.closed) return resolve();
        child.once('close', resolve);
        setTimeout(resolve, 5000);
      });
    }
    if (allowedRoots && journalReady) {
      const recoveryResult = await recoverTransaction(txId, allowedRoots, { faultPoint: options.recoveryFaultPoint }).catch(recoveryError => ({
        blockers: [{ code: 'RECOVERY_FAILED', detail: recoveryError.message }],
        preparation: null,
        receipt: null
      }));
      return {
        txId, crashed: true, error: error.message, exit: queue.exit,
        stderr: queue.stderr, journalCommitted, records, runtime: runtimeInitialization, recovery: recoveryResult, tempRoot
      };
    }
    throw error;
  } finally {
    if (cleanupTempRoot) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = {
  createJournaledHelper,
  runJournaledHost,
  recoverTransaction
};
