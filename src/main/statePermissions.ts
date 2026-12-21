import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"];

const WINDOWS_PRIVATE_STATE = `
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach ($path in (ConvertFrom-Json $env:REVIEWBUDDY_PRIVATE_STATE_PATHS)) {
  $item = Get-Item -LiteralPath $path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "ReviewBuddy state cannot be a reparse point: $path"
  }
  $acl = Get-Acl -LiteralPath $path
  if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) {
    throw "ReviewBuddy state must be owned by the current account: $path"
  }
  $inherit = if ($item.PSIsContainer) { 'OICI' } else { '' }
  $acl.SetSecurityDescriptorSddlForm(
    ('D:P(A;{0};FA;;;{1})' -f $inherit, $sid),
    [System.Security.AccessControl.AccessControlSections]::Access
  )
  Set-Acl -LiteralPath $path -AclObject $acl
}
`;

function protectWindowsDatabase(file: string, directory: string): void {
  const existing = [file, ...SIDECAR_SUFFIXES.map((suffix) => file + suffix)].filter((path) => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error(`ReviewBuddy state needs an owner-controlled regular file: ${path}`);
    return true;
  });
  protectWindowsPaths([directory, ...existing]);
}

function protectWindowsPaths(paths: string[]): void {
  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  // The protected, inheritable rule also covers the database and sidecars SQLite creates later.
  execFileSync(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(WINDOWS_PRIVATE_STATE, "utf16le").toString("base64"),
    ],
    {
      env: {
        ...process.env,
        REVIEWBUDDY_PRIVATE_STATE_PATHS: JSON.stringify(paths.map((path) => resolve(path))),
      },
      windowsHide: true,
    },
  );
}

function clearMacAcl(path: string): void {
  // An inherited macOS ACL can grant access even when the POSIX mode is private.
  if (process.platform === "darwin") execFileSync("/bin/chmod", ["-h", "-N", resolve(path)]);
}

function restrictStateFile(path: string, clearAcl: boolean): void {
  // Opening and closing another descriptor could release this process's SQLite locks.
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid?.())
    throw new Error(`ReviewBuddy state needs an owner-controlled regular file: ${path}`);
  if ((stat.mode & 0o7777) !== 0o600) chmodSync(path, 0o600);
  if (clearAcl) clearMacAcl(path);
}

export function protectDatabaseFiles(file: string): void {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    protectWindowsDatabase(file, directory);
    return;
  }
  protectPrivateDirectory(directory);
  try {
    closeSync(openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  restrictStateFile(file, true);
  protectDatabaseSidecars(file, true);
}

export function protectPrivateDirectory(directory: string): void {
  if (process.platform === "win32") {
    protectWindowsPaths([directory]);
    return;
  }
  const fd = openSync(directory, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (stat.uid !== process.geteuid?.())
      throw new Error(`ReviewBuddy state directory must be owned by the current account: ${directory}`);
    if ((stat.mode & 0o7777) !== 0o700) fchmodSync(fd, 0o700);
    clearMacAcl(directory);
  } finally {
    closeSync(fd);
  }
}

export function protectDatabaseSidecars(file: string, clearAcl = false): void {
  if (process.platform === "win32") return;
  for (const suffix of SIDECAR_SUFFIXES) {
    try {
      const path = file + suffix;
      if (lstatSync(path, { throwIfNoEntry: false })) restrictStateFile(path, clearAcl);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
