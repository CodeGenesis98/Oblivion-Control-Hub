$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$nativeSource = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

[StructLayout(LayoutKind.Sequential)]
public struct NtLeaseUnicodeString
{
    public ushort Length;
    public ushort MaximumLength;
    public IntPtr Buffer;
}

[StructLayout(LayoutKind.Sequential)]
public struct NtLeaseObjectAttributes
{
    public int Length;
    public IntPtr RootDirectory;
    public IntPtr ObjectName;
    public uint Attributes;
    public IntPtr SecurityDescriptor;
    public IntPtr SecurityQualityOfService;
}

[StructLayout(LayoutKind.Sequential)]
public struct NtLeaseIoStatusBlock
{
    public IntPtr StatusOrPointer;
    public UIntPtr Information;
}

[StructLayout(LayoutKind.Sequential)]
public struct NtLeaseFileAttributeTagInfo
{
    public uint FileAttributes;
    public uint ReparseTag;
}

[StructLayout(LayoutKind.Sequential)]
public struct NtLeaseFileDispositionInfo
{
    public byte DeleteFile;
}

public sealed class NtLeaseException : Exception
{
    public string Code { get; private set; }
    public int NtStatus { get; private set; }

    public NtLeaseException(string code, string message, int status)
        : base(code + "|" + message)
    {
        Code = code;
        NtStatus = status;
    }
}

public sealed class NtLeaseEntry
{
    public SafeFileHandle Handle { get; set; }
    public string InputPath { get; set; }
    public string FinalPath { get; set; }
    public NtLeaseEntry Parent { get; set; }
    public string Name { get; set; }
    public string FileIdentity { get; set; }
    public string VolumeSerial { get; set; }
    public string FileId { get; set; }
    public bool IsDirectory { get; set; }
    public bool Created { get; set; }
    public uint Attributes { get; set; }
}

public static class OblivionNtRuntimeLease
{
    private const uint FILE_READ_DATA = 0x00000001;
    private const uint FILE_WRITE_DATA = 0x00000002;
    private const uint FILE_ADD_FILE = 0x00000002;
    private const uint FILE_ADD_SUBDIRECTORY = 0x00000004;
    private const uint FILE_LIST_DIRECTORY = 0x00000001;
    private const uint FILE_TRAVERSE = 0x00000020;
    private const uint FILE_READ_ATTRIBUTES = 0x00000080;
    private const uint DELETE = 0x00010000;
    private const uint SYNCHRONIZE = 0x00100000;
    private const uint FILE_SHARE_READ = 0x00000001;
    private const uint FILE_SHARE_WRITE = 0x00000002;
    private const uint OPEN_EXISTING = 3;
    private const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
    private const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    private const uint FILE_DIRECTORY_FILE = 0x00000001;
    private const uint FILE_NON_DIRECTORY_FILE = 0x00000040;
    private const uint FILE_SYNCHRONOUS_IO_NONALERT = 0x00000020;
    private const uint FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
    private const uint FILE_ATTRIBUTE_NORMAL = 0x00000080;
    private const uint OBJ_CASE_INSENSITIVE = 0x00000040;
    private const uint OBJ_DONT_REPARSE = 0x00001000;
    private const uint FILE_CREATE = 2;
    private const uint FILE_OPEN = 1;
    private const int FileAttributeTagInfo = 9;
    private const int FileIdInfo = 18;
    private const int FileDispositionInfo = 13;
    private const int STATUS_OBJECT_NAME_COLLISION = unchecked((int)0xC0000035);
    private const int STATUS_NOT_A_DIRECTORY = unchecked((int)0xC0000103);
    private const int STATUS_FILE_IS_A_DIRECTORY = unchecked((int)0xC00000BA);
    private const int STATUS_REPARSE_POINT_ENCOUNTERED = unchecked((int)0xC000050B);
    private const int STATUS_OBJECT_NAME_NOT_FOUND = unchecked((int)0xC0000034);
    private const int STATUS_OBJECT_PATH_NOT_FOUND = unchecked((int)0xC000003A);
    private const int STATUS_ACCESS_DENIED = unchecked((int)0xC0000022);
    private const int STATUS_SHARING_VIOLATION = unchecked((int)0xC0000043);

    private static readonly object Sync = new object();
    private static readonly List<NtLeaseEntry> Retained = new List<NtLeaseEntry>();
    private static readonly List<NtLeaseEntry> Created = new List<NtLeaseEntry>();

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
    private static extern SafeFileHandle CreateFileW(
        string fileName, uint desiredAccess, uint shareMode, IntPtr securityAttributes,
        uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetDriveTypeW")]
    private static extern uint GetDriveTypeW(string rootPathName);

    [DllImport("ntdll.dll")]
    private static extern int NtCreateFile(
        out IntPtr fileHandle, uint desiredAccess, ref NtLeaseObjectAttributes objectAttributes,
        out NtLeaseIoStatusBlock ioStatusBlock, IntPtr allocationSize, uint fileAttributes,
        uint shareAccess, uint createDisposition, uint createOptions, IntPtr eaBuffer, uint eaLength);

    [DllImport("ntdll.dll")]
    private static extern int NtSetInformationFile(
        SafeFileHandle fileHandle, out NtLeaseIoStatusBlock ioStatusBlock,
        ref NtLeaseFileDispositionInfo fileInformation, uint length, int fileInformationClass);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(
        SafeFileHandle fileHandle, int fileInformationClass, IntPtr buffer, uint bufferSize);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetFinalPathNameByHandleW")]
    private static extern uint GetFinalPathNameByHandleW(
        SafeFileHandle fileHandle, StringBuilder filePath, uint filePathSize, uint flags);

    public static int RetainedHandleCount
    {
        get { lock (Sync) { return Retained.Count; } }
    }

    public static NtLeaseEntry OpenDriveRoot(string driveRoot)
    {
        if (String.IsNullOrWhiteSpace(driveRoot) ||
            driveRoot.Length != 3 ||
            !Char.IsLetter(driveRoot[0]) ||
            driveRoot[1] != ':' ||
            driveRoot[2] != '\\')
            throw new NtLeaseException("INVALID_DRIVE_ROOT", driveRoot ?? "", 0);

        uint driveType = GetDriveTypeW(driveRoot);
        if (driveType != 2 && driveType != 3 && driveType != 6)
            throw new NtLeaseException("NON_LOCAL_OR_UNSUPPORTED_VOLUME", driveRoot + " driveType=" + driveType, 0);

        SafeFileHandle handle = CreateFileW(
            "\\\\?\\" + driveRoot,
            FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY | FILE_TRAVERSE | SYNCHRONIZE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            IntPtr.Zero,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            IntPtr.Zero);

        if (handle == null || handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            if (handle != null) handle.Dispose();
            throw new NtLeaseException("VOLUME_ROOT_OPEN_FAILED", driveRoot + " Win32=" + error, 0);
        }

        return Track(handle, driveRoot, true, false, null, null);
    }

    public static NtLeaseEntry OpenDirectory(
        NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool requireChildWrite)
    {
        ValidateSingleName(name, inputPath);
        uint existingAccess =
            FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
        if (requireChildWrite)
            existingAccess |= FILE_ADD_SUBDIRECTORY | FILE_ADD_FILE;

        // The retained guard must not request DELETE access: SQLite's Windows VFS opens
        // database files with FILE_SHARE_READ | FILE_SHARE_WRITE and would reject a
        // pre-existing handle that holds DELETE access. No FILE_SHARE_DELETE still pins
        // this object against rename/delete while the lease is alive.
        uint createAccess = existingAccess;
        uint options = FILE_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT;

        return OpenRelative(
            parent, name, inputPath, true, createIfMissing,
            existingAccess, createAccess, FILE_ATTRIBUTE_DIRECTORY, options);
    }

    public static NtLeaseEntry OpenFile(
        NtLeaseEntry parent, string name, string inputPath, bool createIfMissing, bool readWrite)
    {
        ValidateSingleName(name, inputPath);
        uint existingAccess = FILE_READ_ATTRIBUTES | SYNCHRONIZE;
        if (readWrite) existingAccess |= FILE_READ_DATA | FILE_WRITE_DATA;
        // Do not retain DELETE access; SQLite's Win32 VFS intentionally shares only
        // read/write access. Omitting FILE_SHARE_DELETE on this guard is sufficient
        // to prevent path deletion/rename without conflicting with SQLite's DB handle.
        uint createAccess = existingAccess;
        uint options = FILE_NON_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT;

        return OpenRelative(
            parent, name, inputPath, false, createIfMissing,
            existingAccess, createAccess, FILE_ATTRIBUTE_NORMAL, options);
    }

    private static NtLeaseEntry OpenRelative(
        NtLeaseEntry parent, string name, string inputPath, bool directory, bool createIfMissing,
        uint existingAccess, uint createAccess, uint fileAttributes, uint createOptions)
    {
        if (parent == null || parent.Handle == null || parent.Handle.IsInvalid || parent.Handle.IsClosed)
            throw new NtLeaseException("INVALID_PARENT_HANDLE", inputPath, 0);

        if (createIfMissing)
        {
            SafeFileHandle createdHandle;
            int createStatus = CreateRelative(
                parent.Handle, name, createAccess, fileAttributes, FILE_CREATE, createOptions, out createdHandle);

            if (createStatus >= 0)
                return Track(createdHandle, inputPath, directory, true, parent, name);

            if (createStatus != STATUS_OBJECT_NAME_COLLISION)
                ThrowStatus(createStatus, inputPath);
        }

        SafeFileHandle openedHandle;
        int openStatus = CreateRelative(
            parent.Handle, name, existingAccess, fileAttributes, FILE_OPEN, createOptions, out openedHandle);

        if (openStatus < 0)
            ThrowStatus(openStatus, inputPath);

        return Track(openedHandle, inputPath, directory, false, parent, name);
    }

    private static int CreateRelative(
        SafeFileHandle parent, string name, uint desiredAccess, uint fileAttributes,
        uint disposition, uint createOptions, out SafeFileHandle result)
    {
        IntPtr nameBuffer = Marshal.StringToHGlobalUni(name);
        IntPtr unicodeBuffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NtLeaseUnicodeString)));
        try
        {
            NtLeaseUnicodeString unicodeName = new NtLeaseUnicodeString
            {
                Length = checked((ushort)(name.Length * 2)),
                MaximumLength = checked((ushort)(name.Length * 2 + 2)),
                Buffer = nameBuffer
            };
            Marshal.StructureToPtr(unicodeName, unicodeBuffer, false);

            NtLeaseObjectAttributes attributes = new NtLeaseObjectAttributes
            {
                Length = Marshal.SizeOf(typeof(NtLeaseObjectAttributes)),
                RootDirectory = parent.DangerousGetHandle(),
                ObjectName = unicodeBuffer,
                Attributes = OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
                SecurityDescriptor = IntPtr.Zero,
                SecurityQualityOfService = IntPtr.Zero
            };

            NtLeaseIoStatusBlock ioStatus;
            IntPtr rawHandle;
            int status = NtCreateFile(
                out rawHandle,
                desiredAccess,
                ref attributes,
                out ioStatus,
                IntPtr.Zero,
                fileAttributes,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                disposition,
                createOptions,
                IntPtr.Zero,
                0);

            if (status >= 0)
            {
                if (rawHandle == IntPtr.Zero || rawHandle == new IntPtr(-1))
                {
                    result = null;
                    return unchecked((int)0xC0000001);
                }
                result = new SafeFileHandle(rawHandle, true);
            }
            else
            {
                result = null;
            }
            return status;
        }
        finally
        {
            Marshal.FreeHGlobal(unicodeBuffer);
            Marshal.FreeHGlobal(nameBuffer);
        }
    }

    private static NtLeaseEntry Track(
        SafeFileHandle handle, string inputPath, bool expectedDirectory, bool created,
        NtLeaseEntry parent, string name)
    {
        IntPtr attributeBuffer = IntPtr.Zero;
        IntPtr idBuffer = IntPtr.Zero;
        string knownIdentity = null;
        try
        {
            attributeBuffer = Marshal.AllocHGlobal(8);
            idBuffer = Marshal.AllocHGlobal(24);

            if (!GetFileInformationByHandleEx(handle, FileAttributeTagInfo, attributeBuffer, 8))
                throw new NtLeaseException("FILE_ATTRIBUTE_TAG_INFO_UNAVAILABLE", inputPath + " Win32=" + Marshal.GetLastWin32Error(), 0);

            uint attributes = unchecked((uint)Marshal.ReadInt32(attributeBuffer, 0));
            uint reparseTag = unchecked((uint)Marshal.ReadInt32(attributeBuffer, 4));
            if ((attributes & 0x00000400) != 0 || reparseTag != 0)
                throw new NtLeaseException("REPARSE_POINT_REJECTED", inputPath + " tag=0x" + reparseTag.ToString("X8"), STATUS_REPARSE_POINT_ENCOUNTERED);

            bool isDirectory = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
            if (isDirectory != expectedDirectory)
                throw new NtLeaseException(expectedDirectory ? "EXPECTED_DIRECTORY" : "EXPECTED_FILE", inputPath, 0);

            if (!GetFileInformationByHandleEx(handle, FileIdInfo, idBuffer, 24))
                throw new NtLeaseException("FILE_ID_INFO_UNAVAILABLE", inputPath + " Win32=" + Marshal.GetLastWin32Error(), 0);

            byte[] identityData = new byte[24];
            Marshal.Copy(idBuffer, identityData, 0, 24);
            ulong volumeSerial = BitConverter.ToUInt64(identityData, 0);
            byte[] id = new byte[16];
            Array.Copy(identityData, 8, id, 0, 16);

            StringBuilder finalName = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandleW(handle, finalName, (uint)finalName.Capacity, 0x00000001);
            if (length == 0 || length >= finalName.Capacity)
                throw new NtLeaseException("CANONICAL_PATH_UNAVAILABLE", inputPath + " Win32=" + Marshal.GetLastWin32Error(), 0);

            string volumeText = volumeSerial.ToString("X16");
            string idText = BitConverter.ToString(id).Replace("-", "").ToLowerInvariant();
            knownIdentity = volumeText + ":" + idText;
            NtLeaseEntry entry = new NtLeaseEntry
            {
                Handle = handle,
                InputPath = inputPath,
                FinalPath = finalName.ToString(),
                Parent = parent,
                Name = name,
                FileIdentity = volumeText + ":" + idText,
                VolumeSerial = volumeText,
                FileId = idText,
                IsDirectory = isDirectory,
                Created = created,
                Attributes = attributes
            };

            lock (Sync)
            {
                Retained.Add(entry);
                if (created) Created.Add(entry);
            }
            return entry;
        }
        catch
        {
            if (created && handle != null && !handle.IsClosed)
            {
                // Keep an explicit rollback record even when metadata capture fails.
                // With no identity, rollback must not guess-delete a path that could
                // have been rebound after the handle is closed; it reports the orphan
                // as a cleanup failure instead of silently claiming success.
                NtLeaseEntry failedEntry = new NtLeaseEntry
                {
                    Handle = handle,
                    InputPath = inputPath,
                    FinalPath = inputPath,
                    Parent = parent,
                    Name = name,
                    FileIdentity = knownIdentity,
                    IsDirectory = expectedDirectory,
                    Created = true
                };
                lock (Sync)
                {
                    Retained.Add(failedEntry);
                    Created.Add(failedEntry);
                }
            }
            else if (handle != null && !handle.IsClosed)
            {
                handle.Dispose();
            }
            throw;
        }
        finally
        {
            if (attributeBuffer != IntPtr.Zero) Marshal.FreeHGlobal(attributeBuffer);
            if (idBuffer != IntPtr.Zero) Marshal.FreeHGlobal(idBuffer);
        }
    }

    private static void ValidateSingleName(string name, string inputPath)
    {
        if (String.IsNullOrWhiteSpace(name) || name == "." || name == ".." ||
            name.IndexOf((char)92) >= 0 || name.IndexOf('/') >= 0 ||
            name.IndexOf((char)0) >= 0 || name.IndexOf(':') >= 0)
            throw new NtLeaseException("INVALID_RELATIVE_COMPONENT", inputPath, 0);
    }

    private static void ThrowStatus(int status, string path)
    {
        string code;
        if (status == STATUS_REPARSE_POINT_ENCOUNTERED) code = "REPARSE_POINT_REJECTED";
        else if (status == STATUS_NOT_A_DIRECTORY) code = "PATH_COMPONENT_NOT_DIRECTORY";
        else if (status == STATUS_FILE_IS_A_DIRECTORY) code = "PATH_COMPONENT_IS_DIRECTORY";
        else if (status == STATUS_OBJECT_NAME_NOT_FOUND || status == STATUS_OBJECT_PATH_NOT_FOUND) code = "PATH_COMPONENT_NOT_FOUND";
        else if (status == STATUS_ACCESS_DENIED) code = "HOST_PATH_ACCESS_DENIED";
        else if (status == STATUS_SHARING_VIOLATION) code = "HOST_PATH_SHARING_VIOLATION";
        else code = "NTCREATEFILE_FAILED";

        throw new NtLeaseException(
            code,
            path + " NTSTATUS=0x" + unchecked((uint)status).ToString("X8"),
            status);
    }

    public static string[] GetCreatedPaths()
    {
        lock (Sync)
        {
            string[] result = new string[Created.Count];
            for (int i = 0; i < Created.Count; i++) result[i] = Created[i].FinalPath;
            return result;
        }
    }

    private static void CloseRetainedEntry(NtLeaseEntry entry)
    {
        lock (Sync)
        {
            if (entry.Handle != null && !entry.Handle.IsClosed)
                entry.Handle.Dispose();
            Retained.Remove(entry);
        }
    }

    private static NtLeaseEntry OpenRollbackDeleteHandle(NtLeaseEntry original)
    {
        if (original.Parent == null || original.Parent.Handle == null ||
            original.Parent.Handle.IsClosed || original.Parent.Handle.IsInvalid)
            throw new NtLeaseException("ROLLBACK_PARENT_HANDLE_UNAVAILABLE", original.InputPath, 0);

        uint options = (original.IsDirectory ? FILE_DIRECTORY_FILE : FILE_NON_DIRECTORY_FILE) |
            FILE_SYNCHRONOUS_IO_NONALERT;
        SafeFileHandle deleteHandle;
        int status = CreateRelative(
            original.Parent.Handle,
            original.Name,
            DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_ATTRIBUTE_NORMAL,
            FILE_OPEN,
            options,
            out deleteHandle);

        if (status < 0)
            ThrowStatus(status, original.InputPath);

        return Track(
            deleteHandle,
            original.InputPath,
            original.IsDirectory,
            false,
            original.Parent,
            original.Name);
    }

    public static string[] RollbackCreated()
    {
        List<string> failures = new List<string>();
        lock (Sync)
        {
            for (int i = Created.Count - 1; i >= 0; i--)
            {
                NtLeaseEntry original = Created[i];
                NtLeaseEntry deleteEntry = null;
                try
                {
                    if (String.IsNullOrWhiteSpace(original.FileIdentity))
                    {
                        failures.Add(original.InputPath + "|ROLLBACK_IDENTITY_UNAVAILABLE");
                        continue;
                    }

                    // The retained guard deliberately has no DELETE desired access so
                    // SQLite can open the same DB using its standard Win32 VFS share mode.
                    // Close only this object's guard, keep its verified parent handle,
                    // then reopen the same relative name with DELETE access for rollback.
                    if (original.Handle != null && !original.Handle.IsClosed)
                        original.Handle.Dispose();
                    Retained.Remove(original);

                    deleteEntry = OpenRollbackDeleteHandle(original);
                    if (!String.Equals(
                        deleteEntry.FileIdentity,
                        original.FileIdentity,
                        StringComparison.Ordinal))
                    {
                        failures.Add(original.InputPath + "|ROLLBACK_TARGET_IDENTITY_CHANGED");
                        continue;
                    }

                    NtLeaseFileDispositionInfo disposition =
                        new NtLeaseFileDispositionInfo { DeleteFile = 1 };
                    NtLeaseIoStatusBlock ioStatus;
                    int deleteStatus = NtSetInformationFile(
                        deleteEntry.Handle,
                        out ioStatus,
                        ref disposition,
                        (uint)Marshal.SizeOf(typeof(NtLeaseFileDispositionInfo)),
                        FileDispositionInfo);

                    if (deleteStatus < 0)
                        failures.Add(original.InputPath + "|NTSTATUS=0x" +
                            unchecked((uint)deleteStatus).ToString("X8"));
                }
                catch (Exception ex)
                {
                    failures.Add(original.InputPath + "|" + ex.Message);
                }
                finally
                {
                    if (deleteEntry != null)
                    {
                        try { CloseRetainedEntry(deleteEntry); }
                        catch (Exception ex) { failures.Add(original.InputPath + "|" + ex.Message); }
                    }
                }
            }

            for (int i = Retained.Count - 1; i >= 0; i--)
            {
                try { Retained[i].Handle.Dispose(); }
                catch (Exception ex) { failures.Add(Retained[i].InputPath + "|" + ex.Message); }
            }

            Retained.Clear();
            Created.Clear();
        }
        return failures.ToArray();
    }

    public static void ReleaseAll()
    {
        lock (Sync)
        {
            for (int i = Retained.Count - 1; i >= 0; i--)
            {
                if (Retained[i].Handle != null)
                    Retained[i].Handle.Dispose();
            }
            Retained.Clear();
            Created.Clear();
        }
    }

    public static string GetStatusCode(int status)
    {
        if (status == STATUS_REPARSE_POINT_ENCOUNTERED) return "REPARSE_POINT_REJECTED";
        if (status == STATUS_NOT_A_DIRECTORY) return "PATH_COMPONENT_NOT_DIRECTORY";
        if (status == STATUS_FILE_IS_A_DIRECTORY) return "PATH_COMPONENT_IS_DIRECTORY";
        if (status == STATUS_OBJECT_NAME_NOT_FOUND || status == STATUS_OBJECT_PATH_NOT_FOUND) return "PATH_COMPONENT_NOT_FOUND";
        if (status == STATUS_ACCESS_DENIED) return "HOST_PATH_ACCESS_DENIED";
        if (status == STATUS_SHARING_VIOLATION) return "HOST_PATH_SHARING_VIOLATION";
        return "NTCREATEFILE_FAILED";
    }
}
'@

Add-Type -TypeDefinition $nativeSource -Language CSharp

function Stop-Bootstrap([string]$Code, [string]$Detail) {
    throw [System.InvalidOperationException]::new($Code + '|' + $Detail)
}

function Assert-ObjectShape($Object, [string[]]$Allowed, [string]$Label) {
    if ($null -eq $Object -or $Object -isnot [pscustomobject]) {
        Stop-Bootstrap 'INVALID_REQUEST_SHAPE' $Label
    }
    $actual = @($Object.PSObject.Properties | ForEach-Object { $_.Name })
    foreach ($name in $actual) {
        if ($Allowed -notcontains $name) {
            Stop-Bootstrap 'INVALID_REQUEST_SHAPE' ('Unsupported ' + $Label + ' field: ' + $name)
        }
    }
    foreach ($name in $Allowed) {
        if ($actual -notcontains $name) {
            Stop-Bootstrap 'INVALID_REQUEST_SHAPE' ('Missing ' + $Label + ' field: ' + $name)
        }
    }
}

function Get-WindowsComponents([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -notmatch '^[A-Za-z]:\\' -or
        $Path.StartsWith('\\') -or $Path.Length -gt 32760 -or
        $Path.Substring(2).Contains(':')) {
        Stop-Bootstrap 'LOCAL_DRIVE_PATH_REQUIRED' $Path
    }
    $tail = $Path.Substring(3)
    if ($tail.Length -eq 0) { return @() }
    return @($tail.Split([char]'\', [System.StringSplitOptions]::RemoveEmptyEntries))
}

function Join-InputPath([string]$Parent, [string]$Child) {
    if ($Parent.EndsWith('\', [System.StringComparison]::Ordinal)) { return $Parent + $Child }
    return $Parent + '\' + $Child
}

function Normalize-ComparePath([string]$Path) {
    return $Path.TrimEnd([char]'\')
}

function Test-StrictChild([string]$Parent, [string]$Child) {
    $p = Normalize-ComparePath $Parent
    $c = Normalize-ComparePath $Child
    return $c.StartsWith($p + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-Overlap([string]$Left, [string]$Right) {
    $a = Normalize-ComparePath $Left
    $b = Normalize-ComparePath $Right
    if ([System.StringComparer]::OrdinalIgnoreCase.Equals($a, $b)) { return $true }
    return $a.StartsWith($b + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
           $b.StartsWith($a + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Convert-Entry($Entry) {
    return [pscustomobject]@{
        inputPath = $Entry.InputPath
        canonicalPath = $Entry.FinalPath
        fileIdentity = $Entry.FileIdentity
        volumeSerial = $Entry.VolumeSerial
        fileId = $Entry.FileId
        isDirectory = $Entry.IsDirectory
        created = $Entry.Created
    }
}

function Open-ExistingPath([string]$Path, [string]$ExpectedType, [bool]$WritableFinalDirectory) {
    $parts = @(Get-WindowsComponents $Path)
    $driveRoot = $Path.Substring(0, 3)
    $parent = [OblivionNtRuntimeLease]::OpenDriveRoot($driveRoot)

    if ($parts.Count -eq 0) {
        if ($ExpectedType -eq 'file') { Stop-Bootstrap 'EXPECTED_FILE' $Path }
        return $parent
    }

    $currentInput = $driveRoot
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $currentInput = Join-InputPath $currentInput $parts[$i]
        $isFinal = ($i -eq ($parts.Count - 1))
        $writable = ($isFinal -and $WritableFinalDirectory)

        if (-not $isFinal -or $ExpectedType -eq 'directory') {
            $parent = [OblivionNtRuntimeLease]::OpenDirectory($parent, $parts[$i], $currentInput, $false, $writable)
            continue
        }

        try {
            $parent = [OblivionNtRuntimeLease]::OpenDirectory($parent, $parts[$i], $currentInput, $false, $false)
            if ($ExpectedType -eq 'file') {
                Stop-Bootstrap 'EXPECTED_FILE' $Path
            }
        }
        catch {
            $cause = $_.Exception
            while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
            if ($cause.Message -match '^PATH_COMPONENT_NOT_DIRECTORY\|') {
                $parent = [OblivionNtRuntimeLease]::OpenFile($parent, $parts[$i], $currentInput, $false, $false)
                if ($ExpectedType -eq 'directory') { Stop-Bootstrap 'EXPECTED_DIRECTORY' $Path }
            }
            else { throw }
        }
    }

    if ($ExpectedType -eq 'directory' -and -not $parent.IsDirectory) {
        Stop-Bootstrap 'EXPECTED_DIRECTORY' $Path
    }
    if ($ExpectedType -eq 'file' -and $parent.IsDirectory) {
        Stop-Bootstrap 'EXPECTED_FILE' $Path
    }
    return $parent
}

function Get-AnchorForPath([string]$Path, $Anchors) {
    $matches = @($Anchors | Where-Object { Test-StrictChild $_.inputPath $Path })
    if ($matches.Count -ne 1) {
        Stop-Bootstrap 'PATH_OUTSIDE_TRUSTED_ALLOWED_ROOT' $Path
    }
    return $matches[0]
}

function Open-TargetPath([string]$Path, [string]$AnchorPath, $AnchorEntry, [string]$ExpectedType) {
    if (-not (Test-StrictChild $AnchorPath $Path)) {
        Stop-Bootstrap 'PATH_OUTSIDE_TRUSTED_ALLOWED_ROOT' $Path
    }
    $suffix = (Normalize-ComparePath $Path).Substring((Normalize-ComparePath $AnchorPath).Length).TrimStart([char]'\')
    $parts = @($suffix.Split([char]'\', [System.StringSplitOptions]::RemoveEmptyEntries))
    if ($parts.Count -lt 1) { Stop-Bootstrap 'DEDICATED_PATH_REQUIRED' $Path }

    $parent = $AnchorEntry
    $currentInput = $AnchorPath
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $currentInput = Join-InputPath $currentInput $parts[$i]
        $isFinal = ($i -eq ($parts.Count - 1))
        if ($isFinal -and $ExpectedType -eq 'file') {
            $parent = [OblivionNtRuntimeLease]::OpenFile($parent, $parts[$i], $currentInput, $true, $true)
        }
        else {
            $parent = [OblivionNtRuntimeLease]::OpenDirectory($parent, $parts[$i], $currentInput, $true, $true)
        }
    }
    if (-not (Test-StrictChild $AnchorEntry.FinalPath $parent.FinalPath)) {
        Stop-Bootstrap 'CANONICAL_TARGET_OUTSIDE_ANCHOR' ($parent.FinalPath + ' is outside ' + $AnchorEntry.FinalPath)
    }
    if ($ExpectedType -eq 'directory' -and -not $parent.IsDirectory) {
        Stop-Bootstrap 'EXPECTED_DIRECTORY' $Path
    }
    if ($ExpectedType -eq 'file' -and $parent.IsDirectory) {
        Stop-Bootstrap 'EXPECTED_FILE' $Path
    }
    return $parent
}

function Assert-NoProtectedIdentity($Candidate, $Protected) {
    foreach ($entry in $Protected) {
        if ([System.StringComparer]::Ordinal.Equals($Candidate.FileIdentity, $entry.fileIdentity)) {
            Stop-Bootstrap 'PROTECTED_FILE_IDENTITY_COLLISION' ($Candidate.InputPath + ' identifies a host-protected object')
        }
        if (Test-Overlap $Candidate.FinalPath $entry.canonicalPath) {
            Stop-Bootstrap 'CANONICAL_PROTECTED_ROOT_OVERLAP' ($Candidate.FinalPath + ' overlaps ' + $entry.canonicalPath)
        }
    }
}

function Start-Lease($Request) {
    Assert-ObjectShape $Request @('schemaVersion', 'instanceId', 'paths', 'protectedRoots', 'allowedRoots') 'request'
    if ($Request.instanceId -isnot [string] -or [string]::IsNullOrWhiteSpace($Request.instanceId)) { Stop-Bootstrap 'INVALID_INSTANCE_ID' 'instanceId is required.' }
    if ($Request.schemaVersion -ne 1) { Stop-Bootstrap 'UNSUPPORTED_REQUEST_SCHEMA' ([string]$Request.schemaVersion) }
    Assert-ObjectShape $Request.paths @('dataRoot', 'databaseFile', 'tokenFile', 'workspaceRoots') 'paths'

    foreach ($name in @('protectedRoots', 'allowedRoots')) {
        $value = $Request.$name
        if ($value -isnot [System.Array] -or $value.Count -lt 1 -or $value.Count -gt 100) {
            Stop-Bootstrap ('INVALID_' + $name.ToUpperInvariant()) 'A non-empty host-owned array is required.'
        }
        foreach ($entry in $value) {
            if ($entry -isnot [string] -or [string]::IsNullOrWhiteSpace($entry)) {
                Stop-Bootstrap ('INVALID_' + $name.ToUpperInvariant()) 'Every path must be a non-empty string.'
            }
        }
    }
    if ($Request.paths.workspaceRoots -isnot [System.Array] -or
        $Request.paths.workspaceRoots.Count -lt 1 -or $Request.paths.workspaceRoots.Count -gt 20) {
        Stop-Bootstrap 'INVALID_WORKSPACE_ROOTS' 'At least one workspace root is required.'
    }

    $protected = New-Object System.Collections.Generic.List[object]
    foreach ($path in $Request.protectedRoots) {
        $entry = Open-ExistingPath $path 'any' $false
        $protected.Add((Convert-Entry $entry))
    }

    $anchors = New-Object System.Collections.Generic.List[object]
    foreach ($path in $Request.allowedRoots) {
        $components = @(Get-WindowsComponents $path)
        if ($components.Count -lt 1) { Stop-Bootstrap 'TRUSTED_ALLOWED_ROOT_MUST_BE_DEDICATED' $path }
        $entry = Open-ExistingPath $path 'directory' $true
        $anchors.Add([pscustomobject]@{
            inputPath = $path
            canonicalPath = $entry.FinalPath
            fileIdentity = $entry.FileIdentity
            entry = $entry
        })
    }

    for ($i = 0; $i -lt $anchors.Count; $i++) {
        for ($j = $i + 1; $j -lt $anchors.Count; $j++) {
            if (Test-Overlap $anchors[$i].canonicalPath $anchors[$j].canonicalPath) {
                Stop-Bootstrap 'TRUSTED_ALLOWED_ROOTS_OVERLAP' $anchors[$j].canonicalPath
            }
        }
    }

    # Resolve every configured directory to exactly one trusted anchor before the first creation.
    $dataAnchor = Get-AnchorForPath $Request.paths.dataRoot $anchors
    if (-not (Test-StrictChild $Request.paths.dataRoot $Request.paths.databaseFile) -or
        -not (Test-StrictChild $Request.paths.dataRoot $Request.paths.tokenFile)) {
        Stop-Bootstrap 'DATABASE_TOKEN_OUTSIDE_DATA_ROOT' 'DB and token must be strict lexical descendants of dataRoot.'
    }
    $workspaceAnchors = New-Object System.Collections.Generic.List[object]
    foreach ($workspacePath in $Request.paths.workspaceRoots) {
        $workspaceAnchors.Add((Get-AnchorForPath $workspacePath $anchors))
    }

    $dataRoot = Open-TargetPath $Request.paths.dataRoot $dataAnchor.inputPath $dataAnchor.entry 'directory'
    Assert-NoProtectedIdentity $dataRoot $protected

    $databaseFile = Open-TargetPath $Request.paths.databaseFile $dataRoot.InputPath $dataRoot 'file'
    if (-not (Test-StrictChild $dataRoot.FinalPath $databaseFile.FinalPath)) {
        Stop-Bootstrap 'CANONICAL_DATABASE_OUTSIDE_DATA_ROOT' $databaseFile.FinalPath
    }
    Assert-NoProtectedIdentity $databaseFile $protected

    $tokenFile = Open-TargetPath $Request.paths.tokenFile $dataRoot.InputPath $dataRoot 'file'
    if (-not (Test-StrictChild $dataRoot.FinalPath $tokenFile.FinalPath)) {
        Stop-Bootstrap 'CANONICAL_TOKEN_OUTSIDE_DATA_ROOT' $tokenFile.FinalPath
    }
    if ([System.StringComparer]::Ordinal.Equals($databaseFile.FileIdentity, $tokenFile.FileIdentity)) {
        Stop-Bootstrap 'DATABASE_TOKEN_IDENTITY_COLLISION' $tokenFile.FinalPath
    }
    Assert-NoProtectedIdentity $tokenFile $protected

    $workspaces = New-Object System.Collections.Generic.List[object]
    for ($workspaceIndex = 0; $workspaceIndex -lt $Request.paths.workspaceRoots.Count; $workspaceIndex++) {
        $workspacePath = $Request.paths.workspaceRoots[$workspaceIndex]
        $anchor = $workspaceAnchors[$workspaceIndex]
        $entry = Open-TargetPath $workspacePath $anchor.inputPath $anchor.entry 'directory'
        Assert-NoProtectedIdentity $entry $protected

        if ((Test-Overlap $entry.FinalPath $dataRoot.FinalPath) -or
            (Test-Overlap $entry.FinalPath $databaseFile.FinalPath) -or
            (Test-Overlap $entry.FinalPath $tokenFile.FinalPath)) {
            Stop-Bootstrap 'CANONICAL_WORKSPACE_PROTECTED_OVERLAP' $entry.FinalPath
        }
        foreach ($other in $workspaces) {
            if (Test-Overlap $entry.FinalPath $other.canonicalPath) {
                Stop-Bootstrap 'CANONICAL_WORKSPACE_ROOTS_OVERLAP' $entry.FinalPath
            }
        }
        $workspaces.Add((Convert-Entry $entry))
    }

    $createdPaths = @([OblivionNtRuntimeLease]::GetCreatedPaths())
    $canonicalPathReport = [pscustomobject]@{
        dataRoot = Convert-Entry $dataRoot
        databaseFile = Convert-Entry $databaseFile
        tokenFile = Convert-Entry $tokenFile
        workspaceRoots = @($workspaces.ToArray())
    }

    return [pscustomobject]@{
        ok = $true
        schemaVersion = 1
        platform = 'win32'
        acquiredAtUtc = [DateTime]::UtcNow.ToString('o')
        instanceId = $Request.instanceId
        openMethod = 'NtCreateFile with OBJECT_ATTRIBUTES.RootDirectory and OBJ_DONT_REPARSE'
        createDisposition = 'FILE_CREATE; existing targets fall back to FILE_OPEN only after STATUS_OBJECT_NAME_COLLISION'
        canonicalPathMethod = 'GetFinalPathNameByHandleW(FILE_NAME_NORMALIZED | VOLUME_NAME_GUID)'
        fileIdentityMethod = 'GetFileInformationByHandleEx(FileIdInfo)'
        reparsePolicy = 'OBJ_DONT_REPARSE; no reparse point is followed in any path component'
        sharePolicy = 'FILE_SHARE_READ | FILE_SHARE_WRITE; FILE_SHARE_DELETE omitted for every retained component'
        handlesPinned = [OblivionNtRuntimeLease]::RetainedHandleCount
        canonicalPaths = $canonicalPathReport
        allowedRoots = @($anchors | ForEach-Object { [pscustomobject]@{inputPath=$_.inputPath;canonicalPath=$_.canonicalPath;fileIdentity=$_.fileIdentity} })
        protectedRoots = @($protected.ToArray())
        createdPaths = $createdPaths
        createdCount = $createdPaths.Count
        databaseOpened = $false
        tokenContentsRead = $false
        listenerStarted = $false
        integrationsStarted = $false
        leaseLifetime = 'All existing component, directory, database and token guard handles remain open in this helper process until release or parent-pipe closure. DB/token consumers may open the reported canonical paths while this lease is alive.'
        securityBoundary = 'The handles deny rename/delete while held and each child is opened relative to its verified parent handle with OBJ_DONT_REPARSE. This does not prevent same-user content writes through compatible handles and is not an ACL boundary.'
    }
}

function Write-JsonLine($Value) {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $Value -Depth 20 -Compress))
    [Console]::Out.Flush()
}

try {
    $requestLine = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($requestLine)) { Stop-Bootstrap 'EMPTY_REQUEST' 'No bootstrap request was supplied.' }
    $request = ConvertFrom-Json -InputObject $requestLine -ErrorAction Stop
    $report = Start-Lease $request
    Write-JsonLine $report

    while ($true) {
        $commandLine = [Console]::In.ReadLine()
        if ($null -eq $commandLine) {
            [OblivionNtRuntimeLease]::ReleaseAll()
            exit 0
        }
        if ([string]::IsNullOrWhiteSpace($commandLine)) { continue }
        $command = ConvertFrom-Json -InputObject $commandLine -ErrorAction Stop
        if ($command.command -eq 'release') {
            $releasedCount = [OblivionNtRuntimeLease]::RetainedHandleCount
            [OblivionNtRuntimeLease]::ReleaseAll()
            Write-JsonLine ([pscustomobject]@{released=$true;handlesReleased=$releasedCount})
            exit 0
        }
        [OblivionNtRuntimeLease]::ReleaseAll()
        Write-JsonLine ([pscustomobject]@{released=$true;reason='unknown-command'})
        exit 0
    }
}
catch {
    $cleanupErrors = @()
    try { $cleanupErrors = @([OblivionNtRuntimeLease]::RollbackCreated()) } catch { $cleanupErrors = @($_.Exception.Message) }
    $cause = $_.Exception
    while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
    $message = $cause.Message
    $code = 'WINDOWS_RUNTIME_BOOTSTRAP_FAILED'
    if ($message -match '^([A-Z0-9_]+)\|') {
        $code = $Matches[1]
        $message = $message.Substring($message.IndexOf('|') + 1)
    }
    Write-JsonLine ([pscustomobject]@{
        ok = $false
        schemaVersion = 1
        error = [pscustomobject]@{code=$code;message=$message}
        cleanupErrors = $cleanupErrors
        cleanupComplete = ($cleanupErrors.Count -eq 0)
    })
    exit 2
}