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
public struct OaRecoveryIoStatusBlock { public IntPtr StatusOrPointer; public UIntPtr Information; }
[StructLayout(LayoutKind.Sequential)]
public struct OaRecoveryUnicodeString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
[StructLayout(LayoutKind.Sequential)]
public struct OaRecoveryObjectAttributes
{
    public int Length; public IntPtr RootDirectory; public IntPtr ObjectName;
    public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService;
}
public static class OblivionAcquisitionRecoveryNative
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    public static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetDriveTypeW")]
    public static extern uint GetDriveType(string rootPath);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass, IntPtr buffer, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetFinalPathNameByHandleW")]
    public static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileSizeEx(SafeFileHandle handle, out long size);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetFilePointerEx(SafeFileHandle handle, long distance, out long position, uint moveMethod);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool ReadFile(SafeFileHandle handle, IntPtr buffer, uint count, out uint read, IntPtr overlapped);
    [DllImport("ntdll.dll")]
    public static extern int NtCreateFile(out IntPtr handle, uint access, ref OaRecoveryObjectAttributes attributes,
        out OaRecoveryIoStatusBlock io, IntPtr allocationSize, uint fileAttributes, uint share,
        uint disposition, uint options, IntPtr ea, uint eaLength);
    [DllImport("ntdll.dll")]
    public static extern int NtQueryEaFile(SafeFileHandle handle, out OaRecoveryIoStatusBlock io,
        IntPtr buffer, uint length, byte singleEntry, IntPtr eaList, uint eaListLength, IntPtr eaIndex, byte restartScan);
    [DllImport("ntdll.dll")]
    public static extern int NtQueryDirectoryFile(SafeFileHandle handle, IntPtr ev, IntPtr apc, IntPtr apcContext,
        out OaRecoveryIoStatusBlock io, IntPtr buffer, uint length, int informationClass,
        byte singleEntry, IntPtr fileName, byte restartScan);
    [DllImport("ntdll.dll")]
    public static extern int NtSetInformationFile(SafeFileHandle handle, out OaRecoveryIoStatusBlock io,
        IntPtr information, uint length, int informationClass);
}
'@
Add-Type -TypeDefinition $nativeSource -Language CSharp

$script:Roots = @()
$script:Journals = @{}
$script:Targets = @{}
$script:FileObservations = @{}
$script:ParentHandles = New-Object System.Collections.Generic.List[object]
$script:MaxJournalBytes = 1048576
$script:MaxOperations = 10000
$script:StatusNoMoreFiles = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('80000006', 16)), 0)
$script:StatusObjectNameNotFound = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C0000034', 16)), 0)
$script:StatusObjectPathNotFound = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C000003A', 16)), 0)
$script:StatusSharingViolation = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C0000043', 16)), 0)
$script:StatusAccessDenied = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C0000022', 16)), 0)
$script:StatusNoEasOnFile = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C0000052', 16)), 0)
$script:StatusEaEntryMissing = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C0000051', 16)), 0)
$script:StatusReparseEncountered = [BitConverter]::ToInt32([BitConverter]::GetBytes([Convert]::ToUInt32('C000050B', 16)), 0)

function Send-Response($value) {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Depth 20 -Compress))
    [Console]::Out.Flush()
}

function Get-StatusHex([int]$status) {
    return ('0x' + [BitConverter]::ToUInt32([BitConverter]::GetBytes($status), 0).ToString('X8'))
}

function Get-StatusCode([int]$status) {
    if ($status -eq $script:StatusObjectNameNotFound -or $status -eq $script:StatusObjectPathNotFound) { return 'PATH_COMPONENT_NOT_FOUND' }
    if ($status -eq $script:StatusSharingViolation) { return 'SHARING_VIOLATION' }
    if ($status -eq $script:StatusAccessDenied) { return 'ACCESS_DENIED' }
    if ($status -eq $script:StatusReparseEncountered) { return 'REPARSE_POINT_REJECTED' }
    return 'NTSTATUS_' + (Get-StatusHex $status).Substring(2)
}

function Get-FileIdentity([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionAcquisitionRecoveryNative]::GetFileInformationByHandleEx($handle, 18, $pointer, 24)) {
            throw ('FILE_ID_INFO_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $bytes = New-Object byte[] 24
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, 24)
        $volume = [BitConverter]::ToUInt64($bytes, 0).ToString('X16')
        $idBytes = New-Object byte[] 16
        [Array]::Copy($bytes, 8, $idBytes, 0, 16)
        return $volume + ':' + [BitConverter]::ToString($idBytes).Replace('-', '').ToLowerInvariant()
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
}

function Get-FinalPath([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $builder = New-Object System.Text.StringBuilder(32768)
    $length = [OblivionAcquisitionRecoveryNative]::GetFinalPathNameByHandle($handle, $builder, [uint32]$builder.Capacity, 1)
    if ($length -eq 0 -or $length -ge $builder.Capacity) {
        throw ('FINAL_PATH_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    return $builder.ToString()
}

function Get-HandleMetadata([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle, [string]$label, [bool]$expectDirectory) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(8)
    try {
        if (-not [OblivionAcquisitionRecoveryNative]::GetFileInformationByHandleEx($handle, 9, $pointer, 8)) {
            throw ('ATTRIBUTE_TAG_INFO_UNAVAILABLE|' + $label + '|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $attributes = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 0)), 0)
        $tag = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($pointer, 4)), 0)
        if (($attributes -band 0x00000400) -ne 0 -or $tag -ne 0) {
            throw ('REPARSE_POINT_REJECTED|' + $label)
        }
        $isDirectory = ($attributes -band 0x00000010) -ne 0
        if ($isDirectory -ne $expectDirectory) {
            throw ('OBJECT_TYPE_MISMATCH|' + $label)
        }
        return @{ Attributes = $attributes; IsDirectory = $isDirectory }
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
}

function Get-HandleStandardInfo([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionAcquisitionRecoveryNative]::GetFileInformationByHandleEx($handle, 1, $pointer, 24)) {
            throw ('FILE_STANDARD_INFO_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $links = [Runtime.InteropServices.Marshal]::ReadInt32($pointer, 16)
        $deletePending = ([Runtime.InteropServices.Marshal]::ReadByte($pointer, 20) -ne 0)
        $isDirectory = ([Runtime.InteropServices.Marshal]::ReadByte($pointer, 21) -ne 0)
        return @{ LinkCount = $links; DeletePending = $deletePending; IsDirectory = $isDirectory }
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
}

function Get-HandleSha256([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $size = [long]0
    if (-not [OblivionAcquisitionRecoveryNative]::GetFileSizeEx($handle, [ref]$size)) {
        throw ('FILE_SIZE_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    if ($size -lt 0 -or $size -gt 536870912) { throw 'FILE_SIZE_OUT_OF_RANGE' }
    $position = [long]0
    if (-not [OblivionAcquisitionRecoveryNative]::SetFilePointerEx($handle, 0, [ref]$position, 0)) {
        throw ('FILE_SEEK_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(65536)
    $total = [long]0
    try {
        while ($true) {
            [uint32]$read = 0
            if (-not [OblivionAcquisitionRecoveryNative]::ReadFile($handle, $pointer, 65536, [ref]$read, [IntPtr]::Zero)) {
                throw ('FILE_READ_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
            }
            if ($read -eq 0) { break }
            $total += [long]$read
            if ($total -gt $size) { throw 'FILE_SIZE_CHANGED_DURING_HASH' }
            $buffer = New-Object byte[] ([int]$read)
            [Runtime.InteropServices.Marshal]::Copy($pointer, $buffer, 0, [int]$read)
            $null = $sha.TransformBlock($buffer, 0, $buffer.Length, $buffer, 0)
        }
        $empty = New-Object byte[] 0
        $null = $sha.TransformFinalBlock($empty, 0, 0)
        if ($total -ne $size) { throw 'FILE_SIZE_CHANGED_DURING_HASH' }
        $afterSize = [long]0
        if (-not [OblivionAcquisitionRecoveryNative]::GetFileSizeEx($handle, [ref]$afterSize) -or $afterSize -ne $size) {
            throw 'FILE_SIZE_CHANGED_DURING_HASH'
        }
        return ([BitConverter]::ToString($sha.Hash)).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
        [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer)
    }
}
function New-RelativeAttributes([Microsoft.Win32.SafeHandles.SafeFileHandle]$parent, [string]$name) {
    if ([string]::IsNullOrWhiteSpace($name) -or $name -in @('.', '..') -or
        $name.Contains('\') -or $name.Contains('/') -or $name.Contains(':') -or $name.Contains([string][char]0)) {
        throw ('INVALID_RELATIVE_COMPONENT|' + $name)
    }
    $namePointer = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($name)
    $unicodePointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(16)
    $unicode = New-Object OaRecoveryUnicodeString
    $unicode.Length = [uint16]($name.Length * 2)
    $unicode.MaximumLength = [uint16]($name.Length * 2 + 2)
    $unicode.Buffer = $namePointer
    [Runtime.InteropServices.Marshal]::StructureToPtr($unicode, $unicodePointer, $false)
    $attributes = New-Object OaRecoveryObjectAttributes
    $attributes.Length = [Runtime.InteropServices.Marshal]::SizeOf([type][OaRecoveryObjectAttributes])
    $attributes.RootDirectory = $parent.DangerousGetHandle()
    $attributes.ObjectName = $unicodePointer
    $attributes.Attributes = 0x40 -bor 0x1000
    return @{ NamePointer = $namePointer; UnicodePointer = $unicodePointer; Value = $attributes }
}

function Open-Relative(
    [Microsoft.Win32.SafeHandles.SafeFileHandle]$parent,
    [string]$name,
    [uint32]$access,
    [uint32]$share,
    [uint32]$disposition,
    [uint32]$options
) {
    $objectAttributes = New-RelativeAttributes $parent $name
    $io = New-Object OaRecoveryIoStatusBlock
    $raw = [IntPtr]::Zero
    try {
        $status = [OblivionAcquisitionRecoveryNative]::NtCreateFile(
            [ref]$raw, $access, [ref]$objectAttributes.Value, [ref]$io,
            [IntPtr]::Zero, 0x80, $share, $disposition, $options, [IntPtr]::Zero, 0
        )
        if ($status -lt 0) {
            throw ((Get-StatusCode $status) + '|' + $name + '|' + (Get-StatusHex $status))
        }
        if ($raw -eq [IntPtr]::Zero -or $raw -eq [IntPtr](-1)) { throw ('NTCREATEFILE_INVALID_HANDLE|' + $name) }
        return New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($raw, $true)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.NamePointer)
        [Runtime.InteropServices.Marshal]::FreeHGlobal($objectAttributes.UnicodePointer)
    }
}

function New-EaRequest([string]$name) {
    $nameBytes = [Text.Encoding]::ASCII.GetBytes($name)
    $bytes = New-Object byte[] (6 + $nameBytes.Length)
    [BitConverter]::GetBytes([uint32]0).CopyTo($bytes, 0)
    $bytes[4] = [byte]$nameBytes.Length
    $nameBytes.CopyTo($bytes, 5)
    $bytes[5 + $nameBytes.Length] = 0
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $pointer, $bytes.Length)
    return @{ Pointer = $pointer; Length = $bytes.Length }
}

function Read-NamedEa([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle, [string]$name) {
    $request = New-EaRequest $name
    $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal(4096)
    try {
        $io = New-Object OaRecoveryIoStatusBlock
        $status = [OblivionAcquisitionRecoveryNative]::NtQueryEaFile(
            $handle, [ref]$io, $buffer, 4096, 1,
            $request.Pointer, [uint32]$request.Length, [IntPtr]::Zero, 1
        )
        if ($status -eq $script:StatusNoEasOnFile -or $status -eq $script:StatusEaEntryMissing) {
            return $null
        }
        if ($status -lt 0) { throw ('EA_QUERY_FAILED|' + $name + '|' + (Get-StatusHex $status)) }
        $length = [int]$io.Information.ToUInt64()
        if ($length -lt 9) { throw ('EA_RESPONSE_MALFORMED|' + $name) }
        $bytes = New-Object byte[] $length
        [Runtime.InteropServices.Marshal]::Copy($buffer, $bytes, 0, $length)
        $nameLength = [int]$bytes[5]
        $valueLength = [int][BitConverter]::ToUInt16($bytes, 6)
        if ($nameLength -lt 1 -or $length -lt (9 + $nameLength + $valueLength) -or $bytes[8 + $nameLength] -ne 0) {
            throw ('EA_RESPONSE_TRUNCATED|' + $name)
        }
        $returnedName = [Text.Encoding]::ASCII.GetString($bytes, 8, $nameLength)
        if ($returnedName -cne $name) { throw ('EA_NAME_MISMATCH|' + $name) }
        return [Text.Encoding]::ASCII.GetString($bytes, 9 + $nameLength, $valueLength)
    }
    finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($request.Pointer)
        [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
    }
}

function Read-HandleText([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $size = [int64]0
    if (-not [OblivionAcquisitionRecoveryNative]::GetFileSizeEx($handle, [ref]$size)) {
        throw ('JOURNAL_SIZE_UNAVAILABLE|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    if ($size -lt 1 -or $size -gt $script:MaxJournalBytes) { throw 'JOURNAL_SIZE_INVALID' }
    $position = [int64]0
    if (-not [OblivionAcquisitionRecoveryNative]::SetFilePointerEx($handle, 0, [ref]$position, 0)) {
        throw ('JOURNAL_SEEK_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$size)
    try {
        $read = [uint32]0
        if (-not [OblivionAcquisitionRecoveryNative]::ReadFile($handle, $pointer, [uint32]$size, [ref]$read, [IntPtr]::Zero) -or
            $read -ne [uint32]$size) {
            throw ('JOURNAL_READ_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $bytes = New-Object byte[] ([int]$read)
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, $bytes.Length)
        $encoding = New-Object System.Text.UTF8Encoding($false, $true)
        return $encoding.GetString($bytes)
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
}

function Get-DirectoryNames([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal(65536)
    $names = New-Object System.Collections.Generic.List[string]
    $restart = [byte]1
    try {
        while ($true) {
            $io = New-Object OaRecoveryIoStatusBlock
            $status = [OblivionAcquisitionRecoveryNative]::NtQueryDirectoryFile(
                $handle, [IntPtr]::Zero, [IntPtr]::Zero, [IntPtr]::Zero,
                [ref]$io, $buffer, 65536, 1, 0, [IntPtr]::Zero, $restart
            )
            $restart = 0
            if ($status -eq $script:StatusNoMoreFiles) { break }
            if ($status -lt 0) { throw ('ROOT_DIRECTORY_ENUMERATION_FAILED|' + (Get-StatusHex $status)) }
            $offset = 0
            while ($true) {
                if ($offset -gt 65000) { throw 'DIRECTORY_ENTRY_OFFSET_INVALID' }
                $next = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($buffer, $offset)), 0)
                $nameLength = [BitConverter]::ToUInt32([BitConverter]::GetBytes([Runtime.InteropServices.Marshal]::ReadInt32($buffer, $offset + 60)), 0)
                if (($nameLength % 2) -ne 0 -or $nameLength -gt 65500) { throw 'DIRECTORY_ENTRY_NAME_LENGTH_INVALID' }
                if ($nameLength -gt 0) {
                    $names.Add([Runtime.InteropServices.Marshal]::PtrToStringUni([IntPtr]::Add($buffer, $offset + 64), [int]($nameLength / 2)))
                }
                if ($next -eq 0) { break }
                if ($next -lt 64 -or ($offset + [int]$next) -gt 65536) { throw 'DIRECTORY_ENTRY_CHAIN_INVALID' }
                $offset += [int]$next
            }
        }
        return $names.ToArray()
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer) }
}

function Test-StrictChild([string]$parent, [string]$child) {
    $p = $parent.TrimEnd('\')
    return $child.StartsWith($p + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Open-Root([object]$root) {
    if ($root.rootPath -isnot [string] -or $root.rootPath -notmatch '^[A-Za-z]:\\' -or
        $root.rootPath.StartsWith('\\') -or $root.rootPath.Contains('/') -or
        [IO.Path]::GetFullPath($root.rootPath) -cne $root.rootPath) {
        throw 'INVALID_ALLOWED_ROOT_PATH'
    }
    if ($root.rootIdentity -isnot [string] -or $root.rootIdentity -notmatch '^[A-F0-9]{16}:[a-f0-9]{32}$') {
        throw 'INVALID_ALLOWED_ROOT_IDENTITY'
    }
    $driveType = [OblivionAcquisitionRecoveryNative]::GetDriveType($root.rootPath.Substring(0, 3))
    if ($driveType -notin @(2, 3, 6)) { throw ('NON_LOCAL_OR_UNSUPPORTED_ALLOWED_ROOT|' + $root.rootPath + '|driveType=' + $driveType) }
    $extended = if ($root.rootPath.StartsWith('\\?\')) { $root.rootPath } else { '\\?\' + $root.rootPath }
    $access = [uint32](0x00000001 -bor 0x00000080 -bor 0x00100000)
    $handle = [OblivionAcquisitionRecoveryNative]::CreateFile(
        $extended, $access, 0x00000003, [IntPtr]::Zero, 3,
        0x00200000 -bor 0x02000000, [IntPtr]::Zero
    )
    if ($null -eq $handle -or $handle.IsInvalid) {
        if ($null -ne $handle) { $handle.Dispose() }
        throw ('ALLOWED_ROOT_OPEN_FAILED|' + $root.rootPath + '|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    try {
        $meta = Get-HandleMetadata $handle $root.rootPath $true
        $actualIdentity = Get-FileIdentity $handle
        if ($actualIdentity -cne $root.rootIdentity) {
            throw ('ALLOWED_ROOT_IDENTITY_MISMATCH|' + $root.rootPath + '|actual=' + $actualIdentity)
        }
        $canonical = Get-FinalPath $handle
        return [pscustomobject]@{
            Path = $root.rootPath
            Identity = $actualIdentity
            Canonical = $canonical
            Handle = $handle
        }
    }
    catch {
        $handle.Dispose()
        throw
    }
}

function Discover-Journals {
    $all = New-Object System.Collections.Generic.List[object]
    $blockers = New-Object System.Collections.Generic.List[object]
    foreach ($root in $script:Roots) {
        $names = @(Get-DirectoryNames $root.Handle)
        foreach ($name in $names) {
            if ($name -notmatch '^acquisition-(.+)[.]jsonl$') { continue }
            $rawTxId = [string]$Matches[1]
            $txId = $null
            if ($rawTxId -match '^[a-f0-9]{32}$') { $txId = $rawTxId.ToLowerInvariant() }
            if ($null -eq $txId -or $name -cne ('acquisition-' + $txId + '.jsonl')) {
                $blockers.Add([pscustomobject]@{
                    txId = $txId
                    rootPath = $root.Path
                    rootIdentity = $root.Identity
                    journalName = $name
                    code = 'JOURNAL_NAME_NONCANONICAL'
                    detail = 'Journal-looking filename does not use the exact lowercase 128-bit transaction naming convention.'
                    retryable = $false
                })
                continue
            }
            $journalHandle = $null
            try {
                $journalAccess = [uint32](0x00000001 -bor 0x00000080 -bor 0x00000008 -bor 0x00100000)
                $journalHandle = Open-Relative $root.Handle $name $journalAccess 0 1 (0x40 -bor 0x20)
                $null = Get-HandleMetadata $journalHandle $name $false
                $journalIdentity = Get-FileIdentity $journalHandle
                $canonicalJournal = Get-FinalPath $journalHandle
                if (-not (Test-StrictChild $root.Canonical $canonicalJournal)) {
                    throw 'JOURNAL_CANONICAL_PATH_OUTSIDE_ROOT'
                }
                $eaValue = Read-NamedEa $journalHandle 'OBLIVION_ACQ_JOURNAL'
                if ($null -eq $eaValue -or $eaValue -cne $txId) {
                    throw 'JOURNAL_EA_TRANSACTION_MISMATCH'
                }
                $journalText = Read-HandleText $journalHandle
                $entry = [pscustomobject]@{
                    TxId = $txId
                    RootPath = $root.Path
                    RootIdentity = $root.Identity
                    CanonicalRoot = $root.Canonical
                    JournalName = $name
                    JournalFileIdentity = $journalIdentity
                    CanonicalJournalPath = $canonicalJournal
                    TextB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($journalText))
                    Handle = $journalHandle
                }
                $script:Journals[$txId] = $entry
                $all.Add([pscustomobject]@{
                    txId = $txId
                    rootPath = $root.Path
                    rootIdentity = $root.Identity
                    canonicalRoot = $root.Canonical
                    journalName = $name
                    journalFileIdentity = $journalIdentity
                    canonicalJournalPath = $canonicalJournal
                    textB64 = $entry.TextB64
                })
                $journalHandle = $null
            }
            catch {
                $message = $_.Exception.Message
                $code = 'JOURNAL_DISCOVERY_FAILED'
                if ($message -match '^([A-Z0-9_]+)\|') { $code = $Matches[1] }
                $blockers.Add([pscustomobject]@{
                    txId = $txId
                    rootPath = $root.Path
                    rootIdentity = $root.Identity
                    journalName = $name
                    code = $code
                    detail = $message
                    retryable = ($code -eq 'SHARING_VIOLATION')
                })
            }
            finally {
                if ($null -ne $journalHandle) { $journalHandle.Dispose() }
            }
        }
    }
    return @{ Journals = $all.ToArray(); Blockers = $blockers.ToArray() }
}

function Open-ParentDirectory($root, [string]$parentPath) {
    if ($parentPath -ieq $root.Path) {
        return @{ Handle = $root.Handle; Identity = $root.Identity; Missing = $false }
    }
    if (-not (Test-StrictChild $root.Path $parentPath)) { throw 'RECOVERY_PARENT_OUTSIDE_ALLOWED_ROOT' }
    $relative = $parentPath.Substring($root.Path.TrimEnd('\').Length).TrimStart('\')
    $components = @($relative -split '\\')
    $parentHandle = $root.Handle
    foreach ($component in $components) {
        if ([string]::IsNullOrWhiteSpace($component) -or $component -in @('.', '..') -or
            $component -match '[<>:"|?*\x00-\x1f]' -or $component -match '[. ]$') {
            throw 'RECOVERY_PARENT_COMPONENT_INVALID'
        }
        try {
            $access = [uint32](0x00000001 -bor 0x00000080 -bor 0x00100000)
            $child = Open-Relative $parentHandle $component $access 3 1 (0x1 -bor 0x20)
            $null = Get-HandleMetadata $child $component $true
            $script:ParentHandles.Add($child)
            $parentHandle = $child
        }
        catch {
            if ($_.Exception.Message -match '^PATH_COMPONENT_NOT_FOUND\|') {
                return @{ Handle = $null; Identity = $null; Missing = $true }
            }
            throw
        }
    }
    return @{ Handle = $parentHandle; Identity = (Get-FileIdentity $parentHandle); Missing = $false }
}

function Observe-Operations($request) {
    if ($request.txId -isnot [string] -or -not $script:Journals.ContainsKey($request.txId)) {
        throw 'RECOVERY_JOURNAL_NOT_DISCOVERED'
    }
    if ($request.allowedRoots -isnot [System.Array] -or $request.operations -isnot [System.Array] -or
        $request.operations.Count -gt $script:MaxOperations) {
        throw 'RECOVERY_OBSERVATION_REQUEST_INVALID'
    }
    $journal = $script:Journals[$request.txId]
    $rootMap = @{}
    foreach ($allowed in $request.allowedRoots) {
        $match = @($script:Roots | Where-Object { $_.Identity -ceq [string]$allowed.identity -and $_.Path -ieq [string]$allowed.path })
        if ($match.Count -ne 1) { throw 'RECOVERY_ALLOWED_ROOT_NOT_PINNED' }
        $rootMap[[string]$allowed.identity] = $match[0]
    }
    $observations = New-Object System.Collections.Generic.List[object]
    $seen = @{}
    foreach ($operation in $request.operations) {
        $operationId = [string]$operation.operationId
        if ($operationId -notmatch '^[a-f0-9]{32}$' -or $seen.ContainsKey($operationId)) {
            throw 'RECOVERY_OPERATION_ID_INVALID_OR_DUPLICATE'
        }
        $seen[$operationId] = $true
        $rootId = [string]$operation.allowedRootIdentity
        if (-not $rootMap.ContainsKey($rootId)) { throw 'RECOVERY_OPERATION_ROOT_UNKNOWN' }
        $root = $rootMap[$rootId]
        $parent = Open-ParentDirectory $root ([string]$operation.parentPath)
        if ($parent.Missing) {
            $observations.Add([pscustomobject]@{
                operationId = $operationId; exists = $false
                parentIdentity = $null; objectIdentity = $null; eaTxId = $null; eaNonce = $null
            })
            continue
        }
        if ($parent.Identity -cne [string]$operation.parentIdentity) {
            throw ('RECOVERY_PARENT_IDENTITY_CHANGED|' + $operationId)
        }
        $expectedDirectory = ([string]$operation.objectType -ceq 'directory')
        $options = [uint32](0x20 -bor $(if ($expectedDirectory) { 0x1 } else { 0x40 }))
        $access = [uint32](0x00000080 -bor 0x00000008 -bor 0x00100000)
        $mayDelete = ([string]$operation.outcome -cne 'existing')
        $targetHandle = $null
        try {
            $targetHandle = Open-Relative $parent.Handle ([string]$operation.leafName) $access 3 1 $options
        }
        catch {
            if ($_.Exception.Message -match '^PATH_COMPONENT_NOT_FOUND\|') {
                $observations.Add([pscustomobject]@{
                    operationId = $operationId; exists = $false
                    parentIdentity = $null; objectIdentity = $null; eaTxId = $null; eaNonce = $null
                })
                continue
            }
            throw
        }
        $keepTarget = $false
        try {
            $null = Get-HandleMetadata $targetHandle ([string]$operation.leafName) $expectedDirectory
            $objectIdentity = Get-FileIdentity $targetHandle
            $eaValue = Read-NamedEa $targetHandle 'OBLIVION_ACQ_OBJECT'
            $eaTxId = $null
            $eaNonce = $null
            if ($null -ne $eaValue -and $eaValue -match '^([a-f0-9]{32}):([a-f0-9]{32})$') {
                $eaTxId = $Matches[1]
                $eaNonce = $Matches[2]
            }
            $observations.Add([pscustomobject]@{
                operationId = $operationId; exists = $true
                parentIdentity = $parent.Identity; objectIdentity = $objectIdentity
                eaTxId = $eaTxId; eaNonce = $eaNonce
            })
            $key = $request.txId + '/' + $operationId
            if ($script:Targets.ContainsKey($key)) { throw 'RECOVERY_TARGET_ALREADY_OBSERVED' }
            $script:Targets[$key] = [pscustomobject]@{
                Handle = $targetHandle
                ParentIdentity = $parent.Identity
                ParentHandle = $parent.Handle
                LeafName = [string]$operation.leafName
                ObjectType = [string]$operation.objectType
                ObjectOptions = $options
                ObjectIdentity = $objectIdentity
                EaTxId = $eaTxId
                EaNonce = $eaNonce
                ExpectedTxId = $request.txId
                ExpectedNonce = [string]$operation.eaNonce
                MayDelete = $mayDelete
                Outcome = [string]$operation.outcome
            }
            $keepTarget = $true
        }
        finally {
            if (-not $keepTarget -and $null -ne $targetHandle) { $targetHandle.Dispose() }
        }
    }
    return @{ ok = $true; type = 'observed'; txId = $request.txId; observations = $observations.ToArray() }
}

function Observe-Files($request) {
    if ($request.targets -isnot [System.Array] -or $request.targets.Count -gt $script:MaxOperations) {
        throw 'FILE_OBSERVATION_REQUEST_INVALID'
    }
    $rootMap = @{}
    foreach ($root in $script:Roots) { $rootMap[$root.Identity] = $root }
    $observations = New-Object System.Collections.Generic.List[object]
    $seen = @{}
    foreach ($target in $request.targets) {
        $targetId = [string]$target.targetId
        if ($targetId -notmatch '^[a-f0-9]{32}$' -or $seen.ContainsKey($targetId)) {
            throw 'FILE_OBSERVATION_TARGET_ID_INVALID_OR_DUPLICATE'
        }
        $seen[$targetId] = $true
        $rootId = [string]$target.allowedRootIdentity
        if (-not $rootMap.ContainsKey($rootId)) { throw 'FILE_OBSERVATION_ROOT_UNKNOWN' }
        $root = $rootMap[$rootId]
        $parentPath = [string]$target.parentPath
        if ($parentPath -ine $root.Path -and -not (Test-StrictChild $root.Path $parentPath)) {
            throw 'FILE_OBSERVATION_PARENT_OUTSIDE_ROOT'
        }
        $leafName = [string]$target.leafName
        if ([string]::IsNullOrWhiteSpace($leafName) -or $leafName -in @('.', '..') -or
            $leafName.Contains('\') -or $leafName.Contains('/') -or $leafName.Contains(':') -or
            $leafName.Contains([string][char]0) -or $leafName -match '[<>:"|?*\x00-\x1f]' -or $leafName -match '[. ]$') {
            throw 'FILE_OBSERVATION_LEAF_NAME_INVALID'
        }
        $parent = Open-ParentDirectory $root $parentPath
        if ($parent.Missing) {
            $observations.Add([pscustomobject]@{
                targetId = $targetId; exists = $false; parentIdentity = $null; objectIdentity = $null;
                size = $null; sha256 = $null; linkCount = $null; isDirectory = $null; deletePending = $null
            })
            continue
        }
        $fileHandle = $null
        try {
            # Read access only; no write, delete, rename, ACL or EA access is requested.
            # FILE_SHARE_READ deliberately excludes concurrent writers and deleters.
            $access = [uint32](0x00000001 -bor 0x00000080 -bor 0x00100000)
            $fileHandle = Open-Relative $parent.Handle $leafName $access 1 1 (0x20 -bor 0x40)
        }
        catch {
            if ($_.Exception.Message -match '^PATH_COMPONENT_NOT_FOUND\|') {
                $observations.Add([pscustomobject]@{
                    targetId = $targetId; exists = $false; parentIdentity = $null; objectIdentity = $null;
                    size = $null; sha256 = $null; linkCount = $null; isDirectory = $null; deletePending = $null
                })
                continue
            }
            throw
        }
        $keepHandle = $false
        try {
            $metadata = Get-HandleMetadata $fileHandle $leafName $false
            $identityBefore = Get-FileIdentity $fileHandle
            $standardBefore = Get-HandleStandardInfo $fileHandle
            $hash = Get-HandleSha256 $fileHandle
            $identityAfter = Get-FileIdentity $fileHandle
            $standardAfter = Get-HandleStandardInfo $fileHandle
            if ($identityBefore -cne $identityAfter -or
                $standardBefore.LinkCount -ne $standardAfter.LinkCount -or
                $standardBefore.DeletePending -ne $standardAfter.DeletePending -or
                $standardAfter.IsDirectory) {
                throw 'FILE_IDENTITY_OR_TYPE_CHANGED_DURING_OBSERVATION'
            }
            $size = [long]0
            if (-not [OblivionAcquisitionRecoveryNative]::GetFileSizeEx($fileHandle, [ref]$size)) {
                throw 'FILE_SIZE_UNAVAILABLE_AFTER_HASH'
            }
            $observations.Add([pscustomobject]@{
                targetId = $targetId; exists = $true; parentIdentity = $parent.Identity;
                objectIdentity = $identityAfter; size = $size; sha256 = $hash;
                linkCount = $standardAfter.LinkCount; isDirectory = $false;
                deletePending = $standardAfter.DeletePending
            })
            if ($script:FileObservations.ContainsKey($targetId)) { throw 'FILE_OBSERVATION_TARGET_DUPLICATE' }
            $script:FileObservations[$targetId] = $fileHandle
            $keepHandle = $true
        }
        finally {
            if (-not $keepHandle -and $null -ne $fileHandle) { $fileHandle.Dispose() }
        }
    }
    return @{ ok = $true; type = 'files-observed'; observations = $observations.ToArray() }
}
function Close-ParentHandlesForIdentity([string]$identity) {
    for ($index = $script:ParentHandles.Count - 1; $index -ge 0; $index--) {
        $handle = $script:ParentHandles[$index]
        if ((Get-FileIdentity $handle) -ceq $identity) {
            $handle.Dispose()
            $script:ParentHandles.RemoveAt($index)
        }
    }
}
function Apply-Plan($request) {
    if ($request.txId -isnot [string] -or -not $script:Journals.ContainsKey($request.txId) -or
        $request.actions -isnot [System.Array]) {
        throw 'RECOVERY_APPLY_REQUEST_INVALID'
    }
    $deleted = New-Object System.Collections.Generic.List[object]
    $seen = @{}
    foreach ($action in $request.actions) {
        if ([string]$action.action -cne 'delete-owned' -or
            [string]$action.operationId -notmatch '^[a-f0-9]{32}$' -or $seen.ContainsKey([string]$action.operationId)) {
            throw 'RECOVERY_APPLY_ACTION_INVALID'
        }
        $seen[[string]$action.operationId] = $true
        $key = $request.txId + '/' + [string]$action.operationId
        if (-not $script:Targets.ContainsKey($key)) { throw 'RECOVERY_APPLY_TARGET_NOT_PINNED' }
        $target = $script:Targets[$key]
        if (-not $target.MayDelete -or $target.Outcome -ceq 'existing') { throw 'RECOVERY_APPLY_COLLISION_DELETE_FORBIDDEN' }
        if ((Get-FileIdentity $target.ParentHandle) -cne $target.ParentIdentity) { throw 'RECOVERY_APPLY_PARENT_IDENTITY_CHANGED' }
        if ((Get-FileIdentity $target.Handle) -cne $target.ObjectIdentity) { throw 'RECOVERY_APPLY_OBJECT_IDENTITY_CHANGED' }
        if ($target.EaTxId -cne $request.txId -or $target.EaNonce -cne $target.ExpectedNonce) {
            throw 'RECOVERY_APPLY_EA_MARKER_MISMATCH'
        }
        $currentEa = Read-NamedEa $target.Handle 'OBLIVION_ACQ_OBJECT'
        if ($null -eq $currentEa -or $currentEa -cne ($request.txId + ':' + $target.ExpectedNonce)) {
            throw 'RECOVERY_APPLY_EA_RECHECK_FAILED'
        }

        # Observation handles never request DELETE. Close this observation and any
        # descendant-parent handles, then reopen the exact child relative to its
        # still-pinned parent with DELETE access and re-verify identity + EA.
        $parentHandle = $target.ParentHandle
        $target.Handle.Dispose()
        $script:Targets.Remove($key)
        Close-ParentHandlesForIdentity $target.ObjectIdentity
        $deleteAccess = [uint32](0x00010000 -bor 0x00000080 -bor 0x00000008 -bor 0x00100000)
        if ($target.ObjectType -ceq 'directory') { $deleteAccess = $deleteAccess -bor 0x00000001 }
        $deleteHandle = Open-Relative $parentHandle $target.LeafName $deleteAccess 3 1 $target.ObjectOptions
        try {
            $null = Get-HandleMetadata $deleteHandle $target.LeafName ($target.ObjectType -ceq 'directory')
            if ((Get-FileIdentity $deleteHandle) -cne $target.ObjectIdentity) { throw 'RECOVERY_APPLY_REOPENED_OBJECT_IDENTITY_CHANGED' }
            $deleteEa = Read-NamedEa $deleteHandle 'OBLIVION_ACQ_OBJECT'
            if ($null -eq $deleteEa -or $deleteEa -cne ($request.txId + ':' + $target.ExpectedNonce)) {
                throw 'RECOVERY_APPLY_REOPENED_EA_MISMATCH'
            }
            $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(1)
            try {
                [Runtime.InteropServices.Marshal]::WriteByte($pointer, 0, 1)
                $io = New-Object OaRecoveryIoStatusBlock
                $status = [OblivionAcquisitionRecoveryNative]::NtSetInformationFile(
                    $deleteHandle, [ref]$io, $pointer, 1, 13
                )
                if ($status -lt 0) { throw ('RECOVERY_DELETE_BY_HANDLE_FAILED|' + (Get-StatusHex $status)) }
            }
            finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
        }
        finally { $deleteHandle.Dispose() }
        $deleted.Add([pscustomobject]@{
            operationId = [string]$action.operationId
            objectIdentity = $target.ObjectIdentity
            deletedByHandle = $true
        })
    }
    return @{ ok = $true; type = 'applied'; txId = $request.txId; deleted = $deleted.ToArray() }
}
function Release-All {
    foreach ($key in @($script:Targets.Keys)) {
        try { $script:Targets[$key].Handle.Dispose() } catch {}
        $script:Targets.Remove($key)
    }
    foreach ($key in @($script:FileObservations.Keys)) {
        try { $script:FileObservations[$key].Dispose() } catch {}
        $script:FileObservations.Remove($key)
    }
    foreach ($handle in $script:ParentHandles) {
        try { $handle.Dispose() } catch {}
    }
    $script:ParentHandles.Clear()
    foreach ($key in @($script:Journals.Keys)) {
        try { $script:Journals[$key].Handle.Dispose() } catch {}
        $script:Journals.Remove($key)
    }
    foreach ($root in $script:Roots) {
        try { $root.Handle.Dispose() } catch {}
    }
    $script:Roots = @()
}

function Initialize-Session($request) {
    if ($request.op -cne 'init' -or $request.allowedRoots -isnot [System.Array] -or
        $request.allowedRoots.Count -lt 1 -or $request.allowedRoots.Count -gt 100) {
        throw 'RECOVERY_INITIALIZATION_INVALID'
    }
    $seenIds = @{}
    $seenPaths = @{}
    $roots = New-Object System.Collections.Generic.List[object]
    foreach ($item in $request.allowedRoots) {
        if ($seenIds.ContainsKey([string]$item.rootIdentity) -or $seenPaths.ContainsKey(([string]$item.rootPath).ToLowerInvariant())) {
            throw 'RECOVERY_ALLOWED_ROOT_DUPLICATE'
        }
        $seenIds[[string]$item.rootIdentity] = $true
        $seenPaths[([string]$item.rootPath).ToLowerInvariant()] = $true
        $roots.Add((Open-Root $item))
    }
    for ($i = 0; $i -lt $roots.Count; $i++) {
        for ($j = $i + 1; $j -lt $roots.Count; $j++) {
            if ((Test-StrictChild $roots[$i].Canonical $roots[$j].Canonical) -or
                (Test-StrictChild $roots[$j].Canonical $roots[$i].Canonical) -or
                $roots[$i].Canonical -ieq $roots[$j].Canonical) {
                throw 'RECOVERY_ALLOWED_ROOTS_OVERLAP'
            }
        }
    }
    $script:Roots = $roots.ToArray()
    $discovery = Discover-Journals
    return @{
        ok = $true; type = 'ready'
        roots = @($script:Roots | ForEach-Object { @{ rootPath = $_.Path; rootIdentity = $_.Identity; canonicalPath = $_.Canonical } })
        journals = $discovery.Journals
        blockers = $discovery.Blockers
        handleStrategy = 'Pinned allowed-root handles; NtQueryDirectoryFile enumeration; root-relative exclusive journal opens; exact named-EA and FileId verification.'
    }
}

try {
    $initLine = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($initLine) -or $initLine.Length -gt 262144) { throw 'RECOVERY_INIT_LINE_INVALID' }
    $initRequest = ConvertFrom-Json -InputObject $initLine -ErrorAction Stop
    $ready = Initialize-Session $initRequest
    Send-Response $ready
    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { Release-All; exit 0 }
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        try {
            $request = ConvertFrom-Json -InputObject $line -ErrorAction Stop
            switch ([string]$request.op) {
                'observe' { Send-Response (Observe-Operations $request) }
                'observe-files' { Send-Response (Observe-Files $request) }
                'apply' {
                    $result = Apply-Plan $request
                    Send-Response $result
                }
                'close' {
                    Release-All
                    Send-Response @{ ok = $true; type = 'closed'; handlesReleased = $true }
                    exit 0
                }
                default { Send-Response @{ ok = $false; error = @{ code = 'RECOVERY_COMMAND_UNSUPPORTED'; message = [string]$request.op } } }
            }
        }
        catch {
            $cause = $_.Exception
            while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
            $message = $cause.Message
            $code = 'RECOVERY_OPERATION_FAILED'
            if ($message -match '^([A-Z0-9_]+)\|') {
                $code = $Matches[1]
                $message = $message.Substring($message.IndexOf('|') + 1)
            }
            elseif ($message -match '^[A-Z][A-Z0-9_]+$') {
                $code = $message
            }
            Send-Response @{ ok = $false; error = @{ code = $code; message = $message } }
        }
    }
}
catch {
    $cause = $_.Exception
    while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
    $message = $cause.Message
    $code = 'RECOVERY_SESSION_START_FAILED'
    if ($message -match '^([A-Z0-9_]+)\|') {
        $code = $Matches[1]
        $message = $message.Substring($message.IndexOf('|') + 1)
    }
    Send-Response @{ ok = $false; error = @{ code = $code; message = $message } }
    Release-All
    exit 2
}
