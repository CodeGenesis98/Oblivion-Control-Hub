$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$nativeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

[StructLayout(LayoutKind.Sequential)]
public struct AcquisitionStoreIoStatusBlock
{
    public IntPtr StatusOrPointer;
    public UIntPtr Information;
}

[StructLayout(LayoutKind.Sequential)]
public struct AcquisitionStoreUnicodeString
{
    public ushort Length;
    public ushort MaximumLength;
    public IntPtr Buffer;
}

[StructLayout(LayoutKind.Sequential)]
public struct AcquisitionStoreObjectAttributes
{
    public int Length;
    public IntPtr RootDirectory;
    public IntPtr ObjectName;
    public uint Attributes;
    public IntPtr SecurityDescriptor;
    public IntPtr SecurityQualityOfService;
}

public static class OblivionAcquisitionJournalStoreNative
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    public static extern SafeFileHandle CreateFile(
        string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileInformationByHandleEx(
        SafeFileHandle handle, int informationClass, IntPtr buffer, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileSizeEx(
        SafeFileHandle handle, out long size);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetFilePointerEx(
        SafeFileHandle handle, long distance, out long newPosition, uint moveMethod);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool ReadFile(
        SafeFileHandle handle, IntPtr buffer, uint bytesToRead,
        out uint bytesRead, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool WriteFile(
        SafeFileHandle handle, IntPtr buffer, uint bytesToWrite,
        out uint bytesWritten, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool FlushFileBuffers(SafeFileHandle handle);

    [DllImport("ntdll.dll")]
    public static extern int NtCreateFile(
        out IntPtr handle, uint access, ref AcquisitionStoreObjectAttributes attributes,
        out AcquisitionStoreIoStatusBlock io, IntPtr allocationSize, uint fileAttributes,
        uint share, uint disposition, uint options, IntPtr ea, uint eaLength);

    [DllImport("ntdll.dll")]
    public static extern int NtQueryEaFile(
        SafeFileHandle handle, out AcquisitionStoreIoStatusBlock io, IntPtr buffer,
        uint length, byte singleEntry, IntPtr eaList, uint eaListLength,
        IntPtr eaIndex, byte restartScan);
}
'@

Add-Type -TypeDefinition $nativeSource -Language CSharp

$script:RootHandle = $null
$script:JournalHandle = $null
$script:TransactionId = $null
$script:JournalName = $null
$script:RecordCount = 0
$script:LastHash = ('0' * 64)
$script:MaxJournalBytes = 1048576
$script:MaxRecordCount = 10000

function Send-Response($value) {
    $json = ConvertTo-Json -InputObject $value -Depth 8 -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

function Get-StatusHex([int]$status) {
    return ('0x' + [BitConverter]::ToUInt32([BitConverter]::GetBytes($status), 0).ToString('X8'))
}

function Get-FileIdentity([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionAcquisitionJournalStoreNative]::GetFileInformationByHandleEx($handle, 18, $pointer, 24)) {
            throw ('FILE_ID_INFO_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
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

function Assert-NonReparseDirectory([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle, [string]$label) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(8)
    try {
        if (-not [OblivionAcquisitionJournalStoreNative]::GetFileInformationByHandleEx($handle, 9, $pointer, 8)) {
            throw ('FILE_ATTRIBUTE_TAG_INFO_UNAVAILABLE|' + $label + '|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $attributes = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 0)), 0)
        $tag = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 4)), 0)
        if (($attributes -band 0x00000400) -ne 0 -or $tag -ne 0) {
            throw ('REPARSE_POINT_REJECTED|' + $label + '|tag=' + ('0x' + $tag.ToString('X8')))
        }
        if (($attributes -band 0x00000010) -eq 0) {
            throw ('EXPECTED_DIRECTORY|' + $label)
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}

function New-RelativeObjectAttributes([Microsoft.Win32.SafeHandles.SafeFileHandle]$parent, [string]$name) {
    $namePointer = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($name)
    $unicodePointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(16)
    $unicode = New-Object AcquisitionStoreUnicodeString
    $unicode.Length = [uint16]($name.Length * 2)
    $unicode.MaximumLength = [uint16]($name.Length * 2 + 2)
    $unicode.Buffer = $namePointer
    [Runtime.InteropServices.Marshal]::StructureToPtr($unicode, $unicodePointer, $false)

    $attributes = New-Object AcquisitionStoreObjectAttributes
    $attributes.Length = [Runtime.InteropServices.Marshal]::SizeOf([type][AcquisitionStoreObjectAttributes])
    $attributes.RootDirectory = $parent.DangerousGetHandle()
    $attributes.ObjectName = $unicodePointer
    $attributes.Attributes = 0x40 -bor 0x1000
    return @{ NamePointer = $namePointer; UnicodePointer = $unicodePointer; Value = $attributes }
}

function New-JournalEaBuffer([string]$txId) {
    $name = [Text.Encoding]::ASCII.GetBytes('OBLIVION_ACQ_JOURNAL')
    $value = [Text.Encoding]::ASCII.GetBytes($txId)
    $bytes = New-Object byte[] (9 + $name.Length + $value.Length)
    [BitConverter]::GetBytes([uint32]0).CopyTo($bytes, 0)
    $bytes[4] = 0
    $bytes[5] = [byte]$name.Length
    [BitConverter]::GetBytes([uint16]$value.Length).CopyTo($bytes, 6)
    $name.CopyTo($bytes, 8)
    $bytes[8 + $name.Length] = 0
    $value.CopyTo($bytes, 9 + $name.Length)
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $pointer, $bytes.Length)
    return @{ Pointer = $pointer; Length = $bytes.Length }
}

function Open-JournalRelative(
    [Microsoft.Win32.SafeHandles.SafeFileHandle]$parent,
    [string]$name,
    [uint32]$disposition,
    [IntPtr]$eaPointer,
    [uint32]$eaLength
) {
    $objectAttributes = New-RelativeObjectAttributes $parent $name
    $io = New-Object AcquisitionStoreIoStatusBlock
    $raw = [IntPtr]::Zero
    $access = [uint32](0x00000001 -bor 0x00000004 -bor 0x00000008 -bor 0x00000010 -bor 0x00000080 -bor 0x00100000)
    try {
        $status = [OblivionAcquisitionJournalStoreNative]::NtCreateFile(
            [ref]$raw, $access, [ref]$objectAttributes.Value,
            [ref]$io, [IntPtr]::Zero, 0x80, 0,
            $disposition, 0x40 -bor 0x20, $eaPointer, $eaLength
        )
        if ($status -lt 0) {
            throw ('JOURNAL_NTCREATEFILE_FAILED|' + $name + '|' + (Get-StatusHex $status))
        }
        return New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($raw, $true)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.NamePointer)
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.UnicodePointer)
    }
}

function Assert-NonReparseJournalFile([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle, [string]$label) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(8)
    try {
        if (-not [OblivionAcquisitionJournalStoreNative]::GetFileInformationByHandleEx($handle, 9, $pointer, 8)) {
            throw ('JOURNAL_FILE_ATTRIBUTE_TAG_INFO_UNAVAILABLE|' + $label)
        }
        $attributes = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 0)), 0)
        $tag = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 4)), 0)
        if (($attributes -band 0x00000400) -ne 0 -or $tag -ne 0) {
            throw ('JOURNAL_FILE_REPARSE_POINT_REJECTED|' + $label)
        }
        if (($attributes -band 0x00000010) -ne 0) {
            throw ('JOURNAL_PATH_IS_DIRECTORY|' + $label)
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}
function Read-JournalEa([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal(4096)
    try {
        $io = New-Object AcquisitionStoreIoStatusBlock
        $status = [OblivionAcquisitionJournalStoreNative]::NtQueryEaFile(
            $handle, [ref]$io, $buffer, 4096, 1, [IntPtr]::Zero, 0, [IntPtr]::Zero, 1
        )
        if ($status -lt 0) {
            throw ('JOURNAL_EA_QUERY_FAILED|' + (Get-StatusHex $status))
        }
        $bytes = New-Object byte[] ([int]$io.Information.ToUInt64())
        [Runtime.InteropServices.Marshal]::Copy($buffer, $bytes, 0, $bytes.Length)
        if ($bytes.Length -lt 8) { throw 'JOURNAL_EA_MALFORMED' }
        $nameLength = [int]$bytes[5]
        $valueLength = [BitConverter]::ToUInt16($bytes, 6)
        if ($bytes.Length -lt (9 + $nameLength + $valueLength)) { throw 'JOURNAL_EA_TRUNCATED' }
        return @{
            Name = [Text.Encoding]::ASCII.GetString($bytes, 8, $nameLength)
            Value = [Text.Encoding]::ASCII.GetString($bytes, 9 + $nameLength, $valueLength)
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
    }
}

function Read-JournalText([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $size = [int64]0
    if (-not [OblivionAcquisitionJournalStoreNative]::GetFileSizeEx($handle, [ref]$size)) {
        throw ('JOURNAL_SIZE_READ_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    if ($size -lt 0 -or $size -gt $script:MaxJournalBytes) { throw 'JOURNAL_TOO_LARGE' }
    if ($size -eq 0) { return '' }
    $newPosition = [int64]0
    if (-not [OblivionAcquisitionJournalStoreNative]::SetFilePointerEx($handle, 0, [ref]$newPosition, 0)) {
        throw ('JOURNAL_SEEK_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$size)
    try {
        $read = [uint32]0
        if (-not [OblivionAcquisitionJournalStoreNative]::ReadFile($handle, $pointer, [uint32]$size, [ref]$read, [IntPtr]::Zero) -or
            $read -ne [uint32]$size) {
            throw ('JOURNAL_READ_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $bytes = New-Object byte[] ([int]$read)
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, $bytes.Length)
        return [Text.Encoding]::UTF8.GetString($bytes)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}

function Write-JournalRecord([string]$line) {
    if ([string]::IsNullOrWhiteSpace($line) -or $line.Length -gt 262144 -or
        $line.Contains([string][char]10) -or $line.Contains([string][char]13)) {
        throw 'INVALID_APPEND_LINE'
    }
    $record = ConvertFrom-Json -InputObject $line -ErrorAction Stop
    if ($record.txId -cne $script:TransactionId -or
        [int]$record.seq -ne $script:RecordCount -or
        [string]$record.prevHash -cne $script:LastHash -or
        [string]$record.hash -notmatch '^[a-f0-9]{64}$') {
        throw 'JOURNAL_APPEND_CHAIN_GUARD_FAILED'
    }
    if ($script:RecordCount -eq 0) {
        if ($record.type -ne 'BEGIN' -or $record.prevHash -cne ('0' * 64)) {
            throw 'JOURNAL_BEGIN_REQUIRED'
        }
    }
    elseif ($record.type -eq 'BEGIN') {
        throw 'DUPLICATE_JOURNAL_BEGIN'
    }
    if ($script:RecordCount -ge $script:MaxRecordCount) { throw 'JOURNAL_TOO_MANY_RECORDS' }

    $bytes = [Text.Encoding]::UTF8.GetBytes($line + [string][char]10)
    if ($bytes.Length -gt 262145) { throw 'JOURNAL_APPEND_RECORD_TOO_LARGE' }
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    try {
        [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $pointer, $bytes.Length)
        $written = [uint32]0
        if (-not [OblivionAcquisitionJournalStoreNative]::WriteFile(
            $script:JournalHandle, $pointer, [uint32]$bytes.Length, [ref]$written, [IntPtr]::Zero) -or
            $written -ne [uint32]$bytes.Length) {
            throw ('JOURNAL_APPEND_WRITE_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        if (-not [OblivionAcquisitionJournalStoreNative]::FlushFileBuffers($script:JournalHandle)) {
            throw ('JOURNAL_APPEND_FLUSH_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
    $script:RecordCount += 1
    $script:LastHash = [string]$record.hash
    return @{
        ok = $true
        type = 'appended'
        recordCount = $script:RecordCount
        bytesWritten = $bytes.Length
        lastHash = $script:LastHash
        flushed = $true
    }
}

function Initialize-Store($request) {
    if ($request.op -ne 'init' -or $request.rootPath -isnot [string] -or
        $request.rootIdentity -isnot [string] -or $request.txId -isnot [string] -or
        $request.mode -notin @('create', 'open')) {
        throw 'INVALID_STORE_INITIALIZATION_REQUEST'
    }
    if ($request.rootIdentity -notmatch '^[A-F0-9]{16}:[a-f0-9]{32}$' -or
        $request.txId -notmatch '^[a-f0-9]{32}$') {
        throw 'INVALID_STORE_IDENTITY_OR_TRANSACTION_ID'
    }
    if ($request.rootPath -notmatch '^[A-Za-z]:\\' -or $request.rootPath.StartsWith('\\') -or
        $request.rootPath.Contains('/') -or [IO.Path]::GetFullPath($request.rootPath) -cne $request.rootPath) {
        throw 'INVALID_STORE_ROOT_PATH'
    }
    $script:TransactionId = $request.txId
    $script:JournalName = 'acquisition-' + $script:TransactionId + '.jsonl'

    $rootAccess = [uint32](0x00000001 -bor 0x00000002 -bor 0x00000008 -bor 0x00000080 -bor 0x00100000)
    $rootFlags = [uint32](0x00200000 -bor 0x02000000)
    $extendedRoot = if ($request.rootPath.StartsWith('\\?\')) {
        $request.rootPath
    } else {
        '\\?\' + $request.rootPath
    }
    $script:RootHandle = [OblivionAcquisitionJournalStoreNative]::CreateFile(
        $extendedRoot, $rootAccess, 0x00000003, [IntPtr]::Zero, 3,
        $rootFlags, [IntPtr]::Zero
    )
    if ($script:RootHandle.IsInvalid) {
        throw ('JOURNAL_ROOT_OPEN_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    Assert-NonReparseDirectory $script:RootHandle $request.rootPath
    $actualRootIdentity = Get-FileIdentity $script:RootHandle
    if ($actualRootIdentity -cne $request.rootIdentity) {
        throw ('JOURNAL_ROOT_IDENTITY_MISMATCH|expected=' + $request.rootIdentity + '|actual=' + $actualRootIdentity)
    }

    $eaPointer = [IntPtr]::Zero
    $eaLength = [uint32]0
    if ($request.mode -eq 'create') {
        $ea = New-JournalEaBuffer $script:TransactionId
        $eaPointer = $ea.Pointer
        $eaLength = [uint32]$ea.Length
    }
    try {
        $disposition = if ($request.mode -eq 'create') { [uint32]2 } else { [uint32]1 }
        $script:JournalHandle = Open-JournalRelative $script:RootHandle $script:JournalName $disposition $eaPointer $eaLength
    }
    finally {
        if ($request.mode -eq 'create' -and $eaPointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::FreeHGlobal($eaPointer)
        }
    }

    Assert-NonReparseJournalFile $script:JournalHandle $script:JournalName
    $journalEa = Read-JournalEa $script:JournalHandle
    if ($journalEa.Name -cne 'OBLIVION_ACQ_JOURNAL' -or $journalEa.Value -cne $script:TransactionId) {
        throw 'JOURNAL_EA_TRANSACTION_MISMATCH'
    }
    $journalIdentity = Get-FileIdentity $script:JournalHandle
    $initialText = Read-JournalText $script:JournalHandle
    if ($request.mode -eq 'create' -and $initialText.Length -ne 0) {
        throw 'NEW_JOURNAL_NOT_EMPTY'
    }

    $script:RecordCount = 0
    $script:LastHash = ('0' * 64)
    if ($initialText.Length -gt 0) {
        if (-not $initialText.EndsWith([string][char]10) -or $initialText.Contains([string][char]13)) {
            throw 'EXISTING_JOURNAL_LINE_ENDING_INVALID'
        }
        $lines = @([regex]::Split($initialText, [string][char]10) | Where-Object { $_.Length -gt 0 })
        if ($lines.Count -gt $script:MaxRecordCount) { throw 'JOURNAL_TOO_MANY_RECORDS' }
        foreach ($line in $lines) {
            $record = ConvertFrom-Json -InputObject $line -ErrorAction Stop
            if ($record.txId -cne $script:TransactionId -or [int]$record.seq -ne $script:RecordCount -or
                [string]$record.prevHash -cne $script:LastHash -or
                [string]$record.hash -notmatch '^[a-f0-9]{64}$') {
                throw 'EXISTING_JOURNAL_SEQUENCE_OR_CHAIN_INVALID'
            }
            $script:RecordCount += 1
            $script:LastHash = [string]$record.hash
        }
    }

    return @{
        ok = $true
        type = 'ready'
        rootIdentity = $actualRootIdentity
        journalName = $script:JournalName
        journalFileIdentity = $journalIdentity
        recordCount = $script:RecordCount
        initialTextB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($initialText))
    }
}

try {
    $initLine = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($initLine) -or $initLine.Length -gt 16384) {
        throw 'STORE_INITIALIZATION_LINE_INVALID'
    }
    $initRequest = ConvertFrom-Json -InputObject $initLine -ErrorAction Stop
    $ready = Initialize-Store $initRequest
    Send-Response $ready

    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }
        if ($line.Length -eq 0 -or $line.Length -gt ($script:MaxJournalBytes * 2)) {
            throw 'STORE_COMMAND_LINE_INVALID'
        }
        $command = ConvertFrom-Json -InputObject $line -ErrorAction Stop
        switch ([string]$command.op) {
            'append' {
                if ($command.lineB64 -isnot [string] -or $command.lineB64.Length -gt 524288) {
                    throw 'STORE_APPEND_PAYLOAD_INVALID'
                }
                $recordLine = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($command.lineB64))
                $result = Write-JournalRecord $recordLine
                Send-Response $result
            }
            'read' {
                $text = Read-JournalText $script:JournalHandle
                Send-Response @{
                    ok = $true
                    type = 'read'
                    recordCount = $script:RecordCount
                    textB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))
                }
            }
            'close' {
                if ($script:JournalHandle) { $script:JournalHandle.Dispose(); $script:JournalHandle = $null }
                if ($script:RootHandle) { $script:RootHandle.Dispose(); $script:RootHandle = $null }
                Send-Response @{ ok = $true; type = 'closed' }
                exit 0
            }
            default { throw 'STORE_COMMAND_UNSUPPORTED' }
        }
    }
}
catch {
    $message = $_.Exception.Message
    $code = 'JOURNAL_STORE_HELPER_FAILED'
    if ($message -match '^([A-Z0-9_]+)\|') { $code = $Matches[1] }
    try {
        Send-Response @{ ok = $false; code = $code; message = $message }
    } catch { }
    exit 2
}
finally {
    if ($script:JournalHandle) { $script:JournalHandle.Dispose() }
    if ($script:RootHandle) { $script:RootHandle.Dispose() }
}
