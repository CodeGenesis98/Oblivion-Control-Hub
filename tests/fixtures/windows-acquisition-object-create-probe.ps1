$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$rootPath = $env:OBLIVION_ACQ_OBJECT_ROOT
$expectedRootIdentity = $env:OBLIVION_ACQ_OBJECT_ROOT_ID
$name = $env:OBLIVION_ACQ_OBJECT_NAME
$objectType = $env:OBLIVION_ACQ_OBJECT_TYPE
$txId = $env:OBLIVION_ACQ_OBJECT_TX_ID
$nonce = $env:OBLIVION_ACQ_OBJECT_NONCE

if ([string]::IsNullOrWhiteSpace($rootPath) -or [string]::IsNullOrWhiteSpace($name) -or
    $objectType -notin @('file', 'directory') -or $txId -notmatch '^[a-f0-9]{32}$' -or
    $nonce -notmatch '^[a-f0-9]{32}$' -or $expectedRootIdentity -notmatch '^[A-F0-9]{16}:[a-f0-9]{32}$') {
    throw 'OBJECT_FIXTURE_INPUT_INVALID'
}

$nativeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
[StructLayout(LayoutKind.Sequential)] public struct OaFixtureIoStatus { public IntPtr StatusOrPointer; public UIntPtr Information; }
[StructLayout(LayoutKind.Sequential)] public struct OaFixtureUnicode { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
[StructLayout(LayoutKind.Sequential)] public struct OaFixtureObjectAttributes
{
    public int Length; public IntPtr RootDirectory; public IntPtr ObjectName;
    public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService;
}
public static class OblivionAcquisitionObjectFixtureNative
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    public static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass, IntPtr buffer, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetFinalPathNameByHandleW")]
    public static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);
    [DllImport("ntdll.dll")]
    public static extern int NtCreateFile(out IntPtr handle, uint access, ref OaFixtureObjectAttributes attributes,
        out OaFixtureIoStatus io, IntPtr allocationSize, uint fileAttributes, uint share,
        uint disposition, uint options, IntPtr ea, uint eaLength);
}
'@
Add-Type -TypeDefinition $nativeSource -Language CSharp

function Get-FileIdentity([Microsoft.Win32.SafeHandles.SafeFileHandle]$handle) {
    $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(24)
    try {
        if (-not [OblivionAcquisitionObjectFixtureNative]::GetFileInformationByHandleEx($handle, 18, $pointer, 24)) {
            throw ('FIXTURE_FILE_ID_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $bytes = New-Object byte[] 24
        [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, 24)
        $volume = [BitConverter]::ToUInt64($bytes, 0).ToString('X16')
        $id = New-Object byte[] 16
        [Array]::Copy($bytes, 8, $id, 0, 16)
        return $volume + ':' + [BitConverter]::ToString($id).Replace('-', '').ToLowerInvariant()
    }
    finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
}

function New-ObjectEa([string]$eaName, [string]$eaValue) {
    $nameBytes = [Text.Encoding]::ASCII.GetBytes($eaName)
    $valueBytes = [Text.Encoding]::ASCII.GetBytes($eaValue)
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

$extendedRoot = if ($rootPath.StartsWith('\\?\')) { $rootPath } else { '\\?\' + $rootPath }
$rootAccess = [uint32](0x00000001 -bor 0x00000002 -bor 0x00000004 -bor 0x00000080 -bor 0x00100000)
$root = [OblivionAcquisitionObjectFixtureNative]::CreateFile(
    $extendedRoot, $rootAccess, 3, [IntPtr]::Zero, 3,
    0x00200000 -bor 0x02000000, [IntPtr]::Zero
)
if ($null -eq $root -or $root.IsInvalid) {
    throw ('FIXTURE_ROOT_OPEN_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
}

$handle = $null
$ea = New-ObjectEa 'OBLIVION_ACQ_OBJECT' ($txId + ':' + $nonce)
$namePointer = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($name)
$unicodePointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(16)
try {
    if ((Get-FileIdentity $root) -cne $expectedRootIdentity) { throw 'FIXTURE_ROOT_IDENTITY_MISMATCH' }
    $unicode = New-Object OaFixtureUnicode
    $unicode.Length = [uint16]($name.Length * 2)
    $unicode.MaximumLength = [uint16]($name.Length * 2 + 2)
    $unicode.Buffer = $namePointer
    [Runtime.InteropServices.Marshal]::StructureToPtr($unicode, $unicodePointer, $false)
    $attributes = New-Object OaFixtureObjectAttributes
    $attributes.Length = [Runtime.InteropServices.Marshal]::SizeOf([type][OaFixtureObjectAttributes])
    $attributes.RootDirectory = $root.DangerousGetHandle()
    $attributes.ObjectName = $unicodePointer
    $attributes.Attributes = 0x40 -bor 0x1000
    $io = New-Object OaFixtureIoStatus
    $raw = [IntPtr]::Zero
    $access = [uint32](0x00000080 -bor 0x00000008 -bor 0x00100000)
    $options = [uint32](0x20 -bor $(if ($objectType -eq 'directory') { 0x1 } else { 0x40 }))
    if ($objectType -eq 'directory') { $access = $access -bor 0x00000001 }
    $status = [OblivionAcquisitionObjectFixtureNative]::NtCreateFile(
        [ref]$raw, $access, [ref]$attributes, [ref]$io, [IntPtr]::Zero,
        $(if ($objectType -eq 'directory') { 0x10 } else { 0x80 }),
        3, 2, $options, $ea.Pointer, [uint32]$ea.Length
    )
    if ($status -lt 0) {
        $hex = '0x' + [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$status), 0).ToString('X8')
        throw ('FIXTURE_NTCREATEFILE_FAILED|' + $hex)
    }
    $handle = New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($raw, $true)
    $identity = Get-FileIdentity $handle
    $builder = New-Object System.Text.StringBuilder(32768)
    $finalLength = [OblivionAcquisitionObjectFixtureNative]::GetFinalPathNameByHandle($handle, $builder, [uint32]$builder.Capacity, 1)
    if ($finalLength -eq 0 -or $finalLength -ge $builder.Capacity) { throw 'FIXTURE_FINAL_PATH_FAILED' }
    [pscustomobject]@{
        ok = $true
        objectType = $objectType
        objectIdentity = $identity
        canonicalPath = $builder.ToString()
        eaName = 'OBLIVION_ACQ_OBJECT'
        eaValue = $txId + ':' + $nonce
    } | ConvertTo-Json -Compress
}
finally {
    if ($null -ne $handle) { $handle.Dispose() }
    $root.Dispose()
    [Runtime.InteropServices.Marshal]::FreeHGlobal($ea.Pointer)
    [Runtime.InteropServices.Marshal]::FreeHGlobal($namePointer)
    [Runtime.InteropServices.Marshal]::FreeHGlobal($unicodePointer)
}
