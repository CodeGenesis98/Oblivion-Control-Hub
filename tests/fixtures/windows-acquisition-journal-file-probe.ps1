$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$source = @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

[StructLayout(LayoutKind.Sequential)]
public struct JournalProbeIoStatusBlock
{
    public IntPtr StatusOrPointer;
    public UIntPtr Information;
}

[StructLayout(LayoutKind.Sequential)]
public struct JournalProbeUnicodeString
{
    public ushort Length;
    public ushort MaximumLength;
    public IntPtr Buffer;
}

[StructLayout(LayoutKind.Sequential)]
public struct JournalProbeObjectAttributes
{
    public int Length;
    public IntPtr RootDirectory;
    public IntPtr ObjectName;
    public uint Attributes;
    public IntPtr SecurityDescriptor;
    public IntPtr SecurityQualityOfService;
}

[StructLayout(LayoutKind.Sequential)]
public struct JournalProbeFileDispositionInfo
{
    public byte DeleteFile;
}

public static class OblivionDurableJournalProbe
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    public static extern SafeFileHandle CreateFile(
        string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileInformationByHandleEx(
        SafeFileHandle handle, int informationClass, IntPtr buffer, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool WriteFile(
        SafeFileHandle handle, IntPtr buffer, uint bytesToWrite,
        out uint bytesWritten, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool ReadFile(
        SafeFileHandle handle, IntPtr buffer, uint bytesToRead,
        out uint bytesRead, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool FlushFileBuffers(SafeFileHandle handle);

    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "SetFilePointerEx")]
    public static extern bool SetFilePointer(
        SafeFileHandle handle, long distance, out long newPosition, uint moveMethod);

    [DllImport("ntdll.dll")]
    public static extern int NtCreateFile(
        out IntPtr handle, uint access, ref JournalProbeObjectAttributes attributes,
        out JournalProbeIoStatusBlock io, IntPtr allocationSize, uint fileAttributes,
        uint share, uint disposition, uint options, IntPtr ea, uint eaLength);

    [DllImport("ntdll.dll")]
    public static extern int NtQueryEaFile(
        SafeFileHandle handle, out JournalProbeIoStatusBlock io, IntPtr buffer,
        uint length, byte singleEntry, IntPtr eaList, uint eaListLength,
        IntPtr eaIndex, byte restartScan);

    [DllImport("ntdll.dll")]
    public static extern int NtSetInformationFile(
        SafeFileHandle handle, out JournalProbeIoStatusBlock io,
        ref JournalProbeFileDispositionInfo information, uint length, int informationClass);
}
'@

Add-Type -TypeDefinition $source -Language CSharp

$root = $env:OBLIVION_ACQ_PROBE_ROOT
if ([string]::IsNullOrWhiteSpace($root)) { throw 'OBLIVION_ACQ_PROBE_ROOT is required.' }
$journalText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OBLIVION_JOURNAL_TEXT_B64))
if (-not $journalText.EndsWith([string][char]10) -or $journalText.Contains([string][char]13)) {
    throw 'The journal text must be LF-only and end with one newline.'
}
$journalLines = @([regex]::Split($journalText, [string][char]10) | Where-Object { $_.Length -gt 0 })
if ($journalLines.Count -lt 2 -or $journalLines.Count -gt 10000) {
    throw 'The probe expects a bounded multi-record journal.'
}
$beginRecord = $journalLines[0] | ConvertFrom-Json
$transactionId = [string]$beginRecord.txId
if ($beginRecord.type -ne 'BEGIN' -or $transactionId -notmatch '^[a-f0-9]{32}$') { throw 'Journal must begin with a valid BEGIN record.' }
foreach ($line in $journalLines) {
    $parsedRecord = ConvertFrom-Json -InputObject $line
    if ($parsedRecord -isnot [System.Management.Automation.PSCustomObject] -or -not $parsedRecord.PSObject.Properties['txId']) { throw ('Invalid journal JSONL record: ' + $line) }
    if ($parsedRecord.txId -cne $transactionId) { throw 'Journal record transaction IDs are inconsistent.' }
}

$rootHandle = [OblivionDurableJournalProbe]::CreateFile(
    $root,
    0x00000080 -bor 0x00000001 -bor 0x00000020 -bor 0x00100000,
    0x00000003,
    [IntPtr]::Zero,
    3,
    0x00200000 -bor 0x02000000,
    [IntPtr]::Zero
)
if ($rootHandle.IsInvalid) {
    throw "Could not open the probe root: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}

function New-EaBuffer([string]$name, [string]$value) {
    $nameBytes = [Text.Encoding]::ASCII.GetBytes($name)
    $valueBytes = [Text.Encoding]::ASCII.GetBytes($value)
    $bytes = New-Object byte[] (9 + $nameBytes.Length + $valueBytes.Length)
    [BitConverter]::GetBytes([uint32]0).CopyTo($bytes, 0)
    $bytes[4] = 0
    $bytes[5] = [byte]$nameBytes.Length
    [BitConverter]::GetBytes([uint16]$valueBytes.Length).CopyTo($bytes, 6)
    $nameBytes.CopyTo($bytes, 8)
    $bytes[8 + $nameBytes.Length] = 0
    $valueBytes.CopyTo($bytes, 9 + $nameBytes.Length)
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $pointer, $bytes.Length)
    return @{ Pointer = $pointer; Length = $bytes.Length }
}

function New-RelativeAttributes([IntPtr]$parent, [string]$name) {
    $namePointer = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($name)
    $unicodePointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(16)
    $unicode = New-Object JournalProbeUnicodeString
    $unicode.Length = [uint16]($name.Length * 2)
    $unicode.MaximumLength = [uint16]($name.Length * 2 + 2)
    $unicode.Buffer = $namePointer
    [Runtime.InteropServices.Marshal]::StructureToPtr($unicode, $unicodePointer, $false)
    $attributes = New-Object JournalProbeObjectAttributes
    $attributes.Length = [Runtime.InteropServices.Marshal]::SizeOf([type][JournalProbeObjectAttributes])
    $attributes.RootDirectory = $parent
    $attributes.ObjectName = $unicodePointer
    $attributes.Attributes = 0x40
    return @{ NamePointer = $namePointer; UnicodePointer = $unicodePointer; Value = $attributes }
}

function Open-Relative(
    [IntPtr]$parent, [string]$name, [uint32]$desiredAccess,
    [uint32]$shareMode, [uint32]$disposition, $ea
) {
    $objectAttributes = New-RelativeAttributes $parent $name
    $io = New-Object JournalProbeIoStatusBlock
    $raw = [IntPtr]::Zero
    try {
        $eaPointer = [IntPtr]::Zero
        $eaLength = [uint32]0
        if ($null -ne $ea) {
            $eaPointer = $ea.Pointer
            $eaLength = [uint32]$ea.Length
        }
        $status = [OblivionDurableJournalProbe]::NtCreateFile(
            [ref]$raw, $desiredAccess, [ref]$objectAttributes.Value,
            [ref]$io, [IntPtr]::Zero, 0x80, $shareMode,
            $disposition, 0x40 -bor 0x20, $eaPointer, $eaLength
        )
        if ($status -lt 0) {
            $unsigned = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$status), 0)
            throw ('NtCreateFile NTSTATUS=0x' + $unsigned.ToString('X8') + ' access=0x' + $desiredAccess.ToString('X8') + ' share=' + $shareMode + ' disposition=' + $disposition + ' eaLength=' + $eaLength + ' fileAttributes=0x80 options=0x60')
        }
        return New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($raw, $true)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.NamePointer)
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.UnicodePointer)
    }
}

function Get-EaMarker([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal(4096)
    try {
        $io = New-Object JournalProbeIoStatusBlock
        $status = [OblivionDurableJournalProbe]::NtQueryEaFile(
            $handle, [ref]$io, $buffer, 4096, 1, [IntPtr]::Zero, 0, [IntPtr]::Zero, 1
        )
        if ($status -lt 0) {
            $unsigned = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$status), 0)
            throw ('NtQueryEaFile failed NTSTATUS=0x' + $unsigned.ToString('X8'))
        }
        $bytes = New-Object byte[] ([int]$io.Information.ToUInt64())
        [Runtime.InteropServices.Marshal]::Copy($buffer, $bytes, 0, $bytes.Length)
        $nameLength = [int]$bytes[5]
        $valueLength = [BitConverter]::ToUInt16($bytes, 6)
        return @{
            Name = [Text.Encoding]::ASCII.GetString($bytes, 8, $nameLength)
            Value = [Text.Encoding]::ASCII.GetString($bytes, 9 + $nameLength, $valueLength)
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
    }
}

function Get-FileId([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionDurableJournalProbe]::GetFileInformationByHandleEx($handle, 18, $pointer, 24)) {
            throw "FileIdInfo failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        $bytes = New-Object byte[] 24
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, 24)
        return [Convert]::ToBase64String($bytes)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}

function Get-FileIdentity([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionDurableJournalProbe]::GetFileInformationByHandleEx($handle, 18, $pointer, 24)) {
            throw "FileIdInfo root identity failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        $bytes = New-Object byte[] 24
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, 24)
        $volume = [BitConverter]::ToUInt64($bytes, 0).ToString('X16')
        $idBytes = New-Object byte[] 16
        [Array]::Copy($bytes, 8, $idBytes, 0, 16)
        $id = [BitConverter]::ToString($idBytes).Replace('-', '').ToLowerInvariant()
        return $volume + ':' + $id
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}

function Write-FlushedLine([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle, [string]$line) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($line + [string][char]10)
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    try {
        [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $pointer, $bytes.Length)
        $written = [uint32]0
        if (-not [OblivionDurableJournalProbe]::WriteFile($handle, $pointer, [uint32]$bytes.Length, [ref]$written, [IntPtr]::Zero) -or
            $written -ne $bytes.Length) {
            throw "Journal write failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        if (-not [OblivionDurableJournalProbe]::FlushFileBuffers($handle)) {
            throw "Journal FlushFileBuffers failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}

$journalRootRecord = @($beginRecord.data.allowedRoots | Where-Object { $_.identity -ceq [string]$beginRecord.data.journalRootIdentity })
if ($journalRootRecord.Count -ne 1) { throw 'Journal root identity is not unique in BEGIN allowedRoots.' }
$actualRootIdentity = Get-FileIdentity $rootHandle
if ([string]$journalRootRecord[0].identity -cne $actualRootIdentity) {
    throw ('Journal allowed-root File ID mismatch. Expected=' + [string]$journalRootRecord[0].identity + '; actual=' + $actualRootIdentity)
}
if ([IO.Path]::GetFullPath([string]$journalRootRecord[0].path).TrimEnd('\') -ine [IO.Path]::GetFullPath($root).TrimEnd('\')) {
    throw 'Journal root path does not match the probe root.'
}
if ($env:OBLIVION_JOURNAL_REOPEN -eq '1') {
    $markerPath = $env:OBLIVION_JOURNAL_MARKER_PATH
    if ([string]::IsNullOrWhiteSpace($markerPath) -or -not (Test-Path -LiteralPath $markerPath)) { throw 'Crash marker is missing.' }
    $meta = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    $journalName = [string]$meta.journalName
    if ($journalName -notmatch '^acquisition-[a-f0-9]{32}\.jsonl$') { throw 'Invalid journal name in crash marker.' }
    if ([string]$meta.transactionId -cne $transactionId) { throw 'Crash marker transaction ID mismatch.' }
    $expectedBytes = [int]$meta.expectedBytes
    $readAccess = [uint32](0x00010000 -bor 0x00000001 -bor 0x00000008 -bor 0x00000080 -bor 0x00100000)
    $reader = Open-Relative $rootHandle.DangerousGetHandle() $journalName $readAccess 0 1 $null
    try {
        if ((Get-FileId $reader) -cne [string]$meta.fileId) { throw 'Journal FileIdInfo changed across owner-process termination.' }
        $marker = Get-EaMarker $reader
        if ($marker.Name -ne 'OBLIVION_ACQ_JOURNAL' -or $marker.Value -cne $transactionId) { throw 'Journal EA changed across owner-process termination.' }
        $newPosition = [int64]0
        if (-not [OblivionDurableJournalProbe]::SetFilePointer($reader, 0, [ref]$newPosition, 0)) { throw 'Could not seek to journal start.' }
        $readBuffer = [Runtime.InteropServices.Marshal]::AllocHGlobal([Math]::Max(4096, $expectedBytes + 1))
        try {
            $read = [uint32]0
            $capacity = [uint32]([Math]::Max(4096, $expectedBytes + 1))
            if (-not [OblivionDurableJournalProbe]::ReadFile($reader, $readBuffer, $capacity, [ref]$read, [IntPtr]::Zero)) { throw 'Could not read the recovered journal.' }
            $actualBytes = New-Object byte[] ([int]$read)
            [Runtime.InteropServices.Marshal]::Copy($readBuffer, $actualBytes, 0, $actualBytes.Length)
            $actualText = [Text.Encoding]::UTF8.GetString($actualBytes)
            if ($actualText -cne $journalText) { throw 'Journal bytes differ after abrupt owner-process termination.' }
        }
        finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($readBuffer) }
        $delete = New-Object JournalProbeFileDispositionInfo
        $delete.DeleteFile = 1
        $deleteIo = New-Object JournalProbeIoStatusBlock
        $deleteStatus = [OblivionDurableJournalProbe]::NtSetInformationFile($reader, [ref]$deleteIo, [ref]$delete, 1, 13)
        if ($deleteStatus -lt 0) { throw 'Could not delete recovered fixture journal by handle.' }
    }
    finally { $reader.Dispose() }
    Remove-Item -LiteralPath $markerPath -Force
    $rootHandle.Dispose()
    Write-Output 'JOURNAL_RECOVERED_AFTER_OWNER_TERMINATION_PASS'
    Write-Output 'JOURNAL_FILE_CLEANUP_PASS'
    exit 0
}
$journalName = 'acquisition-' + [guid]::NewGuid().ToString('N') + '.jsonl'
$transactionId = [string]$beginRecord.txId
$ea = New-EaBuffer 'OBLIVION_ACQ_JOURNAL' $transactionId
$handle = $null
$reader = $null
try {
    $access = [uint32](0x00010000 -bor 0x00000001 -bor 0x00000002 -bor 0x00000004 -bor 0x00000008 -bor 0x00000010 -bor 0x00000080 -bor 0x00100000)
    $handle = Open-Relative $rootHandle.DangerousGetHandle() $journalName $access 0 2 $ea
    $firstId = Get-FileId $handle

    $exclusiveStatus = $null
    try {
        $other = Open-Relative $rootHandle.DangerousGetHandle() $journalName 0x00100002 3 1 $null
        $other.Dispose()
    }
    catch {
        if ($_.Exception.Message -notmatch 'C0000043') { throw }
        $exclusiveStatus = 'SHARING_VIOLATION'
    }
    if ($exclusiveStatus -ne 'SHARING_VIOLATION') {
        throw 'A competing write handle unexpectedly opened an active journal despite the exclusive share mode.'
    }
    Write-Output 'JOURNAL_EXCLUSIVE_LOCK_PASS'

    foreach ($line in $journalLines) {
        Write-FlushedLine $handle $line
    }
    $expectedBytes = [Text.Encoding]::UTF8.GetByteCount($journalText)
    Write-Output "JOURNAL_FLUSHED_RECORDS=$($journalLines.Count)"
    Write-Output "JOURNAL_FLUSHED_BYTES=$expectedBytes"

    if ($env:OBLIVION_JOURNAL_CRASH_AFTER_FLUSH -eq '1') {
        $markerPath = $env:OBLIVION_JOURNAL_MARKER_PATH
        $meta = @{ journalName = $journalName; transactionId = $transactionId; fileId = $firstId; expectedBytes = $expectedBytes } | ConvertTo-Json -Compress
        $markerTempPath = $markerPath + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
        $markerBytes = [Text.UTF8Encoding]::new($false).GetBytes($meta)
        $markerStream = [IO.FileStream]::new($markerTempPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough)
        try {
            $markerStream.Write($markerBytes, 0, $markerBytes.Length)
            $markerStream.Flush($true)
        }
        finally { $markerStream.Dispose() }
        [IO.File]::Move($markerTempPath, $markerPath)
        Write-Output 'JOURNAL_OWNER_READY_FOR_TERMINATION'
        Start-Sleep -Seconds 30
    }

    $handle.Dispose()
    $handle = $null

    $readAccess = [uint32](0x00010000 -bor 0x00000001 -bor 0x00000008 -bor 0x00000080 -bor 0x00100000)
    $reader = Open-Relative $rootHandle.DangerousGetHandle() $journalName $readAccess 0 1 $null
    $secondId = Get-FileId $reader
    if ($firstId -ne $secondId) { throw 'Journal FileIdInfo changed after close/reopen.' }
    $marker = Get-EaMarker $reader
    if ($marker.Name -ne 'OBLIVION_ACQ_JOURNAL' -or $marker.Value -ne $transactionId) {
        throw 'Journal transaction EA did not survive close/reopen.'
    }

    $newPosition = [int64]0
    if (-not [OblivionDurableJournalProbe]::SetFilePointer($reader, 0, [ref]$newPosition, 0)) {
        throw "SetFilePointerEx failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    }
    $readBuffer = [Runtime.InteropServices.Marshal]::AllocHGlobal([Math]::Max(4096, $expectedBytes + 1))
    try {
        $read = [uint32]0
        $capacity = [uint32]([Math]::Max(4096, $expectedBytes + 1))
        if (-not [OblivionDurableJournalProbe]::ReadFile($reader, $readBuffer, $capacity, [ref]$read, [IntPtr]::Zero)) {
            throw "Journal ReadFile failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        $actualBytes = New-Object byte[] ([int]$read)
        [Runtime.InteropServices.Marshal]::Copy($readBuffer, $actualBytes, 0, $actualBytes.Length)
        $actualText = [Text.Encoding]::UTF8.GetString($actualBytes)
        if ($actualText -cne $journalText) { throw 'Persisted journal bytes differ from the flushed canonical journal text.' }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($readBuffer)
    }

    Write-Output 'JOURNAL_EA_AND_FILE_ID_REOPEN_PASS'
    Write-Output 'JOURNAL_FLUSHED_BYTES_REOPEN_PASS'

    $delete = New-Object JournalProbeFileDispositionInfo
    $delete.DeleteFile = 1
    $deleteIo = New-Object JournalProbeIoStatusBlock
    $deleteStatus = [OblivionDurableJournalProbe]::NtSetInformationFile(
        $reader, [ref]$deleteIo, [ref]$delete,
        [uint32][Runtime.InteropServices.Marshal]::SizeOf([type][JournalProbeFileDispositionInfo]), 13
    )
    if ($deleteStatus -lt 0) {
        $unsigned = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$deleteStatus), 0)
        throw ('Deleting the disposable journal by handle failed NTSTATUS=0x' + $unsigned.ToString('X8'))
    }
}
finally {
    if ($handle) { $handle.Dispose() }
    if ($reader) { $reader.Dispose() }
    $rootHandle.Dispose()
    [Runtime.InteropServices.Marshal]::FreeHGlobal($ea.Pointer)
}

if (Test-Path -LiteralPath (Join-Path $root $journalName)) {
    throw 'The disposable journal file remains after handle deletion.'
}
Write-Output 'JOURNAL_FILE_CLEANUP_PASS'
