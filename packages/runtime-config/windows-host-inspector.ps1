$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$nativeSource = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public sealed class OblivionPathInfo
{
    public string FinalPath { get; set; }
    public string FileIdentity { get; set; }
    public string VolumeSerial { get; set; }
    public string FileId { get; set; }
    public uint Attributes { get; set; }
    public uint ReparseTag { get; set; }
    public bool IsDirectory { get; set; }
}

public static class OblivionWin32PathInspector
{
    private const uint FILE_READ_ATTRIBUTES = 0x00000080;
    private const uint FILE_SHARE_READ = 0x00000001;
    private const uint FILE_SHARE_WRITE = 0x00000002;
    private static readonly object RetainedHandleLock = new object();
    private static readonly List<SafeFileHandle> RetainedHandles = new List<SafeFileHandle>();
    private const uint OPEN_EXISTING = 3;
    private const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
    private const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    private const uint FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
    private const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
    private const int FileAttributeTagInfo = 9;
    private const int FileIdInfo = 18;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    private static extern SafeFileHandle CreateFileW(
        string fileName,
        uint desiredAccess,
        uint shareMode,
        IntPtr securityAttributes,
        uint creationDisposition,
        uint flagsAndAttributes,
        IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(
        SafeFileHandle file,
        int fileInformationClass,
        IntPtr buffer,
        uint bufferSize);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetFinalPathNameByHandleW")]
    private static extern uint GetFinalPathNameByHandleW(
        SafeFileHandle file,
        StringBuilder filePath,
        uint filePathSize,
        uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetDriveTypeW")]
    private static extern uint GetDriveTypeNative(string rootPathName);

    public static uint GetDriveType(string rootPathName)
    {
        return GetDriveTypeNative(rootPathName);
    }

    public static int RetainedHandleCount
    {
        get { lock (RetainedHandleLock) { return RetainedHandles.Count; } }
    }

    public static void ReleaseRetainedHandles()
    {
        lock (RetainedHandleLock)
        {
            foreach (SafeFileHandle handle in RetainedHandles)
            {
                if (handle != null) handle.Dispose();
            }
            RetainedHandles.Clear();
        }
    }

    public static OblivionPathInfo OpenAndDescribe(string path)
    {
        SafeFileHandle handle = CreateFileW(
            path,
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            IntPtr.Zero,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            IntPtr.Zero);

        if (handle == null || handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            if (handle != null) handle.Dispose();
            throw new Win32Exception(error);
        }

        bool retained = false;
        IntPtr attrBuffer = IntPtr.Zero;
        IntPtr idBuffer = IntPtr.Zero;
        try
        {
            attrBuffer = Marshal.AllocHGlobal(8);
            idBuffer = Marshal.AllocHGlobal(24);

            if (!GetFileInformationByHandleEx(handle, FileAttributeTagInfo, attrBuffer, 8))
                throw new InvalidOperationException("FILE_ATTRIBUTE_TAG_INFO_UNAVAILABLE|" + Marshal.GetLastWin32Error());

            uint attributes = unchecked((uint)Marshal.ReadInt32(attrBuffer, 0));
            uint reparseTag = unchecked((uint)Marshal.ReadInt32(attrBuffer, 4));
            if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || reparseTag != 0)
                throw new InvalidOperationException("REPARSE_POINT_REJECTED|" + path + "|" + reparseTag.ToString("X8"));

            if (!GetFileInformationByHandleEx(handle, FileIdInfo, idBuffer, 24))
                throw new InvalidOperationException("FILE_ID_INFO_UNAVAILABLE|" + Marshal.GetLastWin32Error());

            byte[] identityData = new byte[24];
            Marshal.Copy(idBuffer, identityData, 0, identityData.Length);
            ulong volumeSerial = BitConverter.ToUInt64(identityData, 0);
            byte[] id = new byte[16];
            Array.Copy(identityData, 8, id, 0, 16);
            string volumeText = volumeSerial.ToString("X16");
            string idText = BitConverter.ToString(id).Replace("-", "").ToLowerInvariant();

            StringBuilder finalName = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandleW(handle, finalName, (uint)finalName.Capacity, 0x00000001);
            if (length == 0 || length >= finalName.Capacity)
                throw new InvalidOperationException("CANONICAL_PATH_UNAVAILABLE|" + Marshal.GetLastWin32Error());

            OblivionPathInfo result = new OblivionPathInfo
            {
                FinalPath = finalName.ToString(),
                FileIdentity = volumeText + ":" + idText,
                VolumeSerial = volumeText,
                FileId = idText,
                Attributes = attributes,
                ReparseTag = reparseTag,
                IsDirectory = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0
            };

            lock (RetainedHandleLock) { RetainedHandles.Add(handle); }
            retained = true;
            return result;
        }
        finally
        {
            if (attrBuffer != IntPtr.Zero) Marshal.FreeHGlobal(attrBuffer);
            if (idBuffer != IntPtr.Zero) Marshal.FreeHGlobal(idBuffer);
            if (!retained) handle.Dispose();
        }
    }
}
'@
Add-Type -TypeDefinition $nativeSource -Language CSharp

function Stop-Inspection([string]$Code, [string]$Detail) {
    throw [System.InvalidOperationException]::new($Code + '|' + $Detail)
}

function ConvertTo-ExtendedPath([string]$Path) {
    if ($Path.StartsWith('\\?\', [System.StringComparison]::Ordinal)) { return $Path }
    return '\\?\' + $Path
}

function Join-CanonicalPath([string]$Parent, [string]$Child) {
    if ($Parent.EndsWith('\', [System.StringComparison]::Ordinal)) { return $Parent + $Child }
    return $Parent + '\' + $Child
}

function Normalize-ComparePath([string]$Path) {
    return $Path.TrimEnd([char]'\')
}

function Test-PathOverlap([string]$Left, [string]$Right) {
    $a = Normalize-ComparePath $Left
    $b = Normalize-ComparePath $Right
    if ([System.StringComparer]::OrdinalIgnoreCase.Equals($a, $b)) { return $true }
    return $a.StartsWith($b + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
           $b.StartsWith($a + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-StrictChild([string]$Child, [string]$Parent) {
    $a = Normalize-ComparePath $Child
    $b = Normalize-ComparePath $Parent
    return $a.StartsWith($b + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Assert-PropertySet($Object, [string[]]$Allowed, [string]$Code) {
    if ($null -eq $Object -or $Object -isnot [pscustomobject]) { Stop-Inspection $Code 'Expected a JSON object.' }
    $actual = @($Object.PSObject.Properties | ForEach-Object { $_.Name })
    foreach ($name in $actual) {
        if ($Allowed -notcontains $name) { Stop-Inspection $Code ('Unsupported field: ' + $name) }
    }
    foreach ($name in $Allowed) {
        if ($actual -notcontains $name) { Stop-Inspection $Code ('Missing field: ' + $name) }
    }
}

function Get-WindowsPathDescriptor([string]$Path, [string]$ExpectedType, [bool]$MustExist) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path.Length -gt 32760) {
        Stop-Inspection 'INVALID_WINDOWS_PATH' 'Path is empty or exceeds the supported Win32 path length.'
    }
    if ($Path -notmatch '^[A-Za-z]:\\' -or $Path.StartsWith('\\')) {
        Stop-Inspection 'LOCAL_DRIVE_PATH_REQUIRED' $Path
    }
    if ($Path -match '(^|\\)\.{1,2}(\\|$)' -or $Path.Substring(2).Contains(':')) {
        Stop-Inspection 'INVALID_WINDOWS_PATH_COMPONENT' $Path
    }

    $driveRoot = $Path.Substring(0, 3)
    $driveType = [OblivionWin32PathInspector]::GetDriveType($driveRoot)
    if (@(2, 3, 6) -notcontains [int]$driveType) {
        Stop-Inspection 'NON_LOCAL_OR_UNSUPPORTED_VOLUME' ($driveRoot + ' driveType=' + $driveType)
    }

    try {
        $current = [OblivionWin32PathInspector]::OpenAndDescribe((ConvertTo-ExtendedPath $driveRoot))
    }
    catch {
        Stop-Inspection 'VOLUME_ROOT_OPEN_FAILED' ($driveRoot + ' ' + $_.Exception.Message)
    }
    if (-not $current.IsDirectory) { Stop-Inspection 'VOLUME_ROOT_NOT_DIRECTORY' $driveRoot }

    $components = New-Object System.Collections.Generic.List[object]
    $components.Add([pscustomobject]@{
        inputPath = $driveRoot
        canonicalPath = $current.FinalPath
        fileIdentity = $current.FileIdentity
        isDirectory = $current.IsDirectory
        attributes = ('0x{0:X8}' -f $current.Attributes)
        reparseTag = ('0x{0:X8}' -f $current.ReparseTag)
    })

    $tail = $Path.Substring(3)
    $parts = @()
    if ($tail.Length -gt 0) {
        $parts = @($tail.Split([char]'\', [System.StringSplitOptions]::RemoveEmptyEntries))
    }

    $exists = $true
    $nearestExisting = $current.FinalPath
    $missingComponents = @()
    $finalInfo = $current
    for ($i = 0; $i -lt $parts.Length; $i++) {
        $candidate = Join-CanonicalPath $current.FinalPath $parts[$i]
        try {
            $next = [OblivionWin32PathInspector]::OpenAndDescribe((ConvertTo-ExtendedPath $candidate))
        }
        catch [System.ComponentModel.Win32Exception] {
            $nativeCode = $_.Exception.NativeErrorCode
            if ($nativeCode -eq 2 -or $nativeCode -eq 3) {
                if ($MustExist) {
                    Stop-Inspection 'PROTECTED_ROOT_MISSING' ($Path + ' missing at ' + $candidate)
                }
                $exists = $false
                $missingComponents = @($parts[$i..($parts.Length - 1)])
                $canonical = $current.FinalPath
                foreach ($missing in $missingComponents) { $canonical = Join-CanonicalPath $canonical $missing }
                $finalInfo = $null
                break
            }
            Stop-Inspection 'WIN32_COMPONENT_OPEN_FAILED' ($candidate + ' error=' + $nativeCode + ' ' + $_.Exception.Message)
        }
        catch {
            $cause = $_.Exception
            while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
            $message = $cause.Message
            if ($message -match '^([A-Z0-9_]+)\|') {
                $detail = $message.Substring($message.IndexOf('|') + 1)
                Stop-Inspection $Matches[1] $detail
            }
            Stop-Inspection 'WINDOWS_COMPONENT_INSPECTION_FAILED' ($candidate + ' ' + $message)
        }

        $isFinal = ($i -eq ($parts.Length - 1))
        if (-not $isFinal -and -not $next.IsDirectory) {
            Stop-Inspection 'PATH_COMPONENT_NOT_DIRECTORY' $candidate
        }
        if ($isFinal -and $ExpectedType -eq 'directory' -and -not $next.IsDirectory) {
            Stop-Inspection 'EXPECTED_DIRECTORY' $candidate
        }
        if ($isFinal -and $ExpectedType -eq 'file' -and $next.IsDirectory) {
            Stop-Inspection 'EXPECTED_FILE' $candidate
        }
        if ($isFinal -and $ExpectedType -eq 'directory' -and
            [System.StringComparer]::OrdinalIgnoreCase.Equals((Normalize-ComparePath $next.FinalPath), (Normalize-ComparePath $current.FinalPath))) {
            Stop-Inspection 'DEDICATED_DIRECTORY_REQUIRED' $Path
        }

        $current = $next
        $nearestExisting = $current.FinalPath
        $finalInfo = $current
        $components.Add([pscustomobject]@{
            inputPath = $candidate
            canonicalPath = $next.FinalPath
            fileIdentity = $next.FileIdentity
            isDirectory = $next.IsDirectory
            attributes = ('0x{0:X8}' -f $next.Attributes)
            reparseTag = ('0x{0:X8}' -f $next.ReparseTag)
        })
    }

    if ($parts.Length -eq 0) {
        if ($ExpectedType -eq 'file') { Stop-Inspection 'EXPECTED_FILE' $Path }
    }

    if ($exists) {
        $canonicalPath = $finalInfo.FinalPath
        $fileIdentity = $finalInfo.FileIdentity
        $volumeSerial = $finalInfo.VolumeSerial
        $fileId = $finalInfo.FileId
        $isDirectory = $finalInfo.IsDirectory
    }
    else {
        $canonicalPath = $canonical
        $fileIdentity = $null
        $volumeSerial = $null
        $fileId = $null
        $isDirectory = $null
    }

    return [pscustomobject]@{
        inputPath = $Path
        expectedType = $ExpectedType
        exists = $exists
        canonicalPath = $canonicalPath
        fileIdentity = $fileIdentity
        volumeSerial = $volumeSerial
        fileId = $fileId
        isDirectory = $isDirectory
        nearestExistingAncestor = $nearestExisting
        missingComponents = @($missingComponents)
        components = @($components.ToArray())
    }
}

try {
    $inputJson = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($inputJson)) { Stop-Inspection 'EMPTY_REQUEST' 'No JSON request was supplied.' }
    $request = ConvertFrom-Json -InputObject $inputJson -ErrorAction Stop
    Assert-PropertySet $request @('schemaVersion', 'paths', 'protectedRoots') 'INVALID_REQUEST_SHAPE'
    if ($request.schemaVersion -ne 1) { Stop-Inspection 'UNSUPPORTED_REQUEST_SCHEMA' ([string]$request.schemaVersion) }
    Assert-PropertySet $request.paths @('dataRoot', 'databaseFile', 'tokenFile', 'workspaceRoots') 'INVALID_PATHS_SHAPE'

    if ($request.protectedRoots -isnot [System.Array] -or $request.protectedRoots.Count -lt 1) {
        Stop-Inspection 'TRUSTED_PROTECTED_ROOTS_REQUIRED' 'Host-owned protectedRoots must be a non-empty array.'
    }
    foreach ($root in $request.protectedRoots) {
        if ($root -isnot [string] -or [string]::IsNullOrWhiteSpace($root)) {
            Stop-Inspection 'INVALID_PROTECTED_ROOT' 'Each protected root must be a non-empty string.'
        }
    }
    if ($request.paths.workspaceRoots -isnot [System.Array]) {
        Stop-Inspection 'INVALID_WORKSPACE_ROOTS' 'workspaceRoots must be an array.'
    }

    $protected = New-Object System.Collections.Generic.List[object]
    foreach ($root in $request.protectedRoots) {
        $protected.Add((Get-WindowsPathDescriptor $root 'any' $true))
    }

    $dataRoot = Get-WindowsPathDescriptor $request.paths.dataRoot 'directory' $false
    $databaseFile = Get-WindowsPathDescriptor $request.paths.databaseFile 'file' $false
    $tokenFile = Get-WindowsPathDescriptor $request.paths.tokenFile 'file' $false
    $workspaceRoots = New-Object System.Collections.Generic.List[object]
    foreach ($workspace in $request.paths.workspaceRoots) {
        if ($workspace -isnot [string]) { Stop-Inspection 'INVALID_WORKSPACE_ROOT' 'workspaceRoots entries must be strings.' }
        $workspaceRoots.Add((Get-WindowsPathDescriptor $workspace 'directory' $false))
    }

    if (-not (Test-StrictChild $databaseFile.canonicalPath $dataRoot.canonicalPath)) {
        Stop-Inspection 'CANONICAL_DATABASE_OUTSIDE_DATA_ROOT' $databaseFile.canonicalPath
    }
    if (-not (Test-StrictChild $tokenFile.canonicalPath $dataRoot.canonicalPath)) {
        Stop-Inspection 'CANONICAL_TOKEN_OUTSIDE_DATA_ROOT' $tokenFile.canonicalPath
    }
    if (Test-PathOverlap $databaseFile.canonicalPath $tokenFile.canonicalPath) {
        Stop-Inspection 'CANONICAL_DATABASE_TOKEN_COLLISION' $databaseFile.canonicalPath
    }

    for ($i = 0; $i -lt $workspaceRoots.Count; $i++) {
        if ((Test-PathOverlap $workspaceRoots[$i].canonicalPath $dataRoot.canonicalPath) -or
            (Test-PathOverlap $workspaceRoots[$i].canonicalPath $databaseFile.canonicalPath) -or
            (Test-PathOverlap $workspaceRoots[$i].canonicalPath $tokenFile.canonicalPath)) {
            Stop-Inspection 'CANONICAL_WORKSPACE_PROTECTED_OVERLAP' $workspaceRoots[$i].canonicalPath
        }
        for ($j = $i + 1; $j -lt $workspaceRoots.Count; $j++) {
            if (Test-PathOverlap $workspaceRoots[$i].canonicalPath $workspaceRoots[$j].canonicalPath) {
                Stop-Inspection 'CANONICAL_WORKSPACE_ROOTS_OVERLAP' $workspaceRoots[$j].canonicalPath
            }
        }
    }

    $configured = New-Object System.Collections.Generic.List[object]
    $configured.Add($dataRoot)
    $configured.Add($databaseFile)
    $configured.Add($tokenFile)
    foreach ($workspace in $workspaceRoots) { $configured.Add($workspace) }

    foreach ($candidate in $configured) {
        foreach ($protectedRoot in $protected) {
            if (Test-PathOverlap $candidate.canonicalPath $protectedRoot.canonicalPath) {
                Stop-Inspection 'CANONICAL_PROTECTED_ROOT_OVERLAP' ($candidate.canonicalPath + ' overlaps ' + $protectedRoot.canonicalPath)
            }
            if ($candidate.exists -and $protectedRoot.exists -and
                $null -ne $candidate.fileIdentity -and
                [System.StringComparer]::Ordinal.Equals($candidate.fileIdentity, $protectedRoot.fileIdentity)) {
                Stop-Inspection 'PROTECTED_FILE_IDENTITY_COLLISION' ($candidate.inputPath + ' identifies a host-protected object')
            }
        }
    }

    for ($i = 0; $i -lt $configured.Count; $i++) {
        if (-not $configured[$i].exists) { continue }
        for ($j = $i + 1; $j -lt $configured.Count; $j++) {
            if ($configured[$j].exists -and
                [System.StringComparer]::Ordinal.Equals($configured[$i].fileIdentity, $configured[$j].fileIdentity)) {
                Stop-Inspection 'CONFIGURED_TARGET_IDENTITY_COLLISION' ($configured[$i].inputPath + ' and ' + $configured[$j].inputPath)
            }
        }
    }

    $componentCount = 0
    foreach ($entry in $configured) { $componentCount += $entry.components.Count }
    foreach ($entry in $protected) { $componentCount += $entry.components.Count }

    $report = [pscustomobject]@{
        ok = $true
        schemaVersion = 1
        platform = 'win32'
        checkedAtUtc = [DateTime]::UtcNow.ToString('o')
        pathResolution = 'CreateFileW + FILE_FLAG_OPEN_REPARSE_POINT + FileAttributeTagInfo + GetFinalPathNameByHandleW(VOLUME_NAME_GUID)'
        fileIdentitySource = 'GetFileInformationByHandleEx(FileIdInfo)'
        componentCount = $componentCount
        handlesPinnedDuringScan = [OblivionWin32PathInspector]::RetainedHandleCount
        reparsePointsRejected = $true
        remoteAndUnsupportedDrivesRejected = $true
        allExistingComponentsInspected = $true
        configuredPaths = [pscustomobject]@{
            dataRoot = $dataRoot
            databaseFile = $databaseFile
            tokenFile = $tokenFile
            workspaceRoots = @($workspaceRoots.ToArray())
        }
        protectedRoots = @($protected.ToArray())
        applicationTargetFilesystemMutations = 0
        databaseOpens = 0
        tokenOperations = 0
        listenerOperations = 0
        integrationsStarted = 0
        raceBoundary = 'Existing component handles are retained without FILE_SHARE_DELETE for the duration of this scan, pinning the checked path components against rename/delete while the report is assembled. They are released before the child process returns. No handle lease survives for later application opens; a trusted bootstrap must perform race-resistant handle-relative create/open operations and must not treat this report as an atomic open/identity lease.'
        hardlinkBoundary = 'Existing candidate file identities are compared with protectedRoots. Host configuration must include exact protected live DB/token files as well as protected directories to detect hard links to those critical files.'
    }
    [OblivionWin32PathInspector]::ReleaseRetainedHandles()
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $report -Depth 20 -Compress))
    exit 0
}
catch {
    try { [OblivionWin32PathInspector]::ReleaseRetainedHandles() } catch { }
    $message = $_.Exception.Message
    $code = 'WINDOWS_PATH_INSPECTION_FAILED'
    if ($message -match '^([A-Z0-9_]+)\|') { $code = $Matches[1] }
    $errorReport = [pscustomobject]@{
        ok = $false
        schemaVersion = 1
        error = [pscustomobject]@{
            code = $code
            message = $message
        }
        applicationTargetFilesystemMutations = 0
        databaseOpens = 0
        tokenOperations = 0
        listenerOperations = 0
        integrationsStarted = 0
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $errorReport -Depth 8 -Compress))
    exit 2
}