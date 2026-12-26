$ErrorActionPreference='Stop'
$rootPath = $env:OBLIVION_ACQ_PROBE_ROOT
[System.IO.Directory]::CreateDirectory($rootPath) | Out-Null
$txid = [guid]::NewGuid().ToString("N")
$createdName = 'owned-' + $txid
$existingName = 'preexisting-' + $txid
[System.IO.Directory]::CreateDirectory((Join-Path $rootPath $existingName)) | Out-Null
$src=@"
using System; using System.Runtime.InteropServices; using System.Text; using Microsoft.Win32.SafeHandles;
[StructLayout(LayoutKind.Sequential)] public struct EAIOSB { public IntPtr Status; public UIntPtr Information; }
[StructLayout(LayoutKind.Sequential)] public struct EAUnicode { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
[StructLayout(LayoutKind.Sequential)] public struct EAObjectAttributes { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
public static class EAProbeNative {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateFileW")] public static extern SafeFileHandle CreateFile(string n,uint a,uint s,IntPtr sa,uint d,uint f,IntPtr t);
 [DllImport("ntdll.dll")] public static extern int NtCreateFile(out IntPtr h,uint a,ref EAObjectAttributes oa,out EAIOSB io,IntPtr alloc,uint attrs,uint share,uint disp,uint options,IntPtr ea,uint eaLen);
 [DllImport("ntdll.dll")] public static extern int NtQueryEaFile(SafeFileHandle h,out EAIOSB io,IntPtr buffer,uint len,byte single,IntPtr list,uint listLen,IntPtr index,byte restart);
 [DllImport("ntdll.dll")] public static extern int NtSetInformationFile(SafeFileHandle h,out EAIOSB io,ref byte disposition,uint len,int cls);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int c,IntPtr b,uint n);
}
"@
Add-Type -TypeDefinition $src
function New-EaBuffer([string]$name,[string]$value){
 $n=[Text.Encoding]::ASCII.GetBytes($name);$v=[Text.Encoding]::ASCII.GetBytes($value);$b=New-Object byte[] (9+$n.Length+$v.Length)
 [BitConverter]::GetBytes([uint32]0).CopyTo($b,0);$b[4]=0;$b[5]=[byte]$n.Length;[BitConverter]::GetBytes([uint16]$v.Length).CopyTo($b,6);$n.CopyTo($b,8);$b[8+$n.Length]=0;$v.CopyTo($b,9+$n.Length)
 $ptr=[Runtime.InteropServices.Marshal]::AllocHGlobal($b.Length);[Runtime.InteropServices.Marshal]::Copy($b,0,$ptr,$b.Length);return @{Ptr=$ptr;Length=$b.Length}
}
function New-ObjectAttributes([IntPtr]$parent,[string]$name){
 $nb=[Runtime.InteropServices.Marshal]::StringToHGlobalUni($name);$ub=[Runtime.InteropServices.Marshal]::AllocHGlobal(16)
 $u=New-Object EAUnicode;$u.Length=[uint16]($name.Length*2);$u.MaximumLength=[uint16]($name.Length*2+2);$u.Buffer=$nb;[Runtime.InteropServices.Marshal]::StructureToPtr($u,$ub,$false)
 $oa=New-Object EAObjectAttributes;$oa.Length=[Runtime.InteropServices.Marshal]::SizeOf([type][EAObjectAttributes]);$oa.RootDirectory=$parent;$oa.ObjectName=$ub;$oa.Attributes=0x40
 return @{NB=$nb;UB=$ub;Ptr=$ub;Value=$oa}
}
function Open-Relative([IntPtr]$parent,[string]$name,[uint32]$disp,$ea){
 $obj=New-ObjectAttributes $parent $name;$io=New-Object EAIOSB;$raw=[IntPtr]::Zero
 try{$eaPtr=[IntPtr]::Zero;$eaLen=[uint32]0;if($null -ne $ea){$eaPtr=$ea.Ptr;$eaLen=[uint32]$ea.Length}
  $access=[uint32](0x00010000 -bor 0x00000001 -bor 0x00000020 -bor 0x00000080 -bor 0x00000008 -bor 0x00000010 -bor 0x00100000)
  $status=[EAProbeNative]::NtCreateFile([ref]$raw,$access,[ref]$obj.Value,[ref]$io,[IntPtr]::Zero,0x10,3,$disp,0x1 -bor 0x20,$eaPtr,$eaLen)
  if($status -lt 0){$unsigned=[BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$status),0);throw ('NtCreateFile failed NTSTATUS=0x'+$unsigned.ToString('X8'))}
  return New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($raw,$true)
 }finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($obj.NB);[Runtime.InteropServices.Marshal]::FreeHGlobal($obj.UB)}
}
function Read-Ea([Microsoft.Win32.SafeHandles.SafeFileHandle]$h){
 $buf=[Runtime.InteropServices.Marshal]::AllocHGlobal(4096)
 try{$io=New-Object EAIOSB;$st=[EAProbeNative]::NtQueryEaFile($h,[ref]$io,$buf,4096,1,[IntPtr]::Zero,0,[IntPtr]::Zero,1);$u=[BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$st),0)
  if($st -lt 0){return @{Status=('0x'+$u.ToString('X8'));Name='';Value=''}}
  $out=New-Object byte[] ([int]$io.Information.ToUInt64());[Runtime.InteropServices.Marshal]::Copy($buf,$out,0,$out.Length)
  if($out.Length -lt 8){return @{Status='EMPTY';Name='';Value=''}}
  $nl=[int]$out[5];$vl=[BitConverter]::ToUInt16($out,6);return @{Status='OK';Name=[Text.Encoding]::ASCII.GetString($out,8,$nl);Value=[Text.Encoding]::ASCII.GetString($out,9+$nl,$vl)}
 }finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($buf)}
}
$rootHandle=[EAProbeNative]::CreateFile($rootPath,0x00000080 -bor 0x00000001 -bor 0x00000020 -bor 0x00100000,3,[IntPtr]::Zero,3,0x00200000 -bor 0x02000000,[IntPtr]::Zero)
if($rootHandle.IsInvalid){throw "parent handle failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"}
$ea=New-EaBuffer 'OBLIVION_ACQ_TXN' $txid
try{
 $created=Open-Relative $rootHandle.DangerousGetHandle() $createdName 2 $ea
 $id1=New-Object byte[] 24;$ptr1=[Runtime.InteropServices.Marshal]::AllocHGlobal(24)
 try{if(-not [EAProbeNative]::GetFileInformationByHandleEx($created,18,$ptr1,24)){throw "FileIdInfo error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"};[Runtime.InteropServices.Marshal]::Copy($ptr1,$id1,0,24)}finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($ptr1);$created.Dispose()}
 $reopened=Open-Relative $rootHandle.DangerousGetHandle() $createdName 1 $null
 try{$read=Read-Ea $reopened;if($read.Status -ne 'OK' -or $read.Name -ne 'OBLIVION_ACQ_TXN' -or $read.Value -ne $txid){throw "EA reopen verification failed: $($read | ConvertTo-Json -Compress)"}
  $ptr2=[Runtime.InteropServices.Marshal]::AllocHGlobal(24);try{if(-not [EAProbeNative]::GetFileInformationByHandleEx($reopened,18,$ptr2,24)){throw 'FileIdInfo reopen failed'};$id2=New-Object byte[] 24;[Runtime.InteropServices.Marshal]::Copy($ptr2,$id2,0,24);if([Convert]::ToBase64String($id1) -ne [Convert]::ToBase64String($id2)){throw 'File ID changed across close/open'}}finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($ptr2)}
  Write-Output 'ATOMIC_EA_CREATE_REOPEN_PASS'
  $del=[byte]1;$dio=New-Object EAIOSB;$ds=[EAProbeNative]::NtSetInformationFile($reopened,[ref]$dio,[ref]$del,1,13);if($ds -lt 0){throw 'Delete created marker failed'}
 }finally{$reopened.Dispose()}
 $existing=Open-Relative $rootHandle.DangerousGetHandle() $existingName 1 $ea
 try{$ex=Read-Ea $existing;if($ex.Status -ne '0xC0000052'){throw "Pre-existing object unexpectedly has EA: $($ex | ConvertTo-Json -Compress)"};Write-Output 'EXISTING_FILE_OPEN_EA_UNCHANGED_PASS'}finally{$existing.Dispose()}
}finally{$rootHandle.Dispose();[Runtime.InteropServices.Marshal]::FreeHGlobal($ea.Ptr);[System.IO.Directory]::Delete((Join-Path $rootPath $existingName),$false)}
$createdPath=Join-Path $rootPath $createdName
if([System.IO.Directory]::Exists($createdPath)){throw 'Created test object was not deleted'}
Write-Output 'EA_MARKER_OBJECT_REMOVED_PASS'
